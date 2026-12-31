//! Deletes a story already present on a supported volume — the inverse of the
//! [`writer`](super::writer). No decryption, no format knowledge: deleting only
//! removes opaque bytes the device already held. The Lunii sequence below works
//! on V3 exactly like V1/V2; [`flam`] handles FLAM text indexes and full UUID
//! directories, including deletion of the last visible story.
//!
//! Safety contract — the MIRROR of the writer's "files first, index second":
//!   1. acquire the per-mount write lock (shared with the writer, so a delete
//!      and a transfer on the same volume never race the `.pi` read-modify-write);
//!   2. read the FRESHEST `.pi` (F7 corruption guard); if the UUID is the ONLY
//!      pack it lists, it stays ([`DeleteOutcome::LastPackKept`]) — the index is
//!      never emptied, because a volume is recognized as a device by the packs
//!      its `.pi` lists. A UUID `.pi` does not list is looked up among the packs
//!      another tool masked (`.pi.hidden`, disjoint from `.pi`) and deleted from
//!      there the same way; listed in neither, the delete is a no-op
//!      ([`DeleteOutcome::NotPresent`], idempotent);
//!   3. **INDEX FIRST** — rewrite `.pi` WITHOUT the UUID, atomically (temp +
//!      `rename` + fsync). The story disappears from the library the instant this
//!      lands;
//!   4. **CONTENT SECOND** — remove `.content/<SHORT_ID>` (no-follow: a symlinked
//!      or non-directory target is left untouched, never followed), then fsync the
//!      `.content` parent.
//!
//! An interruption between steps 3 and 4 can only ORPHAN a content folder
//! (harmless, reclaimable) — it can never leave a `.pi` entry pointing at deleted
//! content. A content-removal I/O error after a successful delist is therefore
//! non-fatal: the story is already gone from the library.
//!
//! A trait keeps the application layer testable without a real volume
//! ([`MockDevicePackDeleter`](super::mock::MockDevicePackDeleter)).

use std::fs;
use std::path::Path;

use crate::domain::device::{
    parse_pack_index, DeviceFamily, LUNII_CONTENT_DIR, LUNII_DEVICE_ID_MARKER,
    LUNII_HIDDEN_INDEX_MARKER,
};
use crate::domain::transfer::{
    pack_uuid_bytes, remove_pack_uuid, short_id_from_pack_uuid, TransferFailureCause,
};

use super::writer::{fsync_dir, mount_write_lock, read_pi, write_pi_atomically};

#[path = "flam_deleter.rs"]
mod flam;

/// What a delete CONSTATED. After `Deleted` and `NotPresent` the story is not
/// on the device's list; after `LastPackKept` it still is, untouched.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeleteOutcome {
    /// The UUID was listed and has been delisted; its content folder was removed
    /// (or was already absent / left untouched because unprovable).
    Deleted,
    /// The UUID was not in the index — nothing to delete (a re-issued delete, or
    /// a stale selection after a concurrent re-read).
    NotPresent,
    /// The UUID is the ONLY pack a Lunii visible index lists: nothing was written. An
    /// emptied `.pi` reads as a volume whose device markers are incomplete —
    /// the device could no longer be identified, added to or deleted from.
    LastPackKept,
}

/// A delete failure plus whether the DEVICE was already mutated (`.pi`
/// rewritten) when it happened — the honest input for a `Failed` vs `Incomplete`
/// distinction, mirroring [`WriteFailure`](super::writer::WriteFailure).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeleteFailure {
    pub cause: TransferFailureCause,
    pub reached_device_mutation: bool,
}

fn clean(cause: TransferFailureCause) -> DeleteFailure {
    DeleteFailure {
        cause,
        reached_device_mutation: false,
    }
}

