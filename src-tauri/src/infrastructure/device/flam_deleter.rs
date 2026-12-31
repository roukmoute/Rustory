//! FLAM deletion: a text index is committed before its opaque story folder is
//! reclaimed. Empty indexes are valid; no Lunii marker or short id is involved.

use std::fs::{self, Metadata};
use std::io::ErrorKind;
use std::path::Path;

use crate::domain::device::{FLAM_HIDDEN_STORY_DIR, FLAM_STORY_DIR};
use crate::domain::transfer::{pack_uuid_bytes, TransferFailureCause};
use crate::infrastructure::device::flam_index::read_indexes;
use crate::infrastructure::device::writer::{fsync_dir, mount_write_lock};

use super::{clean, DeleteFailure, DeleteOutcome};

pub(super) fn delete_pack(
    mount_path: &Path,
    pack_uuid: &str,
) -> Result<DeleteOutcome, DeleteFailure> {
    pack_uuid_bytes(pack_uuid).ok_or_else(|| clean(TransferFailureCause::WriteRejected))?;
    let lock = mount_write_lock(mount_path);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

    real_directory(mount_path, false).map_err(clean)?;
    let (mut visible, mut hidden) = read_indexes(mount_path).map_err(clean)?;
    let index = if visible.contains(pack_uuid) {
        &mut visible
    } else if hidden.contains(pack_uuid) {
        &mut hidden
    } else {
        // An unlisted folder is not ours to reclaim, even if its UUID matches.
        return Ok(DeleteOutcome::NotPresent);
    };

    // The hidden store is optional, but never follow a link/junction in its
    // place. Do this before changing either index, including a visible delete.
    real_directory(&mount_path.join(FLAM_HIDDEN_STORY_DIR), true).map_err(clean)?;
    let parent = mount_path.join(if index.hidden {
        FLAM_HIDDEN_STORY_DIR
    } else {
        FLAM_STORY_DIR
    });
    let parent_metadata = real_directory(&parent, index.hidden).map_err(clean)?;
    let target = parent.join(pack_uuid);
    let target_metadata = real_directory(&target, true).map_err(clean)?;

    // INDEX FIRST. In particular, a hidden delete never removes a same-named
    // folder under str/, and a visible delete never removes str.hidden/ data.
    index.remove(pack_uuid);
    index.persist(mount_path).map_err(clean)?;

    // CONTENT SECOND. Surface a partial delete if the folder is left behind.
    // Recheck the parents and target no-follow, and preserve a replaced folder
    // rather than remove content that was not validated before the index write.
    if let (Some(parent_before), Some(target_before)) = (parent_metadata, target_metadata) {
        if real_directory(mount_path, false).is_err()
            || !same_directory(&parent, &parent_before)
            || !same_directory(&target, &target_before)
            || fs::remove_dir_all(&target).is_err()
            || fsync_dir(&parent).is_err()
        {
            return Err(DeleteFailure {
                cause: TransferFailureCause::WriteRejected,
                reached_device_mutation: true,
            });
        }
    }
    Ok(DeleteOutcome::Deleted)
}

fn is_real_directory(metadata: &Metadata) -> bool {
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions are reparse points too: is_symlink alone is insufficient.
        if metadata.file_attributes() & 0x0400 != 0 {
            return false;
        }
    }
    true
}

fn real_directory(path: &Path, optional: bool) -> Result<Option<Metadata>, TransferFailureCause> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if is_real_directory(&metadata) => Ok(Some(metadata)),
        Err(error) if optional && error.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(TransferFailureCause::WriteRejected),
    }
}

