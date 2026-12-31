//! Reorder the stories on a connected device — the wheel order. A DEVICE
//! MUTATION of the index only, with the delete flow's discipline: an
//! authoritative re-scan (identity + capability re-proven live), the
//! fail-closed `reorder_stories` gate, then the strict atomic index rewrite
//! ([`DevicePackReorderer`]). A stale order (the device's list changed
//! since the UI read it) is refused with a re-read hint, never guessed.

use std::time::{Duration, Instant};

use crate::domain::device::{DeviceFamily, FirmwareCohort, SupportedOperation};
use crate::domain::shared::AppError;
use crate::domain::transfer::TransferFailureCause;
use crate::infrastructure::device::{
    DevicePackReorderer, DeviceScanner, ReorderFailure, ReorderOutcome,
};

use super::{
    check_operation_allowed, identifier_after_write, resolve_connected_lunii, ConnectedLuniiOutcome,
};

/// Input of [`reorder_device_stories`]: the device and the COMPLETE new
/// order of its visible packs (every listed uuid, once, canonical).
#[derive(Debug, Clone)]
pub struct ReorderDeviceStoriesRequest {
    pub device_identifier: String,
    pub ordered_pack_uuids: Vec<String>,
}

/// Result of a settled reorder. `changed` is `false` when the device
/// already listed that order. Family/cohort feed the diagnostic event only.
#[derive(Debug, Clone)]
pub struct ReorderedDeviceStories {
    pub count: usize,
    pub changed: bool,
    pub family: DeviceFamily,
    pub firmware_cohort: FirmwareCohort,
    /// The identifier the device answers to ONCE the order is written: it
    /// follows the pack index on Lunii, but remains stable on FLAM (`.mdf`). It lets the next
    /// move name the SAME device at once, with no detection in between.
    /// `None` when the device can no longer be read as that volume
    /// (unplugged right after the write, another device in its place).
    pub device_identifier_after: Option<String>,
}