/// Removes a story from a writable Lunii volume: delist its `.pi` entry, then
/// remove its content folder. MUST update `.pi` BEFORE touching the content so an
/// interruption can only orphan content, never dangle the index.
pub trait DevicePackDeleter: Send + Sync + 'static {
    fn delete_pack(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
    ) -> Result<DeleteOutcome, DeleteFailure>;

    /// Dispatch using the freshly scanned family. Legacy implementations only
    /// know the Lunii layout and must never apply it to another family.
    fn delete_pack_for_family(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
        family: DeviceFamily,
    ) -> Result<DeleteOutcome, DeleteFailure> {
        match family {
            DeviceFamily::Lunii => self.delete_pack(mount_path, pack_uuid),
            DeviceFamily::Flam => Err(clean(TransferFailureCause::WriteRejected)),
        }
    }
}

/// Production deleter: atomic `.pi` rewrite + no-follow content removal + fsync.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemDevicePackDeleter;

impl DevicePackDeleter for SystemDevicePackDeleter {
    fn delete_pack_for_family(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
        family: DeviceFamily,
    ) -> Result<DeleteOutcome, DeleteFailure> {
        match family {
            DeviceFamily::Lunii => self.delete_pack(mount_path, pack_uuid),
            DeviceFamily::Flam => flam::delete_pack(mount_path, pack_uuid),
        }
    }

    fn delete_pack(
        &self,
        mount_path: &Path,
        pack_uuid: &str,
    ) -> Result<DeleteOutcome, DeleteFailure> {
        // Canonicalize the identifiers up-front — a non-canonical UUID is a
        // programming error (the caller passes the value the read surfaced),
        // refused before any device touch.
        let uuid_bytes =
            pack_uuid_bytes(pack_uuid).ok_or_else(|| clean(TransferFailureCause::WriteRejected))?;
        let short_id = short_id_from_pack_uuid(pack_uuid)
            .ok_or_else(|| clean(TransferFailureCause::WriteRejected))?;

        // Serialize against writes AND other deletes on the same volume (shared
        // lock map): the `.pi` read-modify-write must be atomic per mount.
        let lock = mount_write_lock(mount_path);
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

        let pi_path = mount_path.join(LUNII_DEVICE_ID_MARKER);
        let current = read_pi(&pi_path).map_err(clean)?;

        let listed = parse_pack_index(&current)
            .uuids
            .iter()
            .any(|existing| existing == &uuid_bytes);
        if !listed {
            // Not on the wheel: the pack may be one another tool masked.
            return delete_hidden_pack(mount_path, &uuid_bytes, &short_id);
        }

        // Never empty the index: the only pack it lists stays, untouched.
        let updated = remove_pack_uuid(&current, &uuid_bytes);
        if parse_pack_index(&updated).uuids.is_empty() {
            return Ok(DeleteOutcome::LastPackKept);
        }

        // INDEX FIRST: delist atomically. A failure here leaves the ORIGINAL
        // `.pi` intact (temp + persist is atomic), so the device is not mutated.
        write_pi_atomically(mount_path, &pi_path, &updated).map_err(clean)?;

        // CONTENT SECOND.
        remove_pack_content(mount_path, &short_id);

        Ok(DeleteOutcome::Deleted)
    }
}

/// Delete a pack listed in `.pi.hidden` — the packs another tool masked: off
/// the wheel, still stored. Same order as a wheel pack: delist atomically,
/// then remove the content. The hidden index may end up empty: unlike `.pi`
/// it is optional, and no device is recognized by it.
///
/// Idempotent: a UUID the hidden index does not list either is nothing to
/// delete (never mutate on a no-op — a stale/duplicate delete stays
/// harmless), and so is a hidden index that is absent or cannot be read.
fn delete_hidden_pack(
    mount_path: &Path,
    uuid_bytes: &[u8; 16],
    short_id: &str,
) -> Result<DeleteOutcome, DeleteFailure> {
    let hidden_path = mount_path.join(LUNII_HIDDEN_INDEX_MARKER);
    let Ok(hidden) = read_pi(&hidden_path) else {
        return Ok(DeleteOutcome::NotPresent);
    };
    let listed = parse_pack_index(&hidden)
        .uuids
        .iter()
        .any(|existing| existing == uuid_bytes);
    if !listed {
        return Ok(DeleteOutcome::NotPresent);
    }

    let updated = remove_pack_uuid(&hidden, uuid_bytes);
    write_pi_atomically(mount_path, &hidden_path, &updated).map_err(clean)?;
    remove_pack_content(mount_path, short_id);

    Ok(DeleteOutcome::Deleted)
}

