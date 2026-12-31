//! Reorders stories on a supported volume — `.pi` on Lunii and the visible
//! `etc/library/list` on FLAM, so moving a story is a rewrite of that index
//! in the requested order. Index ONLY: no content is touched. Same
//! disciplines as the deleter: one shared write lock per mount, a strict
//! read-modify-write (the requested order must match EXACTLY the packs the
//! device lists — a stale list is refused, never guessed around), and an
//! atomic rewrite (temp + rename) so an interruption leaves the original
//! index intact.

use std::collections::HashSet;
use std::path::Path;

use crate::domain::device::{DeviceFamily, LUNII_DEVICE_ID_MARKER};
use crate::domain::transfer::{
    pack_uuid_bytes, reorder_pack_index, ReorderIndexError, TransferFailureCause,
};

use super::flam_index::read_indexes;
use super::writer::{mount_write_lock, read_pi, write_pi_atomically};

/// What a reorder did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReorderOutcome {
    /// The index now lists the packs in the requested order.
    Reordered,
    /// The requested order was already the device's — nothing written.
    Unchanged,
}

/// Why a reorder was refused. Nothing was written in either case.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReorderFailure {
    /// The requested order does not match the packs the device lists (a
    /// pack added or removed since the list was read): re-read and retry.
    Diverged,
    /// A malformed uuid, a corrupt index, or the write itself failed.
    Rejected(TransferFailureCause),
}

/// Rewrites the visible index of a writable Lunii volume in a new order.
pub trait DevicePackReorderer: Send + Sync + 'static {
    fn reorder_packs(
        &self,
        mount_path: &Path,
        ordered_pack_uuids: &[String],
    ) -> Result<ReorderOutcome, ReorderFailure>;

    /// Legacy reorderers know only the Lunii binary index; a family-aware
    /// implementation must explicitly opt in to another layout.
    fn reorder_packs_for_family(
        &self,
        mount_path: &Path,
        ordered_pack_uuids: &[String],
        family: DeviceFamily,
    ) -> Result<ReorderOutcome, ReorderFailure> {
        match family {
            DeviceFamily::Lunii => self.reorder_packs(mount_path, ordered_pack_uuids),
            DeviceFamily::Flam => Err(ReorderFailure::Rejected(
                TransferFailureCause::WriteRejected,
            )),
        }
    }
}

/// Production reorderer: lock → read `.pi` → strict permutation → atomic rewrite.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemDevicePackReorderer;

impl DevicePackReorderer for SystemDevicePackReorderer {
    fn reorder_packs_for_family(
        &self,
        mount_path: &Path,
        ordered_pack_uuids: &[String],
        family: DeviceFamily,
    ) -> Result<ReorderOutcome, ReorderFailure> {
        match family {
            DeviceFamily::Lunii => self.reorder_packs(mount_path, ordered_pack_uuids),
            DeviceFamily::Flam => reorder_flam_packs(mount_path, ordered_pack_uuids),
        }
    }

    fn reorder_packs(
        &self,
        mount_path: &Path,
        ordered_pack_uuids: &[String],
    ) -> Result<ReorderOutcome, ReorderFailure> {
        let mut ordered = Vec::with_capacity(ordered_pack_uuids.len());
        for uuid in ordered_pack_uuids {
            ordered.push(pack_uuid_bytes(uuid).ok_or(ReorderFailure::Rejected(
                TransferFailureCause::WriteRejected,
            ))?);
        }

        let lock = mount_write_lock(mount_path);
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

        let pi_path = mount_path.join(LUNII_DEVICE_ID_MARKER);
        let current = read_pi(&pi_path).map_err(ReorderFailure::Rejected)?;
        let updated = reorder_pack_index(&current, &ordered).map_err(|err| match err {
            ReorderIndexError::Diverged => ReorderFailure::Diverged,
            ReorderIndexError::Corrupt => {
                ReorderFailure::Rejected(TransferFailureCause::WriteRejected)
            }
        })?;
        if updated == current {
            return Ok(ReorderOutcome::Unchanged);
        }
        write_pi_atomically(mount_path, &pi_path, &updated).map_err(ReorderFailure::Rejected)?;
        Ok(ReorderOutcome::Reordered)
    }
}

