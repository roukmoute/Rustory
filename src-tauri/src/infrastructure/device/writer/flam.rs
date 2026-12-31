//! Restore opaque files to the FLAM they were copied from. There is no
//! conversion, replacement or hidden-to-visible move on this path.
use std::fs;
use std::io::ErrorKind;
use std::sync::{atomic::AtomicBool, Arc};
use std::time::{Duration, Instant};

use super::{
    clean, fsync_dir, mount_write_lock, mutated, promote, prove_target_state, stage_pack,
    validate_rel_path, ExistingPackState, FlamRestore, WriteFailure, WriteOutcome, WriteProgress,
};
use crate::domain::device::{
    is_canonical_pack_uuid, DeviceFamily, FLAM_HIDDEN_STORY_DIR, FLAM_PRIMARY_MARKER,
    FLAM_STORY_DIR, MAX_METADATA_FILE_BYTES,
};
use crate::domain::transfer::TransferFailureCause::{
    self, DeviceChanged, DevicePackUnprovable, Interrupted, WriteRejected,
};
use crate::infrastructure::device::{
    compute_device_identifier,
    flam_index::{read_indexes, real_dir, FlamIndex},
    system::read_bounded_no_follow_with_max,
};

impl FlamRestore<'_> {
    /// Repeat the same identity check as the scanner under the write lock,
    /// including after a long USB copy. A matching mount path is not enough.
    fn visible_index(&self) -> Result<FlamIndex, TransferFailureCause> {
        let (visible, hidden) = read_indexes(self.mount)?;
        let marker = read_bounded_no_follow_with_max(
            &self.mount.join(FLAM_PRIMARY_MARKER),
            &Arc::new(AtomicBool::new(false)),
            MAX_METADATA_FILE_BYTES,
        )
        .map_err(|_| DeviceChanged)?
        .ok_or(DeviceChanged)?;
        if marker.is_empty()
            || compute_device_identifier(&marker, self.volume_serial) != self.device_identifier
        {
            return Err(DeviceChanged);
        }

        // Never publish a second copy of a hidden story, even when its
        // directory survived an earlier, incomplete index update.
        if hidden.contains(self.uuid) {
            return Err(DevicePackUnprovable);
        }
        let root = self.mount.join(FLAM_HIDDEN_STORY_DIR);
        if !absent(&root) && (!real_dir(&root) || !absent(&root.join(self.uuid))) {
            return Err(DevicePackUnprovable);
        }
        Ok(visible)
    }
}

fn absent(path: &std::path::Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(e) if e.kind() == ErrorKind::NotFound)
}

pub(super) fn restore(
    request: FlamRestore<'_>,
    budget: Duration,
    progress: &dyn Fn(WriteProgress),
) -> Result<WriteOutcome, WriteFailure> {
    let started = Instant::now();
    let FlamRestore {
        mount,
        source,
        uuid,
        plan,
        ..
    } = request;
    if !is_canonical_pack_uuid(uuid) || plan.files.is_empty() || !real_dir(source) {
        return Err(clean(WriteRejected));
    }
    for file in &plan.files {
        validate_rel_path(&file.rel_path).map_err(clean)?;
    }
    let lock = mount_write_lock(mount);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut visible = request.visible_index().map_err(clean)?;
    let stories = mount.join(FLAM_STORY_DIR);
    let target = stories.join(uuid);
    let state = prove_target_state(&target, plan, started, budget).map_err(clean)?;
    if started.elapsed() >= budget {
        return Err(clean(Interrupted));
    }
    match state {
        Some(ExistingPackState::Identical) => {
            // Recover an interrupted promotion only after proving the whole
            // tree byte-for-byte identical. Re-listing is then idempotent.
            let mut current = request.visible_index().map_err(clean)?;
            if !current.contains(uuid) {
                current.append(uuid).map_err(clean)?;
                current.persist(mount).map_err(mutated)?;
            }
            return Ok(WriteOutcome::ReusedIdentical);
        }
        None if !visible.contains(uuid) => {}
        // Do not repair ambiguous dangling entries or replace divergent bytes.
        _ => return Err(clean(DevicePackUnprovable)),
    }

    // Check capacity before the copy. Re-read and merge any changes made
    // by the device during the copy before actually publishing the UUID.
    visible.append(uuid).map_err(clean)?;
    let staging = stage_pack(
        DeviceFamily::Flam,
        mount,
        source,
        plan,
        started,
        budget,
        progress,
    )?;
    let mut next = request.visible_index().map_err(clean)?;
    if next.contains(uuid) {
        return Err(clean(DevicePackUnprovable));
    }
    next.append(uuid).map_err(clean)?;
    if started.elapsed() >= budget {
        return Err(clean(Interrupted));
    }
    // promote() refuses ANY entry that appeared while copying. Only after
    // the rename is durable can this UUID enter the visible text index.
    promote(staging.path(), &target).map_err(clean)?;
    fsync_dir(&stories).map_err(|_| mutated(WriteRejected))?;
    fsync_dir(mount).map_err(|_| mutated(WriteRejected))?;
    next.persist(mount).map_err(mutated)?;
    Ok(WriteOutcome::CreatedNew)
}
