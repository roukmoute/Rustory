//! Writes an assembled pack (from [`assemble_v3_pack`]) onto a device
//! volume — the LAST step of a send.
//!
//! The writer branches on the MOUNT: a FLAM volume (a `.mdf` marker) keeps
//! its stories under `str/<FULL-UUID>/` and lists them in the text index
//! `etc/library/list`; every other volume rides the V3 layout
//! `.content/<SHORT_ID>` + the binary `.pi`. Same atomic discipline on both,
//! and the same shared per-mount lock (a send and a delete never race the
//! index):
//!   1. stage every file under a temp dir ON the volume (so the promote
//!      `rename` is same-filesystem/atomic), creating `rf/000` / `sf/000`.
//!      Each file is created EXCLUSIVELY: one file of a pack never replaces
//!      another, whatever names the volume holds for one;
//!   2. fsync the staged tree;
//!   3. if the pack folder already exists, `rename` it aside (FR23-style),
//!      then promote the staging by `rename`, fsync the parent, remove the old;
//!   4. **FILES FIRST, INDEX SECOND** — only then publish the pack UUID:
//!      appended to `.pi` on a V3 volume, or persisted in the FLAM text
//!      index (re-read fresh AFTER the promotion, on the current index,
//!      exactly as the FLAM restore path does).
//!
//! An interruption leaves a swept-later staging/replaced residue and the
//! index unchanged (the pack simply isn't listed) — never an index entry
//! pointing at absent content. On a FLAM volume a story already listed
//! VISIBLE is replaced in place (the entry stays one, like the V3 replace);
//! a story listed HIDDEN is refused — publishing a visible copy would show
//! the story twice, and a send never repairs that ambiguity.
//!
//! [`assemble_v3_pack`]: super::pack_assembly::assemble_v3_pack

use std::fs;
use std::io::{Read, Write};
use std::path::Path;

use sha2::{Digest, Sha256};
use tempfile::Builder;

use crate::domain::device::{
    is_canonical_pack_uuid, parse_pack_index, FLAM_PRIMARY_MARKER, FLAM_STORY_DIR,
    LUNII_CONTENT_DIR, LUNII_DEVICE_ID_MARKER,
};
use crate::domain::transfer::{
    append_pack_uuid, pack_uuid_bytes, short_id_from_pack_uuid, TransferFailureCause,
};

use super::flam_index::read_indexes;
use super::pack_assembly::AssembledFile;
use super::writer::{
    fsync_dir, fsync_tree, mount_write_lock, promote, read_pi, safe_rel_join, write_pi_atomically,
    WriteProgress, DEVICE_REPLACED_PREFIX, DEVICE_STAGING_PREFIX,
};

/// Whether `mount_path` is a FLAM volume: a `.mdf` marker as a REGULAR file
/// (no follow — a link is a mount the probe does not name). The V3 markers
/// are never named `.mdf` and the FLAM's never `.md`, so the two families
/// are told apart by the marker alone; a volume that is neither is not
/// handed to this writer.
fn is_flam_mount(mount_path: &Path) -> bool {
    fs::symlink_metadata(mount_path.join(FLAM_PRIMARY_MARKER)).is_ok_and(|meta| meta.is_file())
}

/// Writes an assembled pack to a device. A trait keeps the application layer
/// testable without a real volume.
pub trait DeviceV3PackWriter: Send + Sync + 'static {
    /// Writes `files` in the layout the mount family uses — `.content/<short_id>`
    /// on a V3 volume, `str/<pack-uuid>` on a FLAM — and publishes the UUID
    /// in the family's index. `progress`
    /// is called during the measurable staging copy with a monotone
    /// [`WriteProgress`] (bounded by the file bytes total) — the honest signal a
    /// big-pack send needs so it never looks frozen.
    fn write_pack(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
        files: &[AssembledFile],
        progress: &dyn Fn(WriteProgress),
    ) -> Result<(), TransferFailureCause>;

    /// Free bytes on the volume that would receive the pack, or `None` when
    /// the platform cannot answer. `None` means UNKNOWN, never "full": the
    /// caller then skips its pre-write space check rather than refusing a
    /// send it cannot justify. The default answers `None` so a writer that
    /// never learned about volumes degrades to the pre-check-free behavior.
    fn free_space(&self, mount_path: &Path) -> Option<u64> {
        let _ = mount_path;
        None
    }

    /// Whether the device still holds the pack `pack_uuid` as a past write
    /// left it: listed on the wheel, and its content folder holding the very
    /// files — same paths, same sizes — that `manifest` sums up (see
    /// [`pack_manifest`]). Names and sizes only: no file content is read, so
    /// the answer costs a directory walk, never a copy.
    ///
    /// The default answers `false` — "not provably there" — so a writer that
    /// cannot look never lets a send be skipped.
    fn holds_pack(&self, mount_path: &Path, pack_uuid: &str, manifest: &str) -> bool {
        let _ = (mount_path, pack_uuid, manifest);
        false
    }

    /// The files the device holds for the pack `pack_uuid`, when it lists
    /// the pack on its wheel: each file's path relative to the pack folder,
    /// spelled as the volume spells it (`/` separators), and its size. The
    /// files an operating system dropped there are left out.
    ///
    /// `None` when the pack is not on the wheel, has no folder, or its
    /// folder is not a plain tree of regular files. The default answers
    /// `None` — "nothing provably there".
    fn pack_files(&self, mount_path: &Path, pack_uuid: &str) -> Option<Vec<(String, u64)>> {
        let _ = (mount_path, pack_uuid);
        None
    }

    /// Whether the file `rel_path` of the pack's folder — a path
    /// [`pack_files`](Self::pack_files) listed — holds `expected`, BYTE FOR
    /// BYTE: the same size, then every byte read back from the volume. A
    /// file that cannot be read does not hold them. The default answers
    /// `false`.
    fn pack_file_holds(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
        rel_path: &str,
        expected: &[u8],
    ) -> bool {
        let _ = (mount_path, pack_uuid, rel_path, expected);
        false
    }
}

