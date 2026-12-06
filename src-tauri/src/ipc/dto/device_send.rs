use serde::{Deserialize, Serialize};

use crate::application::device::send::{SendPhase, SendProgress, SentToDevice};

/// Input accepted by the `send_pack_to_device` Tauri command. EXACTLY the two
/// identifiers the UI legitimately holds: the opaque hashed `deviceIdentifier`
/// and the local `storyId` selected in the library. Rust resolves the retained
/// source archive from the story id itself (by convention, never a path), so no
/// path ever crosses the IPC boundary; `deny_unknown_fields` refuses any
/// smuggled one. This is the SINGLE "Envoyer vers la Lunii" gesture for a V3 —
/// there is no separate file picker.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendPackToDeviceInputDto {
    pub device_identifier: String,
    pub story_id: String,
}

/// Input accepted by the `send_archive_file_to_device` Tauri command: the
/// opaque hashed `deviceIdentifier` and the pointer to a pack archive the
/// user dropped — the path the drop analysis handed back, round-tripped
/// here ONLY. It carries no authority: Rust analyzes the archive from zero.
/// `deny_unknown_fields` refuses anything else.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendArchiveFileToDeviceInputDto {
    pub device_identifier: String,
    pub archive_path: String,
}

/// One tick of a running `send_pack_to_device`, streamed over its progress
/// channel: the integer percent (0..=99) of the whole work, and the phase the
/// send is in. A SIGNAL only — the settled outcome is the command's return
/// value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendPackProgressDto {
    pub percent: u8,
    pub phase: SendPackPhaseDto,
}

/// The phase of a running send, in the order it goes through them:
/// `preparing` (the pack is read and converted), `comparing` (the device
/// seems to hold the very pack: its media are read back and compared byte
/// for byte — skipped otherwise), `writing`. NOTHING is written before
/// `writing`, and a send that finds the story on the device never reaches it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SendPackPhaseDto {
    Preparing,
    Comparing,
    Writing,
}

impl SendPackProgressDto {
    pub fn from_progress(progress: SendProgress) -> Self {
        Self {
            percent: progress.percent,
            phase: match progress.phase {
                SendPhase::Preparing => SendPackPhaseDto::Preparing,
                SendPhase::Comparing => SendPackPhaseDto::Comparing,
                SendPhase::Writing => SendPackPhaseDto::Writing,
            },
        }
    }
}

/// Outcome of a settled `send_pack_to_device`: the pack facts the UI echoes.
/// Family-neutral: the family/cohort stay diagnostic details. There is no
/// `cancelled` variant — the story-driven send has no dialog to dismiss (the
/// gesture is a single CTA click, like the delete flow).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendPackToDeviceOutcomeDto {
    pub pack_uuid: String,
    pub image_count: u32,
    pub audio_count: u32,
    /// `true` when NOTHING was written: the device already held this exact
    /// story — a send the library remembered, or the device's own files
    /// compared with the pack about to be written. The send is then settled
    /// without a single device write, and `deviceIdentifier` is the one it
    /// was engaged with.
    pub already_up_to_date: bool,
    /// The opaque identifier the device answers to NOW that the pack is
    /// written (it follows the device's pack index, which a new pack
    /// changes) — what the next send of a batch must present. `null` when
    /// the device could no longer be read after the write: the pack is
    /// there, but nothing more can be sent without a fresh detection.
    pub device_identifier: Option<String>,
}

