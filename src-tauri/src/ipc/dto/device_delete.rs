use serde::{Deserialize, Serialize};

use crate::application::device::delete::{
    DeletedDeviceStories, DeletedDeviceStory, DeviceStoryDeletion,
};
use crate::domain::shared::AppError;

/// Input accepted by the `delete_device_story` Tauri command. Same
/// boundary discipline as the import input: exactly the two identifiers the
/// UI legitimately holds (opaque hashed `deviceIdentifier`, canonical
/// `packUuid`), `deny_unknown_fields` so no path can ever be smuggled in.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteDeviceStoryInputDto {
    pub device_identifier: String,
    pub pack_uuid: String,
}

/// Outcome of a settled `delete_device_story`. Family-neutral (the family
/// stays a diagnostic detail, never on the wire). `wasPresent` is `false`
/// when the pack was already absent — an idempotent no-op, not an error.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDeviceStoryOutcomeDto {
    pub pack_uuid: String,
    pub was_present: bool,
}

impl DeleteDeviceStoryOutcomeDto {
    pub fn from_outcome(outcome: DeletedDeviceStory) -> Self {
        Self {
            pack_uuid: outcome.pack_uuid,
            was_present: outcome.was_present,
        }
    }
}

/// Input accepted by the `delete_device_stories` Tauri command: the device
/// the user looked at and the packs to delete from it, in the order they are
/// listed. Same boundary discipline as the single delete — identifiers only,
/// `deny_unknown_fields` so no path can ever be smuggled in.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteDeviceStoriesInputDto {
    pub device_identifier: String,
    pub pack_uuids: Vec<String>,
}

/// What became of one pack of a batch delete, on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DeviceStoryDeletionDto {
    Deleted,
    NotPresent,
    Failed,
    NotAttempted,
}

impl From<DeviceStoryDeletion> for DeviceStoryDeletionDto {
    fn from(deletion: DeviceStoryDeletion) -> Self {
        match deletion {
            DeviceStoryDeletion::Deleted => Self::Deleted,
            DeviceStoryDeletion::NotPresent => Self::NotPresent,
            DeviceStoryDeletion::Failed => Self::Failed,
            DeviceStoryDeletion::NotAttempted => Self::NotAttempted,
        }
    }
}

/// One pack of a settled batch delete.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedDevicePackDto {
    pub pack_uuid: String,
    pub outcome: DeviceStoryDeletionDto,
}

/// Outcome of a settled `delete_device_stories`: one entry per requested
/// pack, in the order given, and — when the device refused a write and the
/// batch stopped — the refusal, in the words every delete refusal uses.
/// Family-neutral like the single delete's outcome.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDeviceStoriesOutcomeDto {
    pub results: Vec<DeletedDevicePackDto>,
    pub failure: Option<AppError>,
}