/// The files of a pack, summed up in ONE SHA-256 (lowercase hex): each
/// file's path relative to the pack folder and its size, in path order.
/// What a send writes and what a device holds are compared through it.
///
/// Paths are compared with `/` separators and without ASCII case: a FAT
/// volume may hand a name back in another case than it was written in.
pub fn pack_manifest<'a>(files: impl IntoIterator<Item = (&'a str, u64)>) -> String {
    let mut entries: Vec<(String, u64)> = files
        .into_iter()
        .map(|(path, len)| (path.replace('\\', "/").to_ascii_lowercase(), len))
        .collect();
    entries.sort();
    let mut hasher = Sha256::new();
    for (path, len) in &entries {
        hasher.update((path.len() as u64).to_le_bytes());
        hasher.update(path.as_bytes());
        hasher.update(len.to_le_bytes());
    }
    hasher
        .finalize()
        .iter()
        .fold(String::with_capacity(64), |mut acc, b| {
            acc.push_str(&format!("{b:02x}"));
            acc
        })
}

/// More files than any pack holds: past it a folder is not walked further.
const MAX_PACK_FILES: usize = 65_536;
/// More folders than any pack holds (`rf`, `sf` and their numbered
/// sub-folders): past it a folder is not walked further. A damaged volume
/// can list a folder inside itself; the depth alone would not stop a walk
/// that fans out at every level.
const MAX_PACK_DIRS: usize = 1_024;
/// Deeper than any pack goes (`rf/000/<name>` is three levels).
const MAX_PACK_DEPTH: usize = 8;

/// A name an operating system leaves in a folder it browsed or wrote to,
/// and that is no part of a pack: the macOS companions (`._<name>`,
/// `.DS_Store`) and Windows Explorer's (`Thumbs.db`, `desktop.ini`). A pack
/// names its files `ni`, `li`, `ri`, `si`, `bt`, `nm` and eight-character
/// assets: none can collide.
fn is_os_companion(name: &str) -> bool {
    name.starts_with("._")
        || [".DS_Store", "Thumbs.db", "desktop.ini"]
            .iter()
            .any(|companion| name.eq_ignore_ascii_case(companion))
}

/// Every regular file under `root`, as (path relative to `root` with `/`
/// separators, size). `None` when `root` is not a plain directory tree of
/// regular files within the bounds — a symlink or a special file is never
/// followed, and a folder that cannot be read is not "empty". The files an
/// operating system dropped there ([`is_os_companion`]) are not listed: the
/// device ignores them, and they must not make a pack look rewritten.
fn list_pack_files(root: &Path) -> Option<Vec<(String, u64)>> {
    let mut files = Vec::new();
    let mut walked = 0usize;
    let mut pending: Vec<(std::path::PathBuf, String, usize)> =
        vec![(root.to_path_buf(), String::new(), 0)];
    while let Some((dir, prefix, depth)) = pending.pop() {
        walked += 1;
        if walked > MAX_PACK_DIRS {
            return None;
        }
        if !fs::symlink_metadata(&dir).ok()?.is_dir() {
            return None;
        }
        for entry in fs::read_dir(&dir).ok()? {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            if is_os_companion(&name) {
                continue;
            }
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let meta = fs::symlink_metadata(entry.path()).ok()?;
            if meta.is_dir() {
                if depth + 1 > MAX_PACK_DEPTH {
                    return None;
                }
                pending.push((entry.path(), rel, depth + 1));
            } else if meta.is_file() {
                if files.len() >= MAX_PACK_FILES {
                    return None;
                }
                files.push((rel, meta.len()));
            } else {
                return None;
            }
        }
    }
    Some(files)
}

/// Bytes read from the volume at once when a file is compared.
const COMPARE_CHUNK_BYTES: usize = 256 * 1024;

