//! Device-story delete application service.
//!
//! Owns "Supprimer de l'appareil", for one story or for several in one
//! gesture:
//!
//! 1. authoritative re-scan at engagement time (identity + capability gate —
//!    the inspection snapshot is never trusted),
//! 2. delist the pack from `.pi` then remove its content folder, via the
//!    [`DevicePackDeleter`] (INDEX FIRST, CONTENT SECOND).
//!
//! A batch is ONE engagement: the device is re-scanned and gated once, then
//! its packs are deleted one after the other. The device's identifier follows
//! its pack index, so a batch driven from outside — one command per pack —
//! would have to re-detect the device between two deletions; here the mount
//! resolved at engagement time is the one every deletion writes to.
//!
//! The LOCAL library is never touched — deleting a story from the DEVICE is
//! independent of any local copy. The device mount is written ONLY after the
//! capability gate proves the profile may delete (fail-closed, NFR17/NFR18).
//! Synchronous by design: the command layer hands it to `spawn_blocking` whole.

use std::time::{Duration, Instant};

use std::path::PathBuf;

use crate::domain::device::{DeviceFamily, DeviceProfile, FirmwareCohort, SupportedOperation};
use crate::domain::shared::AppError;
use crate::domain::transfer::TransferFailureCause;
use crate::infrastructure::device::{DeleteOutcome, DevicePackDeleter, DeviceScanner};

use super::{check_operation_allowed, resolve_connected_lunii, ConnectedLuniiOutcome};

/// Input of [`delete_device_story`]. Both identifiers are validated at the IPC
/// boundary (32-hex device id, canonical lowercase pack UUID).
#[derive(Debug, Clone)]
pub struct DeleteDeviceStoryRequest {
    pub device_identifier: String,
    pub pack_uuid: String,
}

/// Result of a settled delete, echoed to the UI. `was_present` is `false` when
/// the pack was already absent (a re-issued delete, or a stale selection) — an
/// idempotent no-op success, not an error. The ONLY story a device lists is
/// never deleted: that is a refusal ([`last_story_kept_error`]), not a result. `family` / `firmware_cohort` come
/// from the re-scanned profile and feed the diagnostic event only (they never
/// cross the wire — the outcome DTO stays family-neutral).
#[derive(Debug, Clone)]
pub struct DeletedDeviceStory {
    pub pack_uuid: String,
    pub was_present: bool,
    pub family: DeviceFamily,
    pub firmware_cohort: FirmwareCohort,
}

/// Input of [`delete_device_stories`]: the packs to delete, in the order the
/// caller lists them. The identifiers are validated at the IPC boundary
/// (32-hex device id; canonical lowercase pack UUIDs, bounded, no repeat).
#[derive(Debug, Clone)]
pub struct DeleteDeviceStoriesRequest {
    pub device_identifier: String,
    pub pack_uuids: Vec<String>,
}

/// What became of one pack of a batch delete.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceStoryDeletion {
    /// Delisted from `.pi`, its content folder removed.
    Deleted,
    /// Already absent from the device: an idempotent no-op, not an error.
    NotPresent,
    /// Refused — the device rejected the write, or the pack is the last one
    /// the device lists and stays: the batch stopped on this pack.
    Failed,
    /// Never attempted: the batch stopped before reaching it.
    NotAttempted,
}

/// Result of a settled batch delete: one entry per requested pack, in the
/// order given. `failure` is why the batch stopped before its last pack, when
/// it did — the packs settled before it stay deleted (each deletion is its
/// own atomic write), which is why a stop is part of the RESULT and not an
/// error that would hide them.
#[derive(Debug, Clone)]
pub struct DeletedDeviceStories {
    pub results: Vec<(String, DeviceStoryDeletion)>,
    pub failure: Option<AppError>,
    pub family: DeviceFamily,
    pub firmware_cohort: FirmwareCohort,
}

impl DeletedDeviceStories {
    /// How many requested packs settled as `deletion`.
    pub fn count(&self, deletion: DeviceStoryDeletion) -> usize {
        self.results
            .iter()
            .filter(|(_, outcome)| *outcome == deletion)
            .count()
    }
}