impl SendPackToDeviceOutcomeDto {
    pub fn from_outcome(outcome: SentToDevice) -> Self {
        let already_up_to_date = outcome.already_up_to_date();
        Self {
            pack_uuid: outcome.pack_uuid,
            // Bounded by the archive entry cap, far under u32.
            image_count: outcome.image_count as u32,
            audio_count: outcome.audio_count as u32,
            already_up_to_date,
            device_identifier: outcome.device_identifier_after,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_accepts_canonical_camel_case_payload() {
        let dto: SendPackToDeviceInputDto = serde_json::from_value(serde_json::json!({
            "deviceIdentifier": "0123456789abcdef0123456789abcdef",
            "storyId": "0197a5d0-0000-7000-8000-000000000000",
        }))
        .expect("deser");
        assert_eq!(dto.device_identifier, "0123456789abcdef0123456789abcdef");
        assert_eq!(dto.story_id, "0197a5d0-0000-7000-8000-000000000000");
    }

    #[test]
    fn archive_file_input_accepts_its_two_fields_and_no_other() {
        let dto: SendArchiveFileToDeviceInputDto = serde_json::from_value(serde_json::json!({
            "deviceIdentifier": "0123456789abcdef0123456789abcdef",
            "archivePath": "/home/moi/histoire.zip",
        }))
        .expect("deser");
        assert_eq!(dto.device_identifier, "0123456789abcdef0123456789abcdef");
        assert_eq!(dto.archive_path, "/home/moi/histoire.zip");
        let err = serde_json::from_value::<SendArchiveFileToDeviceInputDto>(serde_json::json!({
            "deviceIdentifier": "x",
            "archivePath": "/a.zip",
            "storyId": "y",
        }))
        .expect_err("must reject unknown field");
        assert!(err.to_string().contains("storyId"));
    }

    #[test]
    fn input_rejects_an_unknown_field_so_no_path_crosses_ipc() {
        let err = serde_json::from_value::<SendPackToDeviceInputDto>(serde_json::json!({
            "deviceIdentifier": "x",
            "storyId": "y",
            "archivePath": "/sneaky.zip",
        }))
        .expect_err("must reject unknown field");
        assert!(err.to_string().contains("archivePath"));
    }

    #[test]
    fn sent_outcome_serializes_in_camel_case_family_neutral() {
        let dto = SendPackToDeviceOutcomeDto::from_outcome(SentToDevice {
            pack_uuid: "abababab-abab-abab-abab-ababfac5562d".into(),
            short_id: "FAC5562D".into(),
            image_count: 117,
            audio_count: 223,
            family: crate::domain::device::DeviceFamily::Lunii,
            firmware_cohort: crate::domain::device::FirmwareCohort::Lunii(
                crate::domain::device::LuniiFirmwareCohort::V3,
            ),
            effect: crate::application::device::send::SendEffect::Written {
                instead_of: crate::application::device::device_copy::CopyDifference::Absent,
            },
            // What a send leaves to remember stays in the library.
            record: Some(crate::application::device::send::SendRecord {
                device_key: "k".repeat(64),
                source_fingerprint: "f".repeat(64),
                content_manifest: "m".repeat(64),
            }),
            device_identifier_after: Some("0123456789abcdef0123456789abcdef".into()),
        });
        let v = serde_json::to_value(&dto).expect("ser");
        assert_eq!(
            v,
            serde_json::json!({
                "packUuid": "abababab-abab-abab-abab-ababfac5562d",
                "imageCount": 117,
                "audioCount": 223,
                "alreadyUpToDate": false,
                "deviceIdentifier": "0123456789abcdef0123456789abcdef",
            })
        );
        // Neither the device's key nor the fingerprints cross the wire.
        assert!(v.get("record").is_none());
        assert!(v.get("deviceKey").is_none());
        // The family/cohort/short id never cross the wire, nor how the
        // device was found to hold — or not to hold — the story.
        assert!(v.get("family").is_none());
        assert!(v.get("firmwareCohort").is_none());
        assert!(v.get("shortId").is_none());
        assert!(v.get("effect").is_none());
    }

    #[test]
    fn a_progress_tick_names_its_percent_and_its_phase() {
        let tick = |percent, phase| {
            serde_json::to_value(SendPackProgressDto::from_progress(SendProgress {
                percent,
                phase,
            }))
            .expect("ser")
        };
        assert_eq!(
            tick(12, SendPhase::Preparing),
            serde_json::json!({ "percent": 12, "phase": "preparing" })
        );
        assert_eq!(
            tick(40, SendPhase::Comparing),
            serde_json::json!({ "percent": 40, "phase": "comparing" })
        );
        assert_eq!(
            tick(99, SendPhase::Writing),
            serde_json::json!({ "percent": 99, "phase": "writing" })
        );
    }

    #[test]
    fn a_story_found_on_the_device_says_so_whatever_proved_it() {
        use crate::application::device::send::{HeldProof, SendEffect};
        for proof in [HeldProof::RememberedSend, HeldProof::DeviceFiles] {
            let dto = SendPackToDeviceOutcomeDto::from_outcome(SentToDevice {
                pack_uuid: "abababab-abab-abab-abab-ababfac5562d".into(),
                short_id: "FAC5562D".into(),
                image_count: 1,
                audio_count: 2,
                family: crate::domain::device::DeviceFamily::Lunii,
                firmware_cohort: crate::domain::device::FirmwareCohort::Lunii(
                    crate::domain::device::LuniiFirmwareCohort::V3,
                ),
                effect: SendEffect::AlreadyThere(proof),
                record: None,
                device_identifier_after: Some("0123456789abcdef0123456789abcdef".into()),
            });
            let v = serde_json::to_value(&dto).expect("ser");
            assert_eq!(v["alreadyUpToDate"], true, "{proof:?}");
            assert_eq!(v.as_object().expect("an object").len(), 5, "{proof:?}");
        }
    }
}