impl DeleteDeviceStoriesOutcomeDto {
    pub fn from_outcome(outcome: DeletedDeviceStories) -> Self {
        Self {
            results: outcome
                .results
                .into_iter()
                .map(|(pack_uuid, deletion)| DeletedDevicePackDto {
                    pack_uuid,
                    outcome: deletion.into(),
                })
                .collect(),
            failure: outcome.failure,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_input_accepts_canonical_camel_case_payload() {
        let dto: DeleteDeviceStoriesInputDto = serde_json::from_value(serde_json::json!({
            "deviceIdentifier": "0123456789abcdef0123456789abcdef",
            "packUuids": [
                "abababab-abab-abab-abab-ababfac5562d",
                "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcd0002",
            ],
        }))
        .expect("deser");
        assert_eq!(dto.device_identifier, "0123456789abcdef0123456789abcdef");
        assert_eq!(dto.pack_uuids.len(), 2);
    }

    #[test]
    fn batch_input_rejects_an_unknown_field_so_no_path_crosses_ipc() {
        let err = serde_json::from_value::<DeleteDeviceStoriesInputDto>(serde_json::json!({
            "deviceIdentifier": "x",
            "packUuids": [],
            "mountPath": "/sneaky",
        }))
        .expect_err("must reject unknown field");
        assert!(err.to_string().contains("mountPath"));
    }

    #[test]
    fn batch_outcome_serializes_each_pack_and_the_refusal_that_stopped_it() {
        let dto = DeleteDeviceStoriesOutcomeDto::from_outcome(DeletedDeviceStories {
            results: vec![
                (
                    "abababab-abab-abab-abab-ababfac5562d".into(),
                    DeviceStoryDeletion::Deleted,
                ),
                (
                    "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcd0002".into(),
                    DeviceStoryDeletion::NotPresent,
                ),
                (
                    "efefefef-efef-efef-efef-efefefef0003".into(),
                    DeviceStoryDeletion::Failed,
                ),
                (
                    "01010101-0101-0101-0101-010101010004".into(),
                    DeviceStoryDeletion::NotAttempted,
                ),
            ],
            failure: Some(AppError::device_delete_failed(
                "Suppression impossible: l'appareil a refusé l'écriture.",
                "Vérifie que l'appareil est bien connecté puis réessaie.",
            )),
            family: crate::domain::device::DeviceFamily::Lunii,
            firmware_cohort: crate::domain::device::FirmwareCohort::Lunii(
                crate::domain::device::LuniiFirmwareCohort::V3,
            ),
        });
        let v = serde_json::to_value(&dto).expect("ser");
        assert_eq!(
            v["results"],
            serde_json::json!([
                { "packUuid": "abababab-abab-abab-abab-ababfac5562d", "outcome": "deleted" },
                { "packUuid": "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcd0002", "outcome": "notPresent" },
                { "packUuid": "efefefef-efef-efef-efef-efefefef0003", "outcome": "failed" },
                { "packUuid": "01010101-0101-0101-0101-010101010004", "outcome": "notAttempted" },
            ])
        );
        assert_eq!(v["failure"]["code"], "DEVICE_DELETE_FAILED");
        assert_eq!(
            v["failure"]["userAction"],
            "Vérifie que l'appareil est bien connecté puis réessaie."
        );
        // The family/cohort never cross the wire.
        assert!(v.get("family").is_none());
        assert!(v.get("firmwareCohort").is_none());
    }

    #[test]
    fn batch_outcome_carries_a_null_failure_when_every_pack_settled() {
        let dto = DeleteDeviceStoriesOutcomeDto::from_outcome(DeletedDeviceStories {
            results: vec![(
                "abababab-abab-abab-abab-ababfac5562d".into(),
                DeviceStoryDeletion::Deleted,
            )],
            failure: None,
            family: crate::domain::device::DeviceFamily::Lunii,
            firmware_cohort: crate::domain::device::FirmwareCohort::Lunii(
                crate::domain::device::LuniiFirmwareCohort::V3,
            ),
        });
        let v = serde_json::to_value(&dto).expect("ser");
        assert!(v["failure"].is_null());
    }

    #[test]
    fn input_accepts_canonical_camel_case_payload() {
        let dto: DeleteDeviceStoryInputDto = serde_json::from_value(serde_json::json!({
            "deviceIdentifier": "0123456789abcdef0123456789abcdef",
            "packUuid": "abababab-abab-abab-abab-ababfac5562d",
        }))
        .expect("deser");
        assert_eq!(dto.device_identifier, "0123456789abcdef0123456789abcdef");
        assert_eq!(dto.pack_uuid, "abababab-abab-abab-abab-ababfac5562d");
    }

    #[test]
    fn input_rejects_an_unknown_field_so_no_path_crosses_ipc() {
        let err = serde_json::from_value::<DeleteDeviceStoryInputDto>(serde_json::json!({
            "deviceIdentifier": "x",
            "packUuid": "y",
            "mountPath": "/sneaky",
        }))
        .expect_err("must reject unknown field");
        assert!(err.to_string().contains("mountPath"));
    }

    #[test]
    fn outcome_serializes_in_camel_case_family_neutral() {
        let dto = DeleteDeviceStoryOutcomeDto::from_outcome(DeletedDeviceStory {
            pack_uuid: "abababab-abab-abab-abab-ababfac5562d".into(),
            was_present: true,
            family: crate::domain::device::DeviceFamily::Lunii,
            firmware_cohort: crate::domain::device::FirmwareCohort::Lunii(
                crate::domain::device::LuniiFirmwareCohort::V3,
            ),
        });
        let v = serde_json::to_value(&dto).expect("ser");
        assert_eq!(v["packUuid"], "abababab-abab-abab-abab-ababfac5562d");
        assert_eq!(v["wasPresent"], true);
        assert!(v.get("was_present").is_none(), "must be camelCase");
        // The family/cohort never cross the wire.
        assert!(v.get("family").is_none());
        assert!(v.get("firmwareCohort").is_none());
    }
}