/// Run the full delete sequence. See the module doc for the ordering contract.
pub fn delete_device_story(
    scanner: &dyn DeviceScanner,
    deleter: &dyn DevicePackDeleter,
    request: &DeleteDeviceStoryRequest,
    budget: Duration,
) -> Result<DeletedDeviceStory, AppError> {
    // 1–2. Authoritative re-scan + fail-closed gate, BEFORE any device mutation.
    let (profile, mount_path) =
        resolve_deletable_device(scanner, &request.device_identifier, budget)?;

    // 3. Delist + remove content (INDEX FIRST). Idempotent: an unlisted UUID is
    //    a no-op success (`was_present = false`).
    match deleter.delete_pack(&mount_path, &request.pack_uuid) {
        Ok(DeleteOutcome::LastPackKept) => Err(last_story_kept_error()),
        Ok(outcome) => Ok(DeletedDeviceStory {
            pack_uuid: request.pack_uuid.clone(),
            was_present: matches!(outcome, DeleteOutcome::Deleted),
            family: profile.family,
            firmware_cohort: profile.firmware_cohort,
        }),
        Err(failure) => Err(delete_rejected_error(failure.cause)),
    }
}

/// Delete several packs from the device in ONE engagement, in the order
/// given. `on_settled` is told how many packs are settled after each one — a
/// progress SIGNAL only; the result is the returned value.
///
/// A refusal BEFORE the first write (device changed, profile that may not
/// delete) is an error and nothing is touched. Once deleting, a refused
/// pack stops the batch — the device is gone or read-only, so the next packs
/// could only be refused the same way, or the pack is the last one the
/// device lists, which stays — and the result says which packs were
/// deleted, which one was refused and which were never attempted.
pub fn delete_device_stories(
    scanner: &dyn DeviceScanner,
    deleter: &dyn DevicePackDeleter,
    request: &DeleteDeviceStoriesRequest,
    budget: Duration,
    on_settled: &mut dyn FnMut(usize),
) -> Result<DeletedDeviceStories, AppError> {
    // Authoritative re-scan + fail-closed gate, ONCE, BEFORE any device mutation.
    let (profile, mount_path) =
        resolve_deletable_device(scanner, &request.device_identifier, budget)?;

    let mut results: Vec<(String, DeviceStoryDeletion)> =
        Vec::with_capacity(request.pack_uuids.len());
    let mut failure: Option<AppError> = None;
    for pack_uuid in &request.pack_uuids {
        if failure.is_some() {
            results.push((pack_uuid.clone(), DeviceStoryDeletion::NotAttempted));
            continue;
        }
        // Each deletion is the single delete's own atomic sequence: INDEX
        // FIRST, CONTENT SECOND, under the mount's write lock.
        let deletion = match deleter.delete_pack(&mount_path, pack_uuid) {
            Ok(DeleteOutcome::Deleted) => DeviceStoryDeletion::Deleted,
            Ok(DeleteOutcome::NotPresent) => DeviceStoryDeletion::NotPresent,
            Ok(DeleteOutcome::LastPackKept) => {
                failure = Some(last_story_kept_error());
                DeviceStoryDeletion::Failed
            }
            Err(rejected) => {
                failure = Some(delete_rejected_error(rejected.cause));
                DeviceStoryDeletion::Failed
            }
        };
        results.push((pack_uuid.clone(), deletion));
        on_settled(results.len());
    }

    Ok(DeletedDeviceStories {
        results,
        failure,
        family: profile.family,
        firmware_cohort: profile.firmware_cohort,
    })
}