fn same_directory(path: &Path, before: &Metadata) -> bool {
    let Ok(Some(after)) = real_directory(path, false) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        before.dev() == after.dev() && before.ino() == after.ino()
    }
    #[cfg(not(unix))]
    {
        // FAT/exFAT does not expose a stable inode through portable std APIs.
        // Compare creation times when available, after rejecting reparse points.
        match (before.created(), after.created()) {
            (Ok(before), Ok(after)) => before == after,
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::device::{
        DeviceFamily, FLAM_HIDDEN_LIBRARY_INDEX_REL, FLAM_LIBRARY_INDEX_REL,
    };
    use crate::infrastructure::device::{DevicePackDeleter, SystemDevicePackDeleter};
    use tempfile::{tempdir, TempDir};

    const A: &str = "11111111-1111-1111-1111-1111aaaaaaaa";
    const TARGET: &str = "22222222-2222-2222-2222-2222bbbbbbbb";
    const C: &str = "33333333-3333-3333-3333-3333cccccccc";

    fn write_story(mount: &Path, hidden: bool, uuid: &str) {
        let target = mount
            .join(if hidden {
                FLAM_HIDDEN_STORY_DIR
            } else {
                FLAM_STORY_DIR
            })
            .join(uuid);
        fs::create_dir_all(target.join("nested")).unwrap();
        fs::write(target.join("nested/payload"), uuid.as_bytes()).unwrap();
    }

    fn fixture(visible: &[&str], hidden: &[&str]) -> TempDir {
        let directory = tempdir().unwrap();
        let mount = directory.path();
        fs::create_dir_all(mount.join("etc/library")).unwrap();
        fs::create_dir(mount.join(FLAM_STORY_DIR)).unwrap();
        fs::write(mount.join(".mdf"), b"opaque-device-identity").unwrap();
        for (is_hidden, ids, path) in [
            (false, visible, FLAM_LIBRARY_INDEX_REL),
            (true, hidden, FLAM_HIDDEN_LIBRARY_INDEX_REL),
        ] {
            let bytes: String = ids.iter().map(|uuid| format!("{uuid}\n")).collect();
            fs::write(mount.join(path), bytes).unwrap();
            for uuid in ids {
                write_story(mount, is_hidden, uuid);
            }
        }
        directory
    }

    fn delete(mount: &Path, uuid: &str) -> Result<DeleteOutcome, DeleteFailure> {
        SystemDevicePackDeleter.delete_pack_for_family(mount, uuid, DeviceFamily::Flam)
    }

    fn assert_story(mount: &Path, hidden: bool, uuid: &str) {
        let parent = if hidden {
            FLAM_HIDDEN_STORY_DIR
        } else {
            FLAM_STORY_DIR
        };
        assert_eq!(
            fs::read(mount.join(parent).join(uuid).join("nested/payload")).unwrap(),
            uuid.as_bytes()
        );
    }

    #[test]
    fn deletes_only_the_requested_visible_flam_story_preserving_order_and_other_indexes() {
        let directory = fixture(&[A, TARGET, C], &[]);
        let mount = directory.path();
        fs::write(mount.join(".pi"), b"unrelated-marker").unwrap();
        assert_eq!(delete(mount, TARGET), Ok(DeleteOutcome::Deleted));
        assert_eq!(
            fs::read(mount.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{A}\n{C}\n").as_bytes()
        );
        assert!(fs::read(mount.join(FLAM_HIDDEN_LIBRARY_INDEX_REL))
            .unwrap()
            .is_empty());
        assert_eq!(fs::read(mount.join(".pi")).unwrap(), b"unrelated-marker");
        assert_eq!(
            fs::read(mount.join(".mdf")).unwrap(),
            b"opaque-device-identity"
        );
        assert!(!mount.join(FLAM_STORY_DIR).join(TARGET).exists());
        assert_story(mount, false, A);
        assert_story(mount, false, C);
    }

    #[test]
    fn deletes_the_last_flam_story_and_a_reissued_delete_never_reclaims_an_unlisted_folder() {
        let directory = fixture(&[TARGET], &[]);
        let mount = directory.path();
        assert_eq!(delete(mount, TARGET), Ok(DeleteOutcome::Deleted));
        assert!(fs::read(mount.join(FLAM_LIBRARY_INDEX_REL))
            .unwrap()
            .is_empty());
        assert!(mount.join(FLAM_STORY_DIR).is_dir());
        write_story(mount, false, TARGET);
        assert_eq!(delete(mount, TARGET), Ok(DeleteOutcome::NotPresent));
        assert_story(mount, false, TARGET);
    }

    #[test]
    fn deletes_the_hidden_story_only_even_with_an_unlisted_visible_folder_of_the_same_name() {
        let directory = fixture(&[A], &[TARGET, C]);
        let mount = directory.path();
        write_story(mount, false, TARGET);
        let before = fs::read(mount.join(FLAM_LIBRARY_INDEX_REL)).unwrap();
        assert_eq!(delete(mount, TARGET), Ok(DeleteOutcome::Deleted));
        assert_eq!(
            fs::read(mount.join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            before
        );
        assert_eq!(
            fs::read(mount.join(FLAM_HIDDEN_LIBRARY_INDEX_REL)).unwrap(),
            format!("{C}\n").as_bytes()
        );
        assert!(!mount.join(FLAM_HIDDEN_STORY_DIR).join(TARGET).exists());
        assert_story(mount, false, TARGET);
        assert_story(mount, false, A);
        assert_story(mount, true, C);
    }

    #[test]
    fn a_missing_payload_or_optional_hidden_store_does_not_prevent_delisting() {
        for hidden in [false, true] {
            let directory = if hidden {
                fixture(&[], &[TARGET])
            } else {
                fixture(&[TARGET], &[])
            };
            let parent = directory.path().join(if hidden {
                FLAM_HIDDEN_STORY_DIR
            } else {
                FLAM_STORY_DIR
            });
            if hidden {
                fs::remove_dir_all(&parent).unwrap();
            } else {
                fs::remove_dir_all(parent.join(TARGET)).unwrap();
            }
            assert_eq!(delete(directory.path(), TARGET), Ok(DeleteOutcome::Deleted));
            assert_eq!(
                delete(directory.path(), TARGET),
                Ok(DeleteOutcome::NotPresent)
            );
        }
    }

    #[test]
    fn refuses_invalid_uuids_and_malformed_or_ambiguous_indexes_without_mutation() {
        for uuid in ["../elsewhere", "22222222-2222-2222-2222-2222BBBBBBBB", ""] {
            let directory = fixture(&[TARGET], &[]);
            assert_eq!(
                delete(directory.path(), uuid),
                Err(clean(TransferFailureCause::WriteRejected))
            );
            assert_story(directory.path(), false, TARGET);
        }
        for visible in [
            format!("{TARGET}\nmalformed\n"),
            format!("{TARGET}\n{TARGET}\n"),
        ] {
            let directory = fixture(&[TARGET], &[]);
            fs::write(
                directory.path().join(FLAM_LIBRARY_INDEX_REL),
                visible.as_bytes(),
            )
            .unwrap();
            assert!(delete(directory.path(), TARGET).is_err());
            assert_eq!(
                fs::read(directory.path().join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
                visible.as_bytes()
            );
            assert_story(directory.path(), false, TARGET);
        }
        let directory = fixture(&[TARGET], &[TARGET]);
        assert!(delete(directory.path(), TARGET).is_err());
        assert_story(directory.path(), false, TARGET);
        assert_story(directory.path(), true, TARGET);
    }

    #[test]
    fn refuses_a_regular_file_instead_of_a_story_directory_before_delisting() {
        let directory = fixture(&[TARGET], &[]);
        let target = directory.path().join(FLAM_STORY_DIR).join(TARGET);
        fs::remove_dir_all(&target).unwrap();
        fs::write(&target, b"not-a-story-folder").unwrap();
        assert!(delete(directory.path(), TARGET).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"not-a-story-folder");
        assert_eq!(
            fs::read(directory.path().join(FLAM_LIBRARY_INDEX_REL)).unwrap(),
            format!("{TARGET}\n").as_bytes()
        );
    }

    #[test]
    fn simultaneous_flam_deletions_keep_the_fresh_index_and_allow_it_to_become_empty() {
        let directory = fixture(&[A, TARGET], &[]);
        let outcomes = std::thread::scope(|scope| {
            let first = scope.spawn(|| delete(directory.path(), A));
            let second = scope.spawn(|| delete(directory.path(), TARGET));
            (first.join().unwrap(), second.join().unwrap())
        });
        assert_eq!(
            outcomes,
            (Ok(DeleteOutcome::Deleted), Ok(DeleteOutcome::Deleted))
        );
        assert!(fs::read(directory.path().join(FLAM_LIBRARY_INDEX_REL))
            .unwrap()
            .is_empty());
        assert_eq!(
            fs::read_dir(directory.path().join(FLAM_STORY_DIR))
                .unwrap()
                .count(),
            0
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_parents_indexes_and_story_folders_without_touching_the_target() {
        use std::os::unix::fs::symlink;
        for relative in [
            "str".to_string(),
            "str.hidden".to_string(),
            "etc".to_string(),
            "etc/library".to_string(),
            FLAM_LIBRARY_INDEX_REL.to_string(),
            format!("str/{TARGET}"),
        ] {
            let directory = fixture(&[TARGET], &[]);
            let outside = tempdir().unwrap();
            let path = directory.path().join(&relative);
            if path.is_dir() {
                fs::remove_dir_all(&path).unwrap();
            } else if path.exists() {
                fs::remove_file(&path).unwrap();
            }
            let sentinel = outside.path().join("keep");
            fs::write(&sentinel, b"untouched").unwrap();
            if relative == FLAM_LIBRARY_INDEX_REL {
                let outside_index = outside.path().join("index");
                fs::write(&outside_index, format!("{TARGET}\n")).unwrap();
                symlink(&outside_index, &path).unwrap();
            } else {
                symlink(outside.path(), &path).unwrap();
            }
            assert!(delete(directory.path(), TARGET).is_err(), "{relative}");
            assert_eq!(fs::read(&sentinel).unwrap(), b"untouched");
            assert!(fs::symlink_metadata(&path)
                .unwrap()
                .file_type()
                .is_symlink());
        }
    }

    #[cfg(unix)]
    #[test]
    fn removing_a_story_does_not_follow_links_inside_its_payload() {
        use std::os::unix::fs::symlink;
        let directory = fixture(&[TARGET], &[]);
        let outside = tempdir().unwrap();
        let sentinel = outside.path().join("keep");
        fs::write(&sentinel, b"untouched").unwrap();
        symlink(
            outside.path(),
            directory
                .path()
                .join(FLAM_STORY_DIR)
                .join(TARGET)
                .join("external"),
        )
        .unwrap();
        assert_eq!(delete(directory.path(), TARGET), Ok(DeleteOutcome::Deleted));
        assert_eq!(fs::read(sentinel).unwrap(), b"untouched");
    }
}