fn reorder_flam_packs(
    mount_path: &Path,
    ordered_pack_uuids: &[String],
) -> Result<ReorderOutcome, ReorderFailure> {
    if ordered_pack_uuids
        .iter()
        .any(|uuid| pack_uuid_bytes(uuid).is_none())
    {
        return Err(ReorderFailure::Rejected(
            TransferFailureCause::WriteRejected,
        ));
    }
    let lock = mount_write_lock(mount_path);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let (mut current, _) = read_indexes(mount_path).map_err(ReorderFailure::Rejected)?;
    let requested: HashSet<_> = ordered_pack_uuids.iter().collect();
    let listed: HashSet<_> = current.entries.iter().collect();
    // Both cardinality and membership matter: a duplicate can otherwise replace
    // a missing story. Hidden entries are never candidates for a visible order.
    if requested.len() != ordered_pack_uuids.len()
        || ordered_pack_uuids.len() != current.entries.len()
        || requested != listed
    {
        return Err(ReorderFailure::Diverged);
    }
    if current.entries.as_slice() == ordered_pack_uuids {
        // Preserve the original bytes and cache too, including a tolerated BOM
        // or CRLF index: consulting an already-correct order writes nothing.
        return Ok(ReorderOutcome::Unchanged);
    }
    current.entries = ordered_pack_uuids.to_vec();
    current
        .persist(mount_path)
        .map_err(ReorderFailure::Rejected)?;
    Ok(ReorderOutcome::Reordered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    const A: &str = "11111111-1111-1111-1111-1111aaaaaaaa";
    const B: &str = "22222222-2222-2222-2222-2222bbbbbbbb";
    const C: &str = "33333333-3333-3333-3333-3333cccccccc";

    fn setup_device(uuids: &[&str]) -> tempfile::TempDir {
        let dir = tempdir().expect("tempdir");
        let mut pi = Vec::new();
        for u in uuids {
            pi.extend_from_slice(&pack_uuid_bytes(u).unwrap());
        }
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), &pi).unwrap();
        dir
    }

    fn pi_of(dir: &tempfile::TempDir) -> Vec<u8> {
        fs::read(dir.path().join(LUNII_DEVICE_ID_MARKER)).unwrap()
    }

    #[test]
    fn rewrites_the_index_in_the_requested_order_and_nothing_else() {
        let dir = setup_device(&[A, B, C]);
        let out = SystemDevicePackReorderer
            .reorder_packs(dir.path(), &[C.into(), A.into(), B.into()])
            .expect("reorder");
        assert_eq!(out, ReorderOutcome::Reordered);
        let expected: Vec<u8> = [C, A, B]
            .iter()
            .flat_map(|u| pack_uuid_bytes(u).unwrap())
            .collect();
        assert_eq!(pi_of(&dir), expected);
        // The same order again writes nothing.
        let out = SystemDevicePackReorderer
            .reorder_packs(dir.path(), &[C.into(), A.into(), B.into()])
            .expect("no-op");
        assert_eq!(out, ReorderOutcome::Unchanged);
        assert_eq!(pi_of(&dir), expected);
    }

    #[test]
    fn a_stale_order_is_refused_and_the_index_untouched() {
        let dir = setup_device(&[A, B, C]);
        let before = pi_of(&dir);
        // A pack the device no longer lists / a pack missing from the order.
        assert_eq!(
            SystemDevicePackReorderer.reorder_packs(dir.path(), &[A.into(), B.into()]),
            Err(ReorderFailure::Diverged)
        );
        assert_eq!(
            SystemDevicePackReorderer
                .reorder_packs(dir.path(), &[A.into(), B.into(), C.into(), A.into()]),
            Err(ReorderFailure::Diverged)
        );
        assert_eq!(pi_of(&dir), before);
    }

    #[test]
    fn a_malformed_uuid_or_a_corrupt_index_is_rejected_before_any_write() {
        let dir = setup_device(&[A, B]);
        let before = pi_of(&dir);
        assert_eq!(
            SystemDevicePackReorderer.reorder_packs(dir.path(), &["not-a-uuid".into(), B.into()]),
            Err(ReorderFailure::Rejected(
                TransferFailureCause::WriteRejected
            ))
        );
        assert_eq!(pi_of(&dir), before);
        // A trailing fragment makes the index corrupt: refused, never rewritten.
        let mut corrupt = before.clone();
        corrupt.extend_from_slice(&[0xAB]);
        fs::write(dir.path().join(LUNII_DEVICE_ID_MARKER), &corrupt).unwrap();
        assert_eq!(
            SystemDevicePackReorderer.reorder_packs(dir.path(), &[B.into(), A.into()]),
            Err(ReorderFailure::Rejected(
                TransferFailureCause::WriteRejected
            ))
        );
        assert_eq!(pi_of(&dir), corrupt);
    }

    fn setup_flam(visible: &[&str], hidden: &[&str]) -> tempfile::TempDir {
        let directory = tempdir().unwrap();
        let mount = directory.path();
        fs::create_dir_all(mount.join("etc/library")).unwrap();
        fs::create_dir_all(mount.join("usr/0")).unwrap();
        fs::create_dir(mount.join("str")).unwrap();
        fs::write(mount.join(".mdf"), b"device-identity").unwrap();
        fs::write(mount.join("usr/0/library.cache"), b"old-derived-cache").unwrap();
        fs::write(mount.join("usr/0/bookmarks"), b"user-progress").unwrap();
        for (uuids, index, parent) in [
            (visible, "etc/library/list", "str"),
            (hidden, "etc/library/list.hidden", "str.hidden"),
        ] {
            let contents: String = uuids.iter().map(|uuid| format!("{uuid}\n")).collect();
            fs::write(mount.join(index), contents).unwrap();
            for uuid in uuids {
                fs::create_dir_all(mount.join(parent).join(uuid)).unwrap();
                fs::write(
                    mount.join(parent).join(uuid).join("payload"),
                    uuid.as_bytes(),
                )
                .unwrap();
            }
        }
        directory
    }

    fn reorder_flam(mount: &Path, order: &[&str]) -> Result<ReorderOutcome, ReorderFailure> {
        let order: Vec<_> = order.iter().map(|uuid| (*uuid).to_string()).collect();
        SystemDevicePackReorderer.reorder_packs_for_family(mount, &order, DeviceFamily::Flam)
    }

    #[test]
    fn a_flam_reorder_changes_only_the_visible_order_and_invalidates_its_derived_cache() {
        let directory = setup_flam(&[A, B], &[C]);
        let mount = directory.path();
        let hidden_before = fs::read(mount.join("etc/library/list.hidden")).unwrap();
        assert_eq!(reorder_flam(mount, &[B, A]), Ok(ReorderOutcome::Reordered));
        assert_eq!(
            fs::read(mount.join("etc/library/list")).unwrap(),
            format!("{B}\n{A}\n").as_bytes()
        );
        assert_eq!(
            fs::read(mount.join("etc/library/list.hidden")).unwrap(),
            hidden_before
        );
        assert_eq!(fs::read(mount.join(".mdf")).unwrap(), b"device-identity");
        assert_eq!(
            fs::read(mount.join("usr/0/bookmarks")).unwrap(),
            b"user-progress"
        );
        assert!(!mount.join("usr/0/library.cache").exists());
        assert!(!mount.join(".pi").exists());
        for (parent, uuid) in [("str", A), ("str", B), ("str.hidden", C)] {
            assert_eq!(
                fs::read(mount.join(parent).join(uuid).join("payload")).unwrap(),
                uuid.as_bytes()
            );
        }
    }

    #[test]
    fn unchanged_flam_order_preserves_index_bytes_and_cache_and_accepts_an_empty_library() {
        let directory = setup_flam(&[A, B], &[]);
        let mount = directory.path();
        let original = format!("\u{feff}{A}\r\n{B}\r\n");
        fs::write(mount.join("etc/library/list"), original.as_bytes()).unwrap();
        assert_eq!(reorder_flam(mount, &[A, B]), Ok(ReorderOutcome::Unchanged));
        assert_eq!(
            fs::read(mount.join("etc/library/list")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            fs::read(mount.join("usr/0/library.cache")).unwrap(),
            b"old-derived-cache"
        );
        let empty = setup_flam(&[], &[]);
        assert_eq!(
            reorder_flam(empty.path(), &[]),
            Ok(ReorderOutcome::Unchanged)
        );
        assert!(empty.path().join("usr/0/library.cache").is_file());
    }

    #[test]
    fn a_flam_reorder_refuses_stale_duplicate_and_hidden_orders_without_writing() {
        let directory = setup_flam(&[A, B], &[C]);
        let mount = directory.path();
        let original = fs::read(mount.join("etc/library/list")).unwrap();
        for order in [vec![A], vec![A, A], vec![A, B, C], vec![A, C], vec![]] {
            assert_eq!(reorder_flam(mount, &order), Err(ReorderFailure::Diverged));
            assert_eq!(fs::read(mount.join("etc/library/list")).unwrap(), original);
            assert!(mount.join("usr/0/library.cache").is_file());
        }
        assert_eq!(
            reorder_flam(mount, &["../outside", B]),
            Err(ReorderFailure::Rejected(
                TransferFailureCause::WriteRejected
            ))
        );
        assert_eq!(fs::read(mount.join("etc/library/list")).unwrap(), original);
    }

    #[test]
    fn a_flam_reorder_never_discards_corrupt_or_duplicate_index_entries() {
        for original in [format!("{A}\ninvalid\n{B}\n"), format!("{A}\n{B}\n{A}\n")] {
            let directory = setup_flam(&[A, B], &[]);
            let mount = directory.path();
            fs::write(mount.join("etc/library/list"), original.as_bytes()).unwrap();
            assert_eq!(
                reorder_flam(mount, &[B, A]),
                Err(ReorderFailure::Rejected(
                    TransferFailureCause::WriteRejected
                ))
            );
            assert_eq!(
                fs::read(mount.join("etc/library/list")).unwrap(),
                original.as_bytes()
            );
            assert!(mount.join("usr/0/library.cache").is_file());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_flam_reorder_refuses_a_symlinked_index_without_modifying_its_target() {
        use std::os::unix::fs::symlink;
        let directory = setup_flam(&[A, B], &[]);
        let outside = tempdir().unwrap();
        let target = outside.path().join("index");
        let original = format!("{A}\n{B}\n");
        fs::write(&target, original.as_bytes()).unwrap();
        let index = directory.path().join("etc/library/list");
        fs::remove_file(&index).unwrap();
        symlink(&target, &index).unwrap();
        assert_eq!(
            reorder_flam(directory.path(), &[B, A]),
            Err(ReorderFailure::Rejected(
                TransferFailureCause::WriteRejected
            ))
        );
        assert_eq!(fs::read(&target).unwrap(), original.as_bytes());
        assert!(fs::symlink_metadata(index)
            .unwrap()
            .file_type()
            .is_symlink());
    }
}