/// The connected device a delete may write to: re-scanned at engagement time
/// (never the inspection snapshot the user clicked), proven to be the one the
/// request names, and allowed to delete. Touches nothing.
fn resolve_deletable_device(
    scanner: &dyn DeviceScanner,
    device_identifier: &str,
    budget: Duration,
) -> Result<(DeviceProfile, PathBuf), AppError> {
    let started = Instant::now();

    // 1. Authoritative re-scan: identity re-proven against the live device.
    let resolved = resolve_connected_lunii(scanner, budget.saturating_sub(started.elapsed()))?;
    let (profile, mount_path) = match resolved.outcome {
        ConnectedLuniiOutcome::Supported(profile) => {
            if profile.device_identifier != device_identifier {
                return Err(device_changed_error("identifier_mismatch"));
            }
            let mount = resolved
                .supported_mount_path
                .ok_or_else(|| device_changed_error("mount_unavailable"))?;
            (profile, mount)
        }
        ConnectedLuniiOutcome::None => return Err(device_changed_error("device_absent")),
        ConnectedLuniiOutcome::Unsupported { .. } => {
            return Err(device_changed_error("device_unsupported"))
        }
        ConnectedLuniiOutcome::Ambiguous { .. } => {
            return Err(device_changed_error("multiple_candidates"))
        }
    };

    // 2. Fail-closed gate BEFORE any device mutation. A profile that may not
    //    delete (e.g. FLAM) refuses here with DEVICE_UNSUPPORTED / capability_gate.
    check_operation_allowed(&profile, SupportedOperation::DeleteStory)?;

    Ok((profile, mount_path))
}

fn device_changed_error(cause: &'static str) -> AppError {
    AppError::device_delete_failed(
        "Suppression impossible: l'appareil connecté a changé.",
        "Rebranche l'appareil souhaité puis réessaie la suppression.",
    )
    .with_details(serde_json::json!({
        "source": "device_changed",
        "cause": cause,
    }))
}

/// The pack is the only story the device lists: it stays. Deleting it would
/// empty the index a device is recognized by.
fn last_story_kept_error() -> AppError {
    AppError::device_delete_failed(
        "Suppression impossible: c'est la dernière histoire de l'appareil.",
        "Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.",
    )
    .with_details(serde_json::json!({
        "source": "last_story",
    }))
}