/// Whether the regular file at `path` holds `expected`, byte for byte: the
/// same size, then every byte read back, in order, up to the first that
/// differs. A link or a special file never does.
fn file_holds(path: &Path, expected: &[u8]) -> std::io::Result<bool> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() != expected.len() as u64 {
        return Ok(false);
    }
    let mut file = fs::File::open(path)?;
    let mut buffer = vec![0u8; expected.len().min(COMPARE_CHUNK_BYTES)];
    for chunk in expected.chunks(COMPARE_CHUNK_BYTES) {
        let read = &mut buffer[..chunk.len()];
        match file.read_exact(read) {
            Ok(()) => {}
            // Shorter than its size said: not the file.
            Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(false),
            Err(err) => return Err(err),
        }
        if read != chunk {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Free bytes of the volume holding `path`: the enumerated mount point that
/// is the LONGEST prefix of the path — the volume the staging copy and the
/// promotion actually land on, even when a parent mount also matches.
/// `None` when no mount point matches (the path is unreachable, or the
/// platform enumerates nothing).
pub fn volume_free_space(path: &Path) -> Option<u64> {
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .iter()
        .filter(|disk| target.starts_with(disk.mount_point()))
        .max_by_key(|disk| disk.mount_point().as_os_str().len())
        .map(|disk| disk.available_space())
}

/// Production writer: stage on the volume + atomic promotion + fsync + `.pi`.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemDeviceV3PackWriter;

impl DeviceV3PackWriter for SystemDeviceV3PackWriter {
    fn free_space(&self, mount_path: &Path) -> Option<u64> {
        volume_free_space(mount_path)
    }

    fn holds_pack(&self, mount_path: &Path, pack_uuid: &str, manifest: &str) -> bool {
        // Listed on the wheel, and its folder holds the very files that
        // were written.
        self.pack_files(mount_path, pack_uuid).is_some_and(|files| {
            pack_manifest(files.iter().map(|(path, len)| (path.as_str(), *len))) == manifest
        })
    }

    fn pack_files(&self, mount_path: &Path, pack_uuid: &str) -> Option<Vec<(String, u64)>> {
        // A FLAM lists its story by FULL UUID and keeps it in `str/`.
        if is_flam_mount(mount_path) {
            let (visible, _hidden) = read_indexes(mount_path).ok()?;
            if !visible.contains(pack_uuid) {
                return None;
            }
            return list_pack_files(&mount_path.join(FLAM_STORY_DIR).join(pack_uuid));
        }
        let uuid_bytes = pack_uuid_bytes(pack_uuid)?;
        let short_id = short_id_from_pack_uuid(pack_uuid)?;
        // Listed on the wheel: a pack the index no longer names is gone for
        // the device, whatever its folder still holds.
        let index = read_pi(&mount_path.join(LUNII_DEVICE_ID_MARKER)).ok()?;
        if !parse_pack_index(&index)
            .uuids
            .iter()
            .any(|listed| listed == &uuid_bytes)
        {
            return None;
        }
        list_pack_files(&mount_path.join(LUNII_CONTENT_DIR).join(short_id))
    }

    fn pack_file_holds(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
        rel_path: &str,
        expected: &[u8],
    ) -> bool {
        // The FLAM keeps the pack under its full canonical UUID; every
        // other volume under the V3 SHORT_ID.
        let root = if is_flam_mount(mount_path) {
            if !is_canonical_pack_uuid(pack_uuid) {
                return false;
            }
            mount_path.join(FLAM_STORY_DIR).join(pack_uuid)
        } else {
            let Some(short_id) = short_id_from_pack_uuid(pack_uuid) else {
                return false;
            };
            mount_path.join(LUNII_CONTENT_DIR).join(short_id)
        };
        safe_rel_join(&root, rel_path)
            .ok()
            .is_some_and(|path| file_holds(&path, expected).unwrap_or(false))
    }

    fn write_pack(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
        files: &[AssembledFile],
        progress: &dyn Fn(WriteProgress),
    ) -> Result<(), TransferFailureCause> {
        let uuid_bytes = pack_uuid_bytes(pack_uuid).ok_or(TransferFailureCause::WriteRejected)?;
        // A FLAM volume carries the pack under its FULL canonical UUID in
        // `str/`; every other volume rides the V3 `.content/<SHORT_ID>`.
        let flam = is_flam_mount(mount_path);
        if flam && !is_canonical_pack_uuid(pack_uuid) {
            return Err(TransferFailureCause::WriteRejected);
        }
        let short_id = if flam {
            None
        } else {
            Some(short_id_from_pack_uuid(pack_uuid).ok_or(TransferFailureCause::WriteRejected)?)
        };

        // Serialize against other writes/deletes on this mount (shared lock).
        let lock = mount_write_lock(mount_path);
        let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());

        // A FLAM write validates the library layout and the CURRENT index
        // before the copy — the text index is what the device shows. A
        // story already listed HIDDEN is refused: publishing a visible copy
        // would show it twice, and a send never repairs that ambiguity. A
        // story already listed VISIBLE is replaced in place, exactly as the
        // V3 path replaces its `.content/<short>` folder — the index append
        // is idempotent, the entry stays one. The append here is the
        // capacity check; the PUBLISH happens after the promotion.
        if flam {
            let stories = mount_path.join(FLAM_STORY_DIR);
            fs::create_dir_all(&stories).map_err(|_| TransferFailureCause::WriteRejected)?;
            let (mut visible, hidden) =
                read_indexes(mount_path).map_err(|_| TransferFailureCause::WriteRejected)?;
            if hidden.contains(pack_uuid) {
                return Err(TransferFailureCause::WriteRejected);
            }
            visible
                .append(pack_uuid)
                .map_err(|_| TransferFailureCause::WriteRejected)?;
        }

        // 1. Stage every file under a temp dir on the volume.
        let staging = Builder::new()
            .prefix(DEVICE_STAGING_PREFIX)
            .tempdir_in(mount_path)
            .map_err(|_| TransferFailureCause::WriteRejected)?;
        let bytes_total: u64 = files.iter().map(|f| f.bytes.len() as u64).sum();
        let mut bytes_done: u64 = 0;
        for file in files {
            let path = safe_rel_join(staging.path(), &file.rel_path)?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|_| TransferFailureCause::WriteRejected)?;
            }
            // EXCLUSIVE create. The staging tree is new, so a file already
            // there is another file of THIS pack: the same path handed
            // twice, or two names the volume holds for one. Written over
            // it, a stage would show or play another stage's media without
            // an error anywhere — the volume has the last word, and the
            // send is refused instead.
            let mut staged =
                fs::File::create_new(&path).map_err(|_| TransferFailureCause::WriteRejected)?;
            staged
                .write_all(&file.bytes)
                .map_err(|_| TransferFailureCause::WriteRejected)?;
            // Honest progress: report ONLY the measurable content copy (staging),
            // monotone and bounded by the total — like the round-trip writer.
            bytes_done = bytes_done.saturating_add(file.bytes.len() as u64);
            progress(WriteProgress {
                bytes_done,
                bytes_total,
            });
        }
        // 2. Durability of the staged tree before any promotion.
        fsync_tree(staging.path()).map_err(|_| TransferFailureCause::WriteRejected)?;

        let content_parent = mount_path.join(if flam {
            FLAM_STORY_DIR
        } else {
            LUNII_CONTENT_DIR
        });
        fs::create_dir_all(&content_parent).map_err(|_| TransferFailureCause::WriteRejected)?;
        // The V3 folder is the SHORT_ID; the FLAM folder is the pack's full
        // canonical UUID — the very string the index lists.
        let folder_name = short_id.as_deref().unwrap_or(pack_uuid);
        let target = content_parent.join(folder_name);

        // 3. If a pack already occupies the folder name, set it aside so the
        //    promote `rename` lands on a free name; remove it only AFTER the new
        //    content is promoted and durable.
        let set_aside = match fs::symlink_metadata(&target) {
            Ok(_) => {
                let aside = content_parent.join(format!("{DEVICE_REPLACED_PREFIX}{folder_name}"));
                let _ = fs::remove_dir_all(&aside); // clear a prior residue
                fs::rename(&target, &aside).map_err(|_| TransferFailureCause::WriteRejected)?;
                Some(aside)
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Err(TransferFailureCause::WriteRejected),
        };

        // Persist the staging dir (cancel TempDir's drop-cleanup) so the rename
        // owns it; a failure past here leaves a swept-later residue.
        let staging_path = staging.keep();
        if let Err(err) = promote(&staging_path, &target) {
            let _ = fs::remove_dir_all(&staging_path);
            return Err(err);
        }
        let _ = fsync_dir(&content_parent);
        if let Some(aside) = set_aside {
            let _ = fs::remove_dir_all(&aside);
        }

        // 4. FILES FIRST, INDEX SECOND: publish the pack UUID only after the
        //    promotion is durable.
        if flam {
            // The FLAM persists the UUID on a FRESH read of the index, after
            // the rename: the device may have touched the index during the
            // copy, and a stale append would overwrite it. The re-read also
            // re-validates the layout and re-refuses a story that has since
            // been hidden. A VISIBLE listing is the in-place replace: the
            // append below stays idempotent, the entry stays one.
            let (visible, hidden) =
                read_indexes(mount_path).map_err(|_| TransferFailureCause::WriteRejected)?;
            if hidden.contains(pack_uuid) {
                return Err(TransferFailureCause::WriteRejected);
            }
            let mut visible = visible;
            visible
                .append(pack_uuid)
                .map_err(|_| TransferFailureCause::WriteRejected)?;
            visible
                .persist(mount_path)
                .map_err(|_| TransferFailureCause::WriteRejected)?;
        } else {
            // Append the UUID to `.pi` (idempotent).
            let pi_path = mount_path.join(LUNII_DEVICE_ID_MARKER);
            let current = read_pi(&pi_path)?;
            let updated = append_pack_uuid(&current, &uuid_bytes);
            if updated != current {
                write_pi_atomically(mount_path, &pi_path, &updated)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::device::{
        parse_pack_index, FLAM_HIDDEN_LIBRARY_INDEX_REL, FLAM_LIBRARY_INDEX_REL, FLAM_STORY_DIR,
    };
    use crate::infrastructure::device::fixtures::temp_flam_mount;
    use tempfile::tempdir;

    const UUID: &str = "93ff05bf-2c00-4bca-bef0-2b779838693b";
    const SHORT: &str = "9838693B";

    fn files() -> Vec<AssembledFile> {
        vec![
            AssembledFile {
                rel_path: "ni".into(),
                bytes: vec![1, 2, 3],
            },
            AssembledFile {
                rel_path: "rf/000/AAAA1234".into(),
                bytes: vec![9; 10],
            },
        ]
    }

    fn noop_progress(_: WriteProgress) {}

    /// The manifest of `files` as a send remembers it.
    fn manifest_of(files: &[AssembledFile]) -> String {
        pack_manifest(
            files
                .iter()
                .map(|file| (file.rel_path.as_str(), file.bytes.len() as u64)),
        )
    }

    /// A volume holding the pack `UUID` as `files()` wrote it.
    fn written_volume() -> tempfile::TempDir {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), []).unwrap();
        SystemDeviceV3PackWriter
            .write_pack(dir.path(), UUID, &files(), &noop_progress)
            .expect("write");
        dir
    }

    #[test]
    fn pack_manifest_is_one_sha256_of_paths_and_sizes_whatever_the_order() {
        let manifest = pack_manifest([("ni", 3), ("rf/000/AAAA1234", 10)]);
        assert_eq!(manifest.len(), 64);
        assert!(manifest
            .chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)));
        // The order the files are listed in changes nothing.
        assert_eq!(
            manifest,
            pack_manifest([("rf/000/AAAA1234", 10), ("ni", 3)])
        );
        // A FAT volume may hand a name back in another case, and Windows a
        // path with its own separator.
        assert_eq!(
            manifest,
            pack_manifest([("NI", 3), ("RF\\000\\aaaa1234", 10)])
        );
    }

    #[test]
    fn pack_manifest_changes_with_a_size_a_name_or_the_set_of_files() {
        let manifest = pack_manifest([("ni", 3), ("rf/000/AAAA1234", 10)]);
        assert_ne!(
            manifest,
            pack_manifest([("ni", 4), ("rf/000/AAAA1234", 10)])
        );
        assert_ne!(
            manifest,
            pack_manifest([("ni", 3), ("rf/000/AAAA1235", 10)])
        );
        assert_ne!(manifest, pack_manifest([("ni", 3)]));
        assert_ne!(
            manifest,
            pack_manifest([("ni", 3), ("rf/000/AAAA1234", 10), ("nm", 0)])
        );
        // Two files are never read as one: (`a`, `b…`) is not (`ab`, `…`).
        assert_ne!(
            pack_manifest([("a", 1), ("b", 1)]),
            pack_manifest([("ab", 1)])
        );
    }

    #[test]
    fn holds_a_pack_exactly_as_it_was_written() {
        let dir = written_volume();
        assert!(SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest_of(&files())));
    }

    #[test]
    fn holds_a_pack_an_operating_system_left_its_own_files_in() {
        let manifest = manifest_of(&files());
        let dir = written_volume();
        let content = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        // macOS: a companion beside a file, and the folder's own.
        fs::write(content.join("._ni"), [0; 4096]).unwrap();
        fs::write(content.join(".DS_Store"), [0; 6148]).unwrap();
        fs::write(content.join("rf/000/._AAAA1234"), [0; 4096]).unwrap();
        // Windows Explorer.
        fs::write(content.join("rf/000/Thumbs.db"), [0; 16]).unwrap();
        fs::write(content.join("DESKTOP.INI"), [0; 16]).unwrap();
        assert!(SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest));

        // …which never hides a file of the pack that is missing.
        fs::remove_file(content.join("ni")).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest));
    }

    #[test]
    fn does_not_hold_a_pack_whose_files_are_not_the_ones_that_were_written() {
        let manifest = manifest_of(&files());
        let content = |dir: &Path| dir.join(LUNII_CONTENT_DIR).join(SHORT);

        // A file is missing.
        let dir = written_volume();
        fs::remove_file(content(dir.path()).join("rf/000/AAAA1234")).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest));

        // A file was cut short.
        let dir = written_volume();
        fs::write(content(dir.path()).join("rf/000/AAAA1234"), [9; 4]).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest));

        // A file was added.
        let dir = written_volume();
        fs::write(content(dir.path()).join("nm"), []).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest));

        // The whole folder is gone, the index still names the pack.
        let dir = written_volume();
        fs::remove_dir_all(content(dir.path())).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest));

        // Another send's manifest.
        let dir = written_volume();
        assert!(!SystemDeviceV3PackWriter.holds_pack(
            dir.path(),
            UUID,
            &pack_manifest([("ni", 3)])
        ));
    }

    #[test]
    fn does_not_hold_a_pack_the_index_no_longer_lists() {
        // The files are all there, but the wheel no longer names the pack:
        // for the device, the story is gone.
        let dir = written_volume();
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), []).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest_of(&files())));

        // No index at all, or a pack identifier that is not one.
        let dir = written_volume();
        fs::remove_file(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest_of(&files())));
        let dir = written_volume();
        assert!(!SystemDeviceV3PackWriter.holds_pack(
            dir.path(),
            "not-a-uuid",
            &manifest_of(&files())
        ));
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_a_link_inside_a_pack_folder() {
        // A link where a file was written: the folder is not the plain tree
        // a send leaves, whatever the link points at.
        let dir = written_volume();
        let content = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        let outside = dir.path().join("elsewhere");
        fs::write(&outside, [9; 10]).unwrap();
        fs::remove_file(content.join("rf/000/AAAA1234")).unwrap();
        std::os::unix::fs::symlink(&outside, content.join("rf/000/AAAA1234")).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest_of(&files())));
    }

    #[test]
    fn lists_the_files_of_a_pack_the_wheel_names_and_no_other() {
        let dir = written_volume();
        let mut listed = SystemDeviceV3PackWriter
            .pack_files(dir.path(), UUID)
            .expect("the pack is on the wheel");
        listed.sort();
        assert_eq!(
            listed,
            vec![("ni".to_string(), 3), ("rf/000/AAAA1234".to_string(), 10)]
        );
        // A pack the wheel does not name, one that is no pack identifier,
        // and a pack that lost its folder: nothing provably there.
        let other = "93ff05bf-2c00-4bca-bef0-2b7798386900";
        assert_eq!(SystemDeviceV3PackWriter.pack_files(dir.path(), other), None);
        assert_eq!(
            SystemDeviceV3PackWriter.pack_files(dir.path(), "not-a-uuid"),
            None
        );
        fs::remove_dir_all(dir.path().join(LUNII_CONTENT_DIR).join(SHORT)).unwrap();
        assert_eq!(SystemDeviceV3PackWriter.pack_files(dir.path(), UUID), None);
    }

    /// Bytes that depend on their position, so a misplaced read shows.
    fn patterned(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    /// A volume whose pack folder holds one file, `name`, with `bytes`.
    fn volume_with_file(name: &str, bytes: &[u8]) -> tempfile::TempDir {
        let dir = tempdir().unwrap();
        let path = dir.path().join(LUNII_CONTENT_DIR).join(SHORT).join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
        dir
    }

    fn holds(dir: &tempfile::TempDir, name: &str, expected: &[u8]) -> bool {
        SystemDeviceV3PackWriter.pack_file_holds(dir.path(), UUID, name, expected)
    }

    #[test]
    fn a_file_holds_the_bytes_only_when_every_one_is_there() {
        // Longer than two reads of the comparison, to cross their boundary.
        let bytes = patterned(2 * COMPARE_CHUNK_BYTES + 1_000);
        let dir = volume_with_file("sf/000/BBBB5678", &bytes);
        assert!(holds(&dir, "sf/000/BBBB5678", &bytes));
        // One byte, anywhere: the first, the last, the middle of a media,
        // either side of a read boundary.
        for at in [
            0,
            bytes.len() / 2,
            COMPARE_CHUNK_BYTES - 1,
            COMPARE_CHUNK_BYTES,
            2 * COMPARE_CHUNK_BYTES,
            bytes.len() - 1,
        ] {
            let mut other = bytes.clone();
            other[at] ^= 0x01;
            assert!(!holds(&dir, "sf/000/BBBB5678", &other), "byte {at}");
        }
        // Another size, either way.
        assert!(!holds(&dir, "sf/000/BBBB5678", &bytes[..bytes.len() - 1]));
        let mut longer = bytes.clone();
        longer.push(0);
        assert!(!holds(&dir, "sf/000/BBBB5678", &longer));
        // A file of exactly one read, and of one byte.
        let exact = patterned(COMPARE_CHUNK_BYTES);
        let dir = volume_with_file("rf/000/AAAA1234", &exact);
        assert!(holds(&dir, "rf/000/AAAA1234", &exact));
        let mut other = exact.clone();
        other[COMPARE_CHUNK_BYTES - 1] ^= 0x01;
        assert!(!holds(&dir, "rf/000/AAAA1234", &other));
        let dir = volume_with_file("bt", &[7]);
        assert!(holds(&dir, "bt", &[7]));
        assert!(!holds(&dir, "bt", &[8]));
        // An empty file holds no byte, and nothing else.
        let empty = volume_with_file("nm", &[]);
        assert!(holds(&empty, "nm", &[]));
        assert!(!holds(&empty, "nm", &[0]));
    }

    #[test]
    fn a_file_that_is_not_there_or_not_under_the_pack_folder_holds_nothing() {
        let dir = volume_with_file("ni", &[1, 2, 3]);
        assert!(holds(&dir, "ni", &[1, 2, 3]));
        assert!(!holds(&dir, "li", &[1, 2, 3]));
        // A folder is no file.
        fs::create_dir_all(dir.path().join(LUNII_CONTENT_DIR).join(SHORT).join("rf")).unwrap();
        assert!(!holds(&dir, "rf", &[]));
        // A path is never followed out of the pack folder.
        fs::write(dir.path().join("outside"), [1, 2, 3]).unwrap();
        for escape in ["../../outside", "/outside", "./ni", "rf//ni", ""] {
            assert!(!holds(&dir, escape, &[1, 2, 3]), "{escape:?}");
        }
        // Nor is a pack that is no pack identifier looked for.
        assert!(!SystemDeviceV3PackWriter.pack_file_holds(
            dir.path(),
            "not-a-uuid",
            "ni",
            &[1, 2, 3]
        ));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_never_holds_the_bytes_of_the_file_it_points_at() {
        let dir = volume_with_file("ni", &[1, 2, 3]);
        let folder = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        std::os::unix::fs::symlink(folder.join("ni"), folder.join("li")).unwrap();
        assert!(!holds(&dir, "li", &[1, 2, 3]));
    }

    #[test]
    fn a_pack_folder_with_more_folders_than_any_pack_holds_is_not_walked_to_the_end() {
        // A damaged volume can list folders without end; a pack holds a
        // handful. Past the bound the folder is no pack, and nothing is said
        // to be there.
        let dir = written_volume();
        let content = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        assert!(SystemDeviceV3PackWriter
            .pack_files(dir.path(), UUID)
            .is_some());
        for n in 0..MAX_PACK_DIRS {
            fs::create_dir(content.join(format!("d{n}"))).unwrap();
        }
        assert_eq!(SystemDeviceV3PackWriter.pack_files(dir.path(), UUID), None);
        assert!(!SystemDeviceV3PackWriter.holds_pack(dir.path(), UUID, &manifest_of(&files())));
    }

    #[test]
    fn a_writer_that_cannot_look_never_claims_to_hold_a_pack() {
        struct Blind;
        impl DeviceV3PackWriter for Blind {
            fn write_pack(
                &self,
                _mount: &Path,
                _pack_uuid: &str,
                _files: &[AssembledFile],
                _progress: &dyn Fn(WriteProgress),
            ) -> Result<(), TransferFailureCause> {
                Ok(())
            }
        }
        assert!(!Blind.holds_pack(Path::new("/nowhere"), UUID, "m"));
    }

    #[test]
    fn writes_the_files_and_indexes_the_uuid() {
        let dir = tempdir().unwrap();
        // A pre-existing (empty) .pi so read_pi succeeds.
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), []).unwrap();

        SystemDeviceV3PackWriter
            .write_pack(dir.path(), UUID, &files(), &noop_progress)
            .expect("write");

        let content = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        assert_eq!(fs::read(content.join("ni")).unwrap(), vec![1, 2, 3]);
        assert_eq!(
            fs::read(content.join("rf/000/AAAA1234")).unwrap(),
            vec![9; 10]
        );
        // The UUID is now listed in `.pi`.
        let pi = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        let listed = parse_pack_index(&pi)
            .uuids
            .iter()
            .any(|u| u == &pack_uuid_bytes(UUID).unwrap());
        assert!(listed, "the written pack is indexed in .pi");
    }

    /// Full pipeline ground truth (write to a SCRATCH copy, never the real
    /// device): transcode + assemble a real pack, WRITE it to the scratch mount,
    /// then assert every file under the reference device pack now exists on the
    /// scratch mount byte-for-byte, and the `.pi` lists the UUID. Env:
    /// RUSTORY_TEST_STORYJSON, RUSTORY_TEST_ASSETS, RUSTORY_TEST_MD,
    /// RUSTORY_TEST_WRITE_MOUNT (scratch), RUSTORY_TEST_CONTENT_REF (real
    /// device `.content/<SHORTID>`), RUSTORY_TEST_UUID.
    #[test]
    #[ignore = "manual: writes to a scratch device copy; needs the env set"]
    fn writes_a_real_pack_to_a_scratch_device_matching_the_reference() {
        use crate::domain::device::{transcode_pack, StudioStoryPack};
        use crate::infrastructure::device::assemble_v3_pack;
        use std::path::PathBuf;

        let json =
            std::fs::read_to_string(std::env::var("RUSTORY_TEST_STORYJSON").unwrap()).unwrap();
        let pack: StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        let md = std::fs::read(std::env::var("RUSTORY_TEST_MD").unwrap()).unwrap();
        let assets = PathBuf::from(std::env::var("RUSTORY_TEST_ASSETS").unwrap());
        let files = assemble_v3_pack(&transcoded, &md, &|f| std::fs::read(assets.join(f)).ok())
            .expect("assemble");

        let mount = PathBuf::from(std::env::var("RUSTORY_TEST_WRITE_MOUNT").unwrap());
        let uuid = std::env::var("RUSTORY_TEST_UUID").unwrap();
        SystemDeviceV3PackWriter
            .write_pack(&mount, &uuid, &files, &noop_progress)
            .expect("write to scratch");

        let short = short_id_from_pack_uuid(&uuid).unwrap();
        let written = mount.join(LUNII_CONTENT_DIR).join(&short);
        let reference = PathBuf::from(std::env::var("RUSTORY_TEST_CONTENT_REF").unwrap());
        let mut checked = 0usize;
        fn walk(dir: &Path, base: &Path, written: &Path, checked: &mut usize) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let p = entry.path();
                if p.is_dir() {
                    walk(&p, base, written, checked);
                } else {
                    let rel = p.strip_prefix(base).unwrap();
                    let mine = std::fs::read(written.join(rel))
                        .unwrap_or_else(|_| panic!("scratch missing {rel:?}"));
                    let refb = std::fs::read(&p).unwrap();
                    assert_eq!(mine, refb, "mismatch on {rel:?}");
                    *checked += 1;
                }
            }
        }
        walk(&reference, &reference, &written, &mut checked);
        // The written pack is indexed.
        let pi = std::fs::read(mount.join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert!(parse_pack_index(&pi)
            .uuids
            .iter()
            .any(|u| u == &pack_uuid_bytes(&uuid).unwrap()));
        eprintln!("[v3write-smoke] {checked} files written to scratch match the device ✓");
    }

    #[test]
    fn two_files_bound_for_one_path_are_refused_and_the_device_keeps_what_it_held() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), []).unwrap();
        // The pack is already on the device.
        SystemDeviceV3PackWriter
            .write_pack(dir.path(), UUID, &files(), &noop_progress)
            .expect("first write");
        let index_before = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();

        // A new version of it in which two files are bound for one path:
        // the second would replace the first.
        let clashing = vec![
            AssembledFile {
                rel_path: "ni".into(),
                bytes: vec![4, 5, 6],
            },
            AssembledFile {
                rel_path: "rf/000/AAAA1234".into(),
                bytes: vec![1; 10],
            },
            AssembledFile {
                rel_path: "rf/000/AAAA1234".into(),
                bytes: vec![2; 10],
            },
        ];
        let refusal = SystemDeviceV3PackWriter
            .write_pack(dir.path(), UUID, &clashing, &noop_progress)
            .expect_err("one file never replaces another");
        assert_eq!(refusal, TransferFailureCause::WriteRejected);

        // The device still holds the pack it held, whole, and its index.
        let content = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        assert_eq!(fs::read(content.join("ni")).unwrap(), vec![1, 2, 3]);
        assert_eq!(
            fs::read(content.join("rf/000/AAAA1234")).unwrap(),
            vec![9; 10]
        );
        assert_eq!(
            fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap(),
            index_before
        );
    }

    #[test]
    fn replacing_an_existing_pack_swaps_the_content_and_keeps_one_index_entry() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), []).unwrap();
        // First write.
        SystemDeviceV3PackWriter
            .write_pack(dir.path(), UUID, &files(), &noop_progress)
            .expect("first write");
        // Second write with DIFFERENT content replaces it.
        let new_files = vec![AssembledFile {
            rel_path: "ni".into(),
            bytes: vec![7, 7, 7, 7],
        }];
        SystemDeviceV3PackWriter
            .write_pack(dir.path(), UUID, &new_files, &noop_progress)
            .expect("replace");

        let content = dir.path().join(LUNII_CONTENT_DIR).join(SHORT);
        assert_eq!(fs::read(content.join("ni")).unwrap(), vec![7, 7, 7, 7]);
        // Old-only file is gone (full replacement, not a merge).
        assert!(!content.join("rf/000/AAAA1234").exists());
        // Still exactly one .pi entry (append is idempotent).
        let pi = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert_eq!(pi.len(), 16, "one 16-byte uuid, not duplicated");
        // No set-aside residue left behind.
        let residue: Vec<_> = fs::read_dir(dir.path().join(LUNII_CONTENT_DIR))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(DEVICE_REPLACED_PREFIX)
            })
            .collect();
        assert!(residue.is_empty(), "the set-aside old pack was removed");
    }

    // ===== FLAM volume (a .mdf marker: the pack goes in str/<full uuid>
    // and the index is the etc/library/list text file) =====

    /// A FLAM volume holding the pack `UUID` as `files()` wrote it.
    fn written_flam_volume() -> (tempfile::TempDir, std::path::PathBuf) {
        let (dir, root) = temp_flam_mount();
        SystemDeviceV3PackWriter
            .write_pack(&root, UUID, &files(), &noop_progress)
            .expect("write");
        (dir, root)
    }

    #[test]
    fn writes_the_flam_files_under_str_and_publishes_the_uuid_in_the_text_index() {
        let (_guard, root) = temp_flam_mount();

        SystemDeviceV3PackWriter
            .write_pack(&root, UUID, &files(), &noop_progress)
            .expect("write");

        // The pack lives under str/<FULL-UUID>, not under a short id.
        let content = root.join(FLAM_STORY_DIR).join(UUID);
        assert_eq!(fs::read(content.join("ni")).unwrap(), vec![1, 2, 3]);
        assert_eq!(
            fs::read(content.join("rf/000/AAAA1234")).unwrap(),
            vec![9; 10]
        );
        // …and the FULL UUID is what the story dir is named.
        assert!(!root.join(FLAM_STORY_DIR).join(SHORT).exists());

        // The text index lists the pack, one line.
        assert_eq!(
            fs::read_to_string(root.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{UUID}\n")
        );

        // The V3 markers are never created on a FLAM volume.
        assert!(!root.join(LUNII_DEVICE_ID_MARKER).exists());
        assert!(!root.join(LUNII_CONTENT_DIR).exists());
        assert!(!root.join(FLAM_HIDDEN_LIBRARY_INDEX_REL).exists());

        // And the write is visible to the lookup helpers.
        assert!(SystemDeviceV3PackWriter.holds_pack(&root, UUID, &manifest_of(&files())));
        let mut listed = SystemDeviceV3PackWriter
            .pack_files(&root, UUID)
            .expect("the pack is on the list");
        listed.sort();
        assert_eq!(
            listed,
            vec![("ni".to_string(), 3), ("rf/000/AAAA1234".to_string(), 10)]
        );
        assert!(SystemDeviceV3PackWriter.pack_file_holds(&root, UUID, "ni", &[1, 2, 3]));
    }

    #[test]
    fn replacing_an_existing_flam_pack_swaps_the_content_and_keeps_one_index_entry() {
        let (_guard, root) = written_flam_volume();
        let new_files = vec![AssembledFile {
            rel_path: "ni".into(),
            bytes: vec![7, 7, 7, 7],
        }];
        SystemDeviceV3PackWriter
            .write_pack(&root, UUID, &new_files, &noop_progress)
            .expect("replace");

        let content = root.join(FLAM_STORY_DIR).join(UUID);
        assert_eq!(fs::read(content.join("ni")).unwrap(), vec![7, 7, 7, 7]);
        // Old-only file is gone (full replacement, not a merge).
        assert!(!content.join("rf/000/AAAA1234").exists());
        // Still exactly one entry, and no set-aside residue in str/.
        assert_eq!(
            fs::read_to_string(root.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{UUID}\n")
        );
        let residue: Vec<_> = fs::read_dir(root.join(FLAM_STORY_DIR))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(DEVICE_REPLACED_PREFIX)
            })
            .collect();
        assert!(residue.is_empty(), "the set-aside old pack was removed");
    }

    #[test]
    fn a_flam_write_refuses_a_hidden_story_but_replaces_a_visible_one() {
        // Already listed in the HIDDEN index: publishing a visible copy
        // would show the story twice — refused, nothing written.
        let (_guard, root) = temp_flam_mount();
        fs::create_dir_all(root.join("etc/library")).unwrap();
        fs::write(root.join(FLAM_LIBRARY_INDEX_REL), []).unwrap();
        fs::write(root.join(FLAM_HIDDEN_LIBRARY_INDEX_REL), UUID).unwrap();
        let refusal = SystemDeviceV3PackWriter
            .write_pack(&root, UUID, &files(), &noop_progress)
            .expect_err("a hidden story is never re-published visible");
        assert_eq!(refusal, TransferFailureCause::WriteRejected);
        assert!(fs::read_dir(root.join(FLAM_STORY_DIR)).unwrap().count() == 0);
        assert_eq!(
            fs::read_to_string(root.join(FLAM_HIDDEN_LIBRARY_INDEX_REL)).unwrap(),
            UUID
        );

        // Already listed VISIBLE without its folder (a dangling entry):
        // the send repairs the listing by writing the content, the entry
        // stays one.
        let (_guard, root) = temp_flam_mount();
        fs::create_dir_all(root.join("etc/library")).unwrap();
        fs::write(root.join(FLAM_LIBRARY_INDEX_REL), UUID).unwrap();
        SystemDeviceV3PackWriter
            .write_pack(&root, UUID, &files(), &noop_progress)
            .expect("a dangling entry is repaired, not doubled");
        assert_eq!(
            fs::read_to_string(root.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{UUID}\n")
        );
        assert!(root.join(FLAM_STORY_DIR).join(UUID).join("ni").exists());

        // A listed pack that keeps its folder: the send replaces it, the
        // entry stays one — a re-send is not a refusal.
        let (_guard, root) = written_flam_volume();
        SystemDeviceV3PackWriter
            .write_pack(&root, UUID, &files(), &noop_progress)
            .expect("the same pack is replaced in place");
        assert_eq!(
            fs::read_to_string(root.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{UUID}\n")
        );
    }

    #[test]
    fn a_flam_hold_follows_the_text_list_and_the_full_uuid_folder() {
        let (_guard, root) = written_flam_volume();
        // The list no longer names the pack: for the device, the story is
        // gone, whatever its folder still holds.
        fs::write(root.join(FLAM_LIBRARY_INDEX_REL), []).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(&root, UUID, &manifest_of(&files())));
        assert_eq!(SystemDeviceV3PackWriter.pack_files(&root, UUID), None);

        // The folder is gone, the list still names the pack: no files to
        // prove.
        let (_guard, root) = written_flam_volume();
        fs::remove_dir_all(root.join(FLAM_STORY_DIR).join(UUID)).unwrap();
        assert!(!SystemDeviceV3PackWriter.holds_pack(&root, UUID, &manifest_of(&files())));
        assert_eq!(SystemDeviceV3PackWriter.pack_files(&root, UUID), None);

        // A pack the list does not name, one that is no pack identifier:
        // nothing provably there.
        let (_guard, root) = written_flam_volume();
        let other = "93ff05bf-2c00-4bca-bef0-2b7798386900";
        assert_eq!(SystemDeviceV3PackWriter.pack_files(&root, other), None);
        assert_eq!(
            SystemDeviceV3PackWriter.pack_files(&root, "not-a-uuid"),
            None
        );
        assert!(!SystemDeviceV3PackWriter.pack_file_holds(&root, "not-a-uuid", "ni", &[1, 2, 3]));
    }
}