pub fn reorder_device_stories(
    scanner: &dyn DeviceScanner,
    reorderer: &dyn DevicePackReorderer,
    request: &ReorderDeviceStoriesRequest,
    budget: Duration,
) -> Result<ReorderedDeviceStories, AppError> {
    let started = Instant::now();
    let remaining = budget.saturating_sub(started.elapsed());

    // 1. Authoritative re-scan: identity + capability re-proven live.
    let resolved = resolve_connected_lunii(scanner, remaining)?;
    let (profile, mount_path) = match resolved.outcome {
        ConnectedLuniiOutcome::Supported(profile) => {
            if profile.device_identifier != request.device_identifier {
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

    // 2. Fail-closed gate BEFORE any device mutation.
    check_operation_allowed(&profile, SupportedOperation::ReorderStories)?;

    // 3. The strict atomic index rewrite.
    match reorderer.reorder_packs_for_family(
        &mount_path,
        &request.ordered_pack_uuids,
        profile.family,
    ) {
        Ok(outcome) => {
            let changed = matches!(outcome, ReorderOutcome::Reordered);
            Ok(ReorderedDeviceStories {
                count: request.ordered_pack_uuids.len(),
                changed,
                family: profile.family,
                firmware_cohort: profile.firmware_cohort,
                // An order the device already listed wrote nothing: the
                // index did not move, the engaged identifier still stands.
                device_identifier_after: if changed {
                    identifier_after_write(scanner, &mount_path)
                } else {
                    Some(profile.device_identifier)
                },
            })
        }
        Err(ReorderFailure::Diverged) => Err(diverged_error()),
        Err(ReorderFailure::Rejected(cause)) => Err(rejected_error(cause)),
    }
}

fn device_changed_error(cause: &'static str) -> AppError {
    AppError::device_write_failed(
        "Réorganisation impossible: l'appareil connecté a changé.",
        "Rebranche l'appareil souhaité puis réessaie.",
    )
    .with_details(serde_json::json!({ "source": "device_changed", "cause": cause }))
}

/// The device's list changed under the UI (a pack added or removed): the
/// order on screen is stale, nothing was written.
fn diverged_error() -> AppError {
    AppError::device_write_failed(
        "Réorganisation impossible: la liste des histoires de l'appareil a changé entre-temps.",
        "Relance la lecture de l'appareil, puis déplace à nouveau l'histoire.",
    )
    .with_details(serde_json::json!({ "source": "reorder_diverged", "cause": "diverged" }))
}

fn rejected_error(cause: TransferFailureCause) -> AppError {
    let cause_tag = match cause {
        TransferFailureCause::WriteRejected => "write_rejected",
        TransferFailureCause::Interrupted => "interrupted",
        _ => "other",
    };
    AppError::device_write_failed(
        "Réorganisation impossible: l'appareil a refusé l'écriture.",
        "Vérifie que l'appareil est bien connecté puis réessaie.",
    )
    .with_details(serde_json::json!({ "source": "reorder_rejected", "cause": cause_tag }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::device::{
        compute_device_identifier, MockDevicePackReorderer, MockDeviceScanner,
    };

    const V3_METADATA_VERSION: u8 = 7;
    const FLAM_ORDER: [&str; 2] = [
        "abababab-abab-abab-abab-ababfac5562d",
        "cdcdcdcd-cdcd-cdcd-cdcd-cdcdfac5562e",
    ];

    fn mock_identifier() -> String {
        compute_device_identifier(b"MOCK_PI", Some("MOCK_SERIAL"))
    }

    fn request() -> ReorderDeviceStoriesRequest {
        ReorderDeviceStoriesRequest {
            device_identifier: mock_identifier(),
            ordered_pack_uuids: FLAM_ORDER.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn reorders_on_a_v3_after_the_gate_and_reports_the_change() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let reorderer = MockDevicePackReorderer::new();
        let out =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect("reorder");
        assert_eq!(out.count, 2);
        assert!(out.changed);
        assert_eq!(reorderer.orders(), vec![request().ordered_pack_uuids]);
    }

    /// One more scan of the mock Lunii, as it reads once its pack index
    /// holds `pi_payload`.
    fn enqueue_scan_with_index(scanner: &MockDeviceScanner, pi_payload: &[u8]) {
        use crate::infrastructure::device::{CandidateFacts, DeviceCandidate, DeviceScanReport};
        scanner.enqueue(Ok(DeviceScanReport {
            candidates: vec![DeviceCandidate {
                // The mount `enqueue_supported_lunii` reports.
                mount_path: std::path::PathBuf::from("/mock/lunii"),
                volume_serial: Some("MOCK_SERIAL".into()),
                facts: CandidateFacts::Lunii {
                    metadata_payload: vec![V3_METADATA_VERSION],
                    pi_payload: pi_payload.to_vec(),
                    has_bt: true,
                },
            }],
            elapsed: Duration::from_millis(2),
            truncated_due_to_timeout: false,
        }));
    }

    #[test]
    fn a_reorder_returns_the_identifier_the_device_answers_to_once_reordered() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        // The device re-read after the write: its index is in another order,
        // so it no longer answers to the identifier the move was given.
        enqueue_scan_with_index(&scanner, b"MOCK_PI_REORDERED");
        let reorderer = MockDevicePackReorderer::new();
        let out =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect("reorder");
        let after = out.device_identifier_after.expect("read back");
        assert_eq!(
            after,
            compute_device_identifier(b"MOCK_PI_REORDERED", Some("MOCK_SERIAL"))
        );
        assert_ne!(after, mock_identifier());
    }

    #[test]
    fn an_order_the_device_already_lists_keeps_its_identifier_without_a_second_scan() {
        // ONE scan is scripted: nothing was written, nothing is read back.
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let reorderer = MockDevicePackReorderer::new();
        reorderer.enqueue(Ok(ReorderOutcome::Unchanged));
        let out =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect("reorder");
        assert!(!out.changed);
        assert_eq!(out.device_identifier_after, Some(mock_identifier()));
    }

    #[test]
    fn a_device_that_cannot_be_read_back_leaves_the_reorder_a_success_without_an_identifier() {
        // Unplugged right after the write: the re-scan finds nothing.
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        scanner.enqueue_no_device();
        let reorderer = MockDevicePackReorderer::new();
        let out =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect("the reorder succeeded");
        assert!(out.changed);
        assert_eq!(out.device_identifier_after, None);
    }

    #[test]
    fn a_flam_with_a_mismatched_identity_is_refused_before_any_write() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_flam();
        let reorderer = MockDevicePackReorderer::new();
        let mut req = request();
        req.device_identifier = "ignored".into();
        let err = reorder_device_stories(&scanner, &reorderer, &req, Duration::from_millis(300))
            .expect_err("refused");
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["details"]["source"], "device_changed");
        assert_eq!(v["details"]["cause"], "identifier_mismatch");
        assert_eq!(reorderer.call_count(), 0);
    }

    #[test]
    fn a_stale_order_and_a_refused_write_are_worded_distinctly() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let reorderer = MockDevicePackReorderer::new();
        reorderer.enqueue(Err(ReorderFailure::Diverged));
        reorderer.enqueue(Err(ReorderFailure::Rejected(
            TransferFailureCause::WriteRejected,
        )));
        let stale =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect_err("stale");
        assert_eq!(
            serde_json::to_value(&stale).unwrap()["details"]["source"],
            "reorder_diverged"
        );
        assert!(stale
            .user_action
            .as_deref()
            .unwrap_or("")
            .contains("Relance la lecture"));
        let rejected =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect_err("rejected");
        assert_eq!(
            serde_json::to_value(&rejected).unwrap()["details"]["source"],
            "reorder_rejected"
        );
    }

    #[test]
    fn an_absent_device_refuses_before_any_write() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_no_device();
        let reorderer = MockDevicePackReorderer::new();
        let err =
            reorder_device_stories(&scanner, &reorderer, &request(), Duration::from_millis(300))
                .expect_err("absent");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["details"]["cause"],
            "device_absent"
        );
        assert_eq!(reorderer.call_count(), 0);
    }

    fn setup_flam() -> tempfile::TempDir {
        let directory = tempfile::tempdir().unwrap();
        let mount = directory.path();
        std::fs::create_dir_all(mount.join("etc/library")).unwrap();
        std::fs::create_dir(mount.join("str")).unwrap();
        std::fs::write(mount.join(".mdf"), b"MOCK_MDF").unwrap();
        std::fs::write(
            mount.join("etc/library/list"),
            format!("{}\n{}\n", FLAM_ORDER[0], FLAM_ORDER[1]),
        )
        .unwrap();
        for uuid in FLAM_ORDER {
            let target = mount.join("str").join(uuid);
            std::fs::create_dir(&target).unwrap();
            std::fs::write(target.join("payload"), uuid.as_bytes()).unwrap();
        }
        directory
    }

    fn enqueue_flam_scan(scanner: &MockDeviceScanner, mount: &std::path::Path) {
        use crate::infrastructure::device::{CandidateFacts, DeviceCandidate, DeviceScanReport};
        scanner.enqueue(Ok(DeviceScanReport {
            candidates: vec![DeviceCandidate {
                mount_path: mount.to_path_buf(),
                volume_serial: Some("FLAM_SERIAL".into()),
                facts: CandidateFacts::Flam {
                    mdf_payload: b"MOCK_MDF".to_vec(),
                    has_str_dir: true,
                    has_etc_dir: true,
                },
            }],
            elapsed: Duration::from_millis(1),
            truncated_due_to_timeout: false,
        }));
    }

    #[test]
    fn the_real_flam_reorderer_changes_the_text_order_and_preserves_device_identity() {
        use crate::infrastructure::device::SystemDevicePackReorderer;
        let directory = setup_flam();
        let scanner = MockDeviceScanner::new();
        enqueue_flam_scan(&scanner, directory.path());
        enqueue_flam_scan(&scanner, directory.path());
        let identifier = compute_device_identifier(b"MOCK_MDF", Some("FLAM_SERIAL"));
        let request = ReorderDeviceStoriesRequest {
            device_identifier: identifier.clone(),
            ordered_pack_uuids: vec![FLAM_ORDER[1].into(), FLAM_ORDER[0].into()],
        };

        let result = reorder_device_stories(
            &scanner,
            &SystemDevicePackReorderer,
            &request,
            Duration::from_millis(300),
        )
        .unwrap();

        assert_eq!(result.family, DeviceFamily::Flam);
        assert!(result.changed);
        assert_eq!(result.count, 2);
        assert_eq!(result.device_identifier_after, Some(identifier));
        assert_eq!(
            std::fs::read(directory.path().join("etc/library/list")).unwrap(),
            format!("{}\n{}\n", FLAM_ORDER[1], FLAM_ORDER[0]).as_bytes()
        );
        assert!(!directory.path().join(".pi").exists());
        for uuid in FLAM_ORDER {
            assert_eq!(
                std::fs::read(directory.path().join("str").join(uuid).join("payload")).unwrap(),
                uuid.as_bytes()
            );
        }
    }

    #[test]
    fn a_real_unchanged_flam_order_keeps_its_identity_without_a_second_scan() {
        use crate::infrastructure::device::SystemDevicePackReorderer;
        let directory = setup_flam();
        let scanner = MockDeviceScanner::new();
        enqueue_flam_scan(&scanner, directory.path());
        let identifier = compute_device_identifier(b"MOCK_MDF", Some("FLAM_SERIAL"));
        let request = ReorderDeviceStoriesRequest {
            device_identifier: identifier.clone(),
            ordered_pack_uuids: FLAM_ORDER.iter().map(|uuid| (*uuid).to_string()).collect(),
        };
        let before = std::fs::read(directory.path().join("etc/library/list")).unwrap();

        let result = reorder_device_stories(
            &scanner,
            &SystemDevicePackReorderer,
            &request,
            Duration::from_millis(300),
        )
        .unwrap();

        assert!(!result.changed);
        assert_eq!(result.device_identifier_after, Some(identifier));
        assert_eq!(
            std::fs::read(directory.path().join("etc/library/list")).unwrap(),
            before
        );
    }

    #[test]
    fn a_real_flam_reorder_refuses_a_stale_request_without_discarding_an_entry() {
        use crate::infrastructure::device::SystemDevicePackReorderer;
        let directory = setup_flam();
        let scanner = MockDeviceScanner::new();
        enqueue_flam_scan(&scanner, directory.path());
        let request = ReorderDeviceStoriesRequest {
            device_identifier: compute_device_identifier(b"MOCK_MDF", Some("FLAM_SERIAL")),
            ordered_pack_uuids: vec![FLAM_ORDER[0].into()],
        };
        let before = std::fs::read(directory.path().join("etc/library/list")).unwrap();

        let error = reorder_device_stories(
            &scanner,
            &SystemDevicePackReorderer,
            &request,
            Duration::from_millis(300),
        )
        .unwrap_err();

        assert_eq!(
            serde_json::to_value(error).unwrap()["details"]["source"],
            "reorder_diverged"
        );
        assert_eq!(
            std::fs::read(directory.path().join("etc/library/list")).unwrap(),
            before
        );
    }
}
