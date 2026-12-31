//! Mutation side of the FLAM library. Callers hold the mount write lock
//! from the initial read through publication. Inventory reads may tolerate
//! broken entries, but writes must never silently discard one.
use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{atomic::AtomicBool, Arc};

use super::{system::read_bounded_no_follow_with_max, writer::write_pi_atomically};
use crate::domain::device::{
    is_canonical_pack_uuid, FLAM_CONFIG_DIR, FLAM_HIDDEN_LIBRARY_INDEX_REL, FLAM_LIBRARY_INDEX_REL,
    FLAM_PRIMARY_MARKER, FLAM_STORY_DIR, MAX_METADATA_FILE_BYTES, MAX_PACK_INDEX_BYTES,
};
use crate::domain::transfer::TransferFailureCause::{self, WriteRejected};

#[derive(Debug)]
pub(crate) struct FlamIndex {
    pub hidden: bool,
    pub entries: Vec<String>,
    original: Option<Vec<u8>>,
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

pub(crate) fn real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !is_link(&m))
}

fn index_path(hidden: bool) -> &'static str {
    if hidden {
        FLAM_HIDDEN_LIBRARY_INDEX_REL
    } else {
        FLAM_LIBRARY_INDEX_REL
    }
}

fn read_index(
    root: &Path,
    hidden: bool,
    seen: &mut HashSet<String>,
) -> Result<FlamIndex, TransferFailureCause> {
    let path = root.join(index_path(hidden));
    let original = match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Ok(m) if m.is_file() && !is_link(&m) => Some(
            read_bounded_no_follow_with_max(
                &path,
                &Arc::new(AtomicBool::new(false)),
                MAX_PACK_INDEX_BYTES,
            )
            .map_err(|_| WriteRejected)?
            .ok_or(WriteRejected)?,
        ),
        _ => return Err(WriteRejected),
    };
    let text =
        std::str::from_utf8(original.as_deref().unwrap_or_default()).map_err(|_| WriteRejected)?;
    let mut entries = Vec::new();
    for uuid in text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|s| !s.is_empty())
    {
        if !is_canonical_pack_uuid(uuid) || !seen.insert(uuid.to_owned()) {
            return Err(WriteRejected);
        }
        entries.push(uuid.to_owned());
    }
    Ok(FlamIndex {
        hidden,
        entries,
        original,
    })
}

pub(crate) fn read_indexes(root: &Path) -> Result<(FlamIndex, FlamIndex), TransferFailureCause> {
    if !real_dir(root)
        || !real_dir(&root.join(FLAM_STORY_DIR))
        || !real_dir(&root.join(FLAM_CONFIG_DIR))
        || !fs::symlink_metadata(root.join(FLAM_PRIMARY_MARKER)).is_ok_and(|m| {
            m.is_file() && !is_link(&m) && (1..=MAX_METADATA_FILE_BYTES).contains(&m.len())
        })
    {
        return Err(WriteRejected);
    }
    let library = root.join("etc/library");
    match fs::symlink_metadata(&library) {
        Ok(m) if m.is_dir() && !is_link(&m) => (),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        _ => return Err(WriteRejected),
    }
    let mut seen = HashSet::new();
    let visible = read_index(root, false, &mut seen)?;
    let hidden = read_index(root, true, &mut seen)?;
    if visible.original.is_none() && !hidden.entries.is_empty() {
        return Err(WriteRejected);
    }
    Ok((visible, hidden))
}

impl FlamIndex {
    pub fn contains(&self, uuid: &str) -> bool {
        self.entries.iter().any(|entry| entry == uuid)
    }

    pub fn remove(&mut self, uuid: &str) {
        self.entries.retain(|entry| entry != uuid);
    }

    pub fn append(&mut self, uuid: &str) -> Result<(), TransferFailureCause> {
        if !is_canonical_pack_uuid(uuid)
            || (self.entries.len() + 1) * 37 > MAX_PACK_INDEX_BYTES as usize
        {
            return Err(WriteRejected);
        }
        if !self.contains(uuid) {
            self.entries.push(uuid.to_owned());
        }
        Ok(())
    }

    pub fn persist(&self, root: &Path) -> Result<(), TransferFailureCause> {
        let (visible, hidden) = read_indexes(root)?;
        let (current, other) = if self.hidden {
            (hidden, visible)
        } else {
            (visible, hidden)
        };
        if current.original != self.original {
            return Err(WriteRejected);
        }
        let mut seen = HashSet::new();
        let mut text = String::new();
        for uuid in &self.entries {
            if !is_canonical_pack_uuid(uuid) || !seen.insert(uuid) || other.contains(uuid) {
                return Err(WriteRejected);
            }
            text.push_str(uuid);
            text.push('\n');
        }
        if text.len() as u64 > MAX_PACK_INDEX_BYTES {
            return Err(WriteRejected);
        }
        let library = root.join("etc/library");
        if !real_dir(&library) {
            fs::create_dir(&library).map_err(|_| WriteRejected)?;
        }
        let path = root.join(index_path(self.hidden));
        write_pi_atomically(&library, &path, text.as_bytes())?;
        // Only the derived library cache. Keep bookmarks and progress intact.
        if real_dir(&root.join("usr")) && real_dir(&root.join("usr/0")) {
            let cache = root.join("usr/0/library.cache");
            if fs::symlink_metadata(&cache).is_ok_and(|m| m.is_file() && !is_link(&m)) {
                let _ = fs::remove_file(cache);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::device::fixtures::temp_flam_mount;
    const A: &str = "11111111-1111-1111-1111-111111111111";
    const B: &str = "22222222-2222-2222-2222-222222222222";

    #[test]
    fn publishes_full_uuids_and_invalidates_only_the_library_cache() {
        let (_guard, root) = temp_flam_mount();
        fs::create_dir_all(root.join("usr/0")).unwrap();
        fs::write(root.join("usr/0/library.cache"), b"cache").unwrap();
        fs::write(root.join("usr/0/progress"), b"preserve").unwrap();
        let (mut index, _) = read_indexes(&root).unwrap();
        index.append(A).unwrap();
        index.append(B).unwrap();
        index.persist(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{A}\n{B}\n")
        );
        assert!(!root.join("usr/0/library.cache").exists());
        assert_eq!(fs::read(root.join("usr/0/progress")).unwrap(), b"preserve");
        assert!(!root.join(".pi").exists());
        assert!(!root.join(FLAM_HIDDEN_LIBRARY_INDEX_REL).exists());
    }

    #[test]
    fn rejects_damaged_ambiguous_and_stale_indexes_without_replacing_them() {
        let (_guard, root) = temp_flam_mount();
        fs::create_dir(root.join("etc/library")).unwrap();
        let list = root.join(FLAM_LIBRARY_INDEX_REL);
        let hidden = root.join(FLAM_HIDDEN_LIBRARY_INDEX_REL);
        for input in [format!("{A}\n{A}\n"), format!("{A}\ninvalid\n")] {
            fs::write(&list, &input).unwrap();
            assert!(read_indexes(&root).is_err());
            assert_eq!(fs::read_to_string(&list).unwrap(), input);
        }
        fs::write(&list, format!("\u{feff}{A}\r\n")).unwrap();
        let (mut stale, _) = read_indexes(&root).unwrap();
        fs::write(&hidden, A).unwrap();
        assert!(read_indexes(&root).is_err());
        fs::write(&hidden, b"").unwrap();
        fs::write(&list, B).unwrap();
        stale.remove(A);
        assert!(stale.persist(&root).is_err());
        assert_eq!(fs::read_to_string(&list).unwrap(), B);
    }
}