/// CONTENT SECOND (best-effort, non-fatal): the story is already gone from the
/// library. Remove the payload folder no-follow; a symlinked or non-directory
/// target is left untouched (never followed/clobbered), and an absent one is
/// already done. A removal I/O error only orphans content.
fn remove_pack_content(mount_path: &Path, short_id: &str) {
    let content_parent = mount_path.join(LUNII_CONTENT_DIR);
    let content_dir = content_parent.join(short_id);
    if let Ok(meta) = fs::symlink_metadata(&content_dir) {
        if meta.is_dir() {
            let _ = fs::remove_dir_all(&content_dir);
            let _ = fsync_dir(&content_parent);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::transfer::pack_uuid_bytes;
    use std::fs;
    use tempfile::tempdir;

    const A: &str = "11111111-1111-1111-1111-1111aaaaaaaa";
    const TARGET: &str = "22222222-2222-2222-2222-2222bbbbbbbb";
    const C: &str = "33333333-3333-3333-3333-3333cccccccc";

    fn short(uuid: &str) -> String {
        uuid[uuid.len() - 8..].to_ascii_uppercase()
    }

    /// Build a fake device volume: a `.pi` listing `uuids` back-to-back, and a
    /// `.content/<SHORT_ID>/ni` payload for each — the shape the deleter mutates.
    fn setup_device(uuids: &[&str]) -> tempfile::TempDir {
        let dir = tempdir().expect("tempdir");
        let mut pi = Vec::new();
        for u in uuids {
            pi.extend_from_slice(&pack_uuid_bytes(u).unwrap());
        }
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), &pi).unwrap();
        for u in uuids {
            let cdir = dir.path().join(LUNII_CONTENT_DIR).join(short(u));
            fs::create_dir_all(&cdir).unwrap();
            fs::write(cdir.join("ni"), b"opaque-bytes").unwrap();
        }
        dir
    }

    /// List `uuids` in the hidden index, each with its content folder.
    fn hide_packs(dir: &Path, uuids: &[&str]) {
        let mut hidden = Vec::new();
        for u in uuids {
            hidden.extend_from_slice(&pack_uuid_bytes(u).unwrap());
        }
        fs::write(dir.join(LUNII_HIDDEN_INDEX_MARKER), &hidden).unwrap();
        for u in uuids {
            let cdir = dir.join(LUNII_CONTENT_DIR).join(short(u));
            fs::create_dir_all(&cdir).unwrap();
            fs::write(cdir.join("ni"), b"hidden-bytes").unwrap();
        }
    }

    #[test]
    fn deletes_a_pack_the_device_lists_as_hidden_and_leaves_the_wheel_alone() {
        let dir = setup_device(&[A]);
        hide_packs(dir.path(), &[TARGET, C]);
        let pi_before = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();

        let out = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect("delete ok");

        assert_eq!(out, DeleteOutcome::Deleted);
        // Delisted from the hidden index only, its content removed.
        assert_eq!(
            fs::read(dir.path().join(LUNII_HIDDEN_INDEX_MARKER)).unwrap(),
            pack_uuid_bytes(C).unwrap().to_vec()
        );
        assert!(!dir
            .path()
            .join(LUNII_CONTENT_DIR)
            .join(short(TARGET))
            .exists());
        assert!(dir.path().join(LUNII_CONTENT_DIR).join(short(C)).is_dir());
        // The wheel index is byte-identical.
        assert_eq!(
            fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap(),
            pi_before
        );
    }

    #[test]
    fn the_last_hidden_pack_may_go_the_hidden_index_is_not_what_identifies_a_device() {
        let dir = setup_device(&[A]);
        hide_packs(dir.path(), &[TARGET]);

        let out = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect("delete ok");

        assert_eq!(out, DeleteOutcome::Deleted);
        assert!(fs::read(dir.path().join(LUNII_HIDDEN_INDEX_MARKER))
            .unwrap()
            .is_empty());
        // A second delete of the same pack is the usual no-op.
        assert_eq!(
            SystemDevicePackDeleter
                .delete_pack(dir.path(), TARGET)
                .unwrap(),
            DeleteOutcome::NotPresent
        );
    }

    #[test]
    fn keeps_the_only_listed_pack_and_writes_nothing() {
        let dir = setup_device(&[TARGET]);
        let pi_before = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();

        let out = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect("a kept pack is not a failure");

        assert_eq!(out, DeleteOutcome::LastPackKept);
        // The index still lists it and its content is untouched.
        assert_eq!(
            fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap(),
            pi_before
        );
        let content = dir.path().join(LUNII_CONTENT_DIR).join(short(TARGET));
        assert_eq!(fs::read(content.join("ni")).unwrap(), b"opaque-bytes");
    }

    #[test]
    fn deletes_down_to_one_pack_then_keeps_it() {
        let dir = setup_device(&[A, TARGET]);

        assert_eq!(
            SystemDevicePackDeleter.delete_pack(dir.path(), A).unwrap(),
            DeleteOutcome::Deleted
        );
        assert_eq!(
            SystemDevicePackDeleter
                .delete_pack(dir.path(), TARGET)
                .unwrap(),
            DeleteOutcome::LastPackKept
        );
        assert_eq!(
            fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap(),
            pack_uuid_bytes(TARGET).unwrap().to_vec()
        );
    }

    #[test]
    fn delists_the_target_and_removes_its_content_keeping_the_others() {
        let dir = setup_device(&[A, TARGET, C]);
        let out = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect("delete ok");
        assert_eq!(out, DeleteOutcome::Deleted);

        // `.pi` no longer lists TARGET but keeps A then C, in reading order.
        let pi = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        let mut expected = pack_uuid_bytes(A).unwrap().to_vec();
        expected.extend_from_slice(&pack_uuid_bytes(C).unwrap());
        assert_eq!(pi, expected);

        // TARGET's content folder is gone; the siblings remain untouched.
        let content = dir.path().join(LUNII_CONTENT_DIR);
        assert!(!content.join(short(TARGET)).exists());
        assert!(content.join(short(A)).join("ni").exists());
        assert!(content.join(short(C)).join("ni").exists());
    }

    #[test]
    fn an_unlisted_pack_is_a_no_op_leaving_the_index_and_content_intact() {
        let dir = setup_device(&[A, C]);
        let before = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        let out = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect("no-op ok");
        assert_eq!(out, DeleteOutcome::NotPresent);
        let after = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert_eq!(before, after, ".pi is untouched for an unlisted pack");
        assert!(dir.path().join(LUNII_CONTENT_DIR).join(short(A)).exists());
    }

    #[test]
    fn a_corrupt_pi_with_a_trailing_fragment_is_refused_never_rewritten() {
        let dir = tempdir().expect("tempdir");
        let mut pi = pack_uuid_bytes(TARGET).unwrap().to_vec();
        pi.extend_from_slice(&[0xAB, 0xCD]); // a trailing fragment → corrupt index
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), &pi).unwrap();

        let err = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect_err("a corrupt index is refused, never mutated");
        assert_eq!(err.cause, TransferFailureCause::WriteRejected);
        assert!(!err.reached_device_mutation);
        // The corrupt bytes are left exactly as they were.
        let after = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert_eq!(after, pi);
    }

    #[test]
    fn an_absent_content_folder_still_delists_the_pi() {
        // The UUID is listed but its payload folder is already gone: the delist
        // still succeeds (INDEX FIRST), nothing to remove.
        let dir = tempdir().expect("tempdir");
        let mut pi = pack_uuid_bytes(A).unwrap().to_vec();
        pi.extend_from_slice(&pack_uuid_bytes(TARGET).unwrap());
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), &pi).unwrap();
        fs::create_dir_all(dir.path().join(LUNII_CONTENT_DIR).join(short(A))).unwrap();

        let out = SystemDevicePackDeleter
            .delete_pack(dir.path(), TARGET)
            .expect("delist ok");
        assert_eq!(out, DeleteOutcome::Deleted);
        let pi = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert_eq!(pi, pack_uuid_bytes(A).unwrap().to_vec());
    }

    #[test]
    fn a_non_canonical_uuid_is_refused_before_any_device_touch() {
        let dir = setup_device(&[A]);
        let before = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        let err = SystemDevicePackDeleter
            .delete_pack(dir.path(), "not-a-uuid")
            .expect_err("refused");
        assert!(!err.reached_device_mutation);
        let after = fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap();
        assert_eq!(before, after);
    }

    /// Manual smoke against a SCRATCH COPY of a real device (never the device
    /// itself). Point `RUSTORY_TEST_DELETE_MOUNT` at a copy holding the real
    /// `.pi`, optionally `RUSTORY_TEST_DELETE_INDEX` (default 0) to pick which
    /// listed pack to delete. Proves the production deleter, run on the actual
    /// on-device `.pi` bytes, removes exactly that pack and preserves every
    /// other one. Ignored by default (needs the env + a real copy).
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_DELETE_MOUNT to a scratch device copy"]
    fn real_device_copy_delete_smoke() {
        use crate::domain::device::format_pack_uuid;

        let mount = std::path::PathBuf::from(
            std::env::var("RUSTORY_TEST_DELETE_MOUNT")
                .expect("set RUSTORY_TEST_DELETE_MOUNT to a scratch device copy"),
        );
        let index: usize = std::env::var("RUSTORY_TEST_DELETE_INDEX")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);

        let pi_before = fs::read(mount.join(LUNII_DEVICE_ID_MARKER)).expect("read .pi");
        let before = parse_pack_index(&pi_before);
        let total = before.uuids.len();
        assert!(index < total, "index {index} out of range ({total} packs)");
        let target = format_pack_uuid(&before.uuids[index]);
        let target_short = short_id_from_pack_uuid(&target).unwrap();
        eprintln!("[smoke] {total} packs; deleting #{index} = {target} ({target_short})");

        let out = SystemDevicePackDeleter
            .delete_pack(&mount, &target)
            .expect("delete ok");
        assert_eq!(out, DeleteOutcome::Deleted);

        // Exactly one pack removed; every OTHER uuid survives, in order.
        let pi_after = fs::read(mount.join(LUNII_DEVICE_ID_MARKER)).expect("read .pi after");
        let after = parse_pack_index(&pi_after);
        assert_eq!(after.uuids.len(), total - 1, "exactly one pack delisted");
        let expected: Vec<_> = before
            .uuids
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != index)
            .map(|(_, u)| *u)
            .collect();
        assert_eq!(
            after.uuids, expected,
            "the other packs are untouched, in order"
        );
        // The target's content folder is gone; the siblings remain.
        assert!(!mount.join(LUNII_CONTENT_DIR).join(&target_short).exists());
        for (i, u) in before.uuids.iter().enumerate() {
            if i == index {
                continue;
            }
            let sid = short_id_from_pack_uuid(&format_pack_uuid(u)).unwrap();
            assert!(
                mount.join(LUNII_CONTENT_DIR).join(&sid).exists(),
                "sibling {sid} content preserved"
            );
        }
        eprintln!(
            "[smoke] OK — {} packs remain, target content removed",
            after.uuids.len()
        );
    }
}