fn delete_rejected_error(cause: TransferFailureCause) -> AppError {
    // Coarse, PII-free cause tag (no path, no raw OS message).
    let cause_tag = match cause {
        TransferFailureCause::WriteRejected => "write_rejected",
        TransferFailureCause::Interrupted => "interrupted",
        _ => "other",
    };
    AppError::device_delete_failed(
        "Suppression impossible: l'appareil a refusé l'écriture.",
        "Vérifie que l'appareil est bien connecté puis réessaie.",
    )
    .with_details(serde_json::json!({
        "source": "delete_rejected",
        "cause": cause_tag,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::device::{
        compute_device_identifier, DeleteOutcome, MockDevicePackDeleter, MockDeviceScanner,
    };

    /// Metadata version 7 classifies as Lunii V3 — the cohort whose matrix line
    /// opens `delete_story` while `import_story` / `write_story` stay closed.
    const V3_METADATA_VERSION: u8 = 7;
    const PACK_UUID: &str = "abababab-abab-abab-abab-ababfac5562d";

    fn budget() -> Duration {
        Duration::from_millis(500)
    }

    /// The identifier `enqueue_supported_lunii` synthesizes (`.pi` = MOCK_PI,
    /// serial = MOCK_SERIAL) — the value a matching request must carry.
    fn mock_identifier() -> String {
        compute_device_identifier(b"MOCK_PI", Some("MOCK_SERIAL"))
    }

    fn request() -> DeleteDeviceStoryRequest {
        DeleteDeviceStoryRequest {
            device_identifier: mock_identifier(),
            pack_uuid: PACK_UUID.to_string(),
        }
    }

    #[test]
    fn deletes_on_a_v3_device_which_may_delete_even_without_write() {
        // A V3 supported device: import/write closed, delete OPEN.
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        deleter.enqueue_success(DeleteOutcome::Deleted);

        let out = delete_device_story(&scanner, &deleter, &request(), budget()).expect("delete ok");
        assert!(out.was_present);
        assert_eq!(deleter.deleted_uuids(), vec![PACK_UUID.to_string()]);
    }

    #[test]
    fn a_re_issued_delete_of_an_absent_pack_is_an_idempotent_success() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        deleter.enqueue_success(DeleteOutcome::NotPresent);

        let out = delete_device_story(&scanner, &deleter, &request(), budget()).expect("delete ok");
        assert!(!out.was_present, "an absent pack is a no-op, not an error");
    }

    #[test]
    fn refuses_when_the_device_identifier_no_longer_matches() {
        // A DIFFERENT supported Lunii is now mounted (swapped `.pi`/serial) — its
        // identifier will not match the one the request pinned.
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii_swapped(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();

        let err = delete_device_story(&scanner, &deleter, &request(), budget())
            .expect_err("identity mismatch refuses");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["details"]["cause"],
            "identifier_mismatch"
        );
        // The deleter is NEVER reached on a changed device.
        assert_eq!(deleter.call_count(), 0);
    }

    #[test]
    fn refuses_when_the_device_is_absent_without_touching_the_deleter() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_no_device();
        let deleter = MockDevicePackDeleter::new();

        let err = delete_device_story(&scanner, &deleter, &request(), budget())
            .expect_err("absent device refuses");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["code"],
            "DEVICE_DELETE_FAILED"
        );
        assert_eq!(deleter.call_count(), 0);
    }

    #[test]
    fn refuses_to_delete_the_only_story_the_device_lists() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        deleter.enqueue_success(DeleteOutcome::LastPackKept);

        let err = delete_device_story(&scanner, &deleter, &request(), budget())
            .expect_err("the last story stays");
        let wire = serde_json::to_value(&err).unwrap();
        assert_eq!(wire["code"], "DEVICE_DELETE_FAILED");
        assert_eq!(wire["details"]["source"], "last_story");
        assert_eq!(
            wire["message"],
            "Suppression impossible: c'est la dernière histoire de l'appareil."
        );
        assert_eq!(
            wire["userAction"],
            "Ajoute une autre histoire à l'appareil avant de supprimer celle-ci."
        );
    }

    // ----- several packs in one engagement -----

    const SECOND_PACK: &str = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcd0002";
    const THIRD_PACK: &str = "efefefef-efef-efef-efef-efefefef0003";

    fn batch_request() -> DeleteDeviceStoriesRequest {
        DeleteDeviceStoriesRequest {
            device_identifier: mock_identifier(),
            pack_uuids: vec![
                PACK_UUID.to_string(),
                SECOND_PACK.to_string(),
                THIRD_PACK.to_string(),
            ],
        }
    }

    fn deletions(out: &DeletedDeviceStories) -> Vec<(&str, DeviceStoryDeletion)> {
        out.results
            .iter()
            .map(|(uuid, deletion)| (uuid.as_str(), *deletion))
            .collect()
    }

    #[test]
    fn deletes_every_pack_of_a_batch_in_the_order_given_after_one_scan() {
        // ONE scan is scripted: a second would find no device and refuse.
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        deleter.enqueue_success(DeleteOutcome::Deleted);
        // Already gone: an idempotent no-op that never stops the batch.
        deleter.enqueue_success(DeleteOutcome::NotPresent);
        deleter.enqueue_success(DeleteOutcome::Deleted);
        let mut settled = Vec::new();

        let out = delete_device_stories(&scanner, &deleter, &batch_request(), budget(), &mut |n| {
            settled.push(n)
        })
        .expect("batch ok");

        assert_eq!(
            deletions(&out),
            vec![
                (PACK_UUID, DeviceStoryDeletion::Deleted),
                (SECOND_PACK, DeviceStoryDeletion::NotPresent),
                (THIRD_PACK, DeviceStoryDeletion::Deleted),
            ]
        );
        assert!(out.failure.is_none());
        assert_eq!(out.count(DeviceStoryDeletion::Deleted), 2);
        assert_eq!(out.count(DeviceStoryDeletion::NotPresent), 1);
        assert_eq!(
            deleter.deleted_uuids(),
            vec![
                PACK_UUID.to_string(),
                SECOND_PACK.to_string(),
                THIRD_PACK.to_string()
            ]
        );
        // Progress is told after each pack settles, never before.
        assert_eq!(settled, vec![1, 2, 3]);
    }

    #[test]
    fn a_refused_write_stops_the_batch_and_keeps_what_was_deleted() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        deleter.enqueue_success(DeleteOutcome::Deleted);
        deleter.enqueue_failure(TransferFailureCause::WriteRejected);
        let mut settled = Vec::new();

        let out = delete_device_stories(&scanner, &deleter, &batch_request(), budget(), &mut |n| {
            settled.push(n)
        })
        .expect("a stopped batch is a result, not an error");

        assert_eq!(
            deletions(&out),
            vec![
                (PACK_UUID, DeviceStoryDeletion::Deleted),
                (SECOND_PACK, DeviceStoryDeletion::Failed),
                (THIRD_PACK, DeviceStoryDeletion::NotAttempted),
            ]
        );
        let failure = serde_json::to_value(out.failure.as_ref().expect("failure")).unwrap();
        assert_eq!(failure["code"], "DEVICE_DELETE_FAILED");
        assert_eq!(failure["details"]["source"], "delete_rejected");
        assert_eq!(failure["details"]["cause"], "write_rejected");
        // The third pack is never handed to the deleter.
        assert_eq!(deleter.call_count(), 2);
        // Nothing is signalled for a pack that was not attempted.
        assert_eq!(settled, vec![1, 2]);
    }

    #[test]
    fn a_batch_stops_on_the_last_story_of_the_device_which_stays() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        deleter.enqueue_success(DeleteOutcome::Deleted);
        deleter.enqueue_success(DeleteOutcome::Deleted);
        deleter.enqueue_success(DeleteOutcome::LastPackKept);

        let out =
            delete_device_stories(&scanner, &deleter, &batch_request(), budget(), &mut |_| {})
                .expect("a batch that keeps the last story is a result");

        assert_eq!(
            deletions(&out),
            vec![
                (PACK_UUID, DeviceStoryDeletion::Deleted),
                (SECOND_PACK, DeviceStoryDeletion::Deleted),
                (THIRD_PACK, DeviceStoryDeletion::Failed),
            ]
        );
        let failure = serde_json::to_value(out.failure.as_ref().expect("failure")).unwrap();
        assert_eq!(failure["details"]["source"], "last_story");
    }

    #[test]
    fn a_batch_refuses_before_any_write_on_a_device_that_changed() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii_swapped(V3_METADATA_VERSION);
        let deleter = MockDevicePackDeleter::new();
        let mut settled = Vec::new();

        let err = delete_device_stories(&scanner, &deleter, &batch_request(), budget(), &mut |n| {
            settled.push(n)
        })
        .expect_err("identity mismatch refuses the whole batch");

        assert_eq!(
            serde_json::to_value(&err).unwrap()["details"]["cause"],
            "identifier_mismatch"
        );
        assert_eq!(deleter.call_count(), 0);
        assert!(settled.is_empty());
    }

    #[test]
    fn a_batch_refuses_before_any_write_on_a_profile_that_may_not_delete() {
        // A FLAM is recognized, but its matrix closes `delete_story`. Its
        // identifier is read the way the application does, so the refusal
        // below is the gate's and not an identity mismatch.
        let probe = MockDeviceScanner::new();
        probe.enqueue_supported_flam();
        let device_identifier = match resolve_connected_lunii(&probe, budget())
            .expect("scan")
            .outcome
        {
            ConnectedLuniiOutcome::Supported(profile) => profile.device_identifier,
            _ => panic!("a conforming FLAM classifies as supported"),
        };
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_flam();
        let deleter = MockDevicePackDeleter::new();
        let request = DeleteDeviceStoriesRequest {
            device_identifier,
            pack_uuids: vec![PACK_UUID.to_string()],
        };

        let err = delete_device_stories(&scanner, &deleter, &request, budget(), &mut |_| {})
            .expect_err("the capability gate refuses");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["code"],
            "DEVICE_UNSUPPORTED"
        );
        assert_eq!(deleter.call_count(), 0);
    }
}
