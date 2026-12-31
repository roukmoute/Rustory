//! Transfer application services.
//!
//! Orchestrates the transfer flow on top of the device + filesystem
//! infrastructure. The first occupant is story preparation (story 3.x); the
//! actual write + verification steps land in later stories. Stays Tauri-free:
//! the runtime (event emission, `AppHandle`) lives in the command layer; this
//! module only sees the [`prepare::PreparationEventEmitter`] trait.

pub mod outcome;
pub mod prepare;
// Shares the parent module's name on purpose: it owns the device-write
// orchestration, kept separate from the preparation service.
#[allow(clippy::module_inception)]
pub mod transfer;

pub use outcome::{
    discard_transfer_outcome, read_transfer_outcome, record_transfer_outcome, StoredTransferOutcome,
};
pub use prepare::{
    prepare_story, read_preparation_state, PreparationEventEmitter, PreparationOutcome,
    PreparationStateView,
};
pub use transfer::{read_transfer_state, transfer_story, TransferOutcome, TransferStateView};

use crate::domain::device::{DeviceFamily, DeviceProfile};
use crate::infrastructure::db::DbHandle;
use crate::infrastructure::filesystem::AssemblySource;
use rusqlite::OptionalExtension;

struct ImportedPack {
    uuid: String,
    checksum: String,
    source: AssemblySource,
}

/// Preparation, execution and passive verification must agree on which
/// backup belongs on this device. A FLAM backup is bound to the exact
/// identifier recorded at import, even within the same firmware cohort.
fn import_for_target(
    db: &DbHandle,
    story_id: &str,
    target: &DeviceProfile,
) -> rusqlite::Result<Option<ImportedPack>> {
    let required_device = match target.family {
        DeviceFamily::Lunii => None,
        DeviceFamily::Flam => Some(target.device_identifier.as_str()),
    };
    db.conn()
        .query_row(
            "SELECT pack_uuid, pack_checksum FROM story_imports \
             WHERE story_id = ?1 AND source_family = ?2 \
             AND (?3 IS NULL OR source_device_identifier = ?3)",
            rusqlite::params![story_id, target.family.diagnostic_tag(), required_device],
            |row| {
                Ok(ImportedPack {
                    uuid: row.get(0)?,
                    checksum: row.get(1)?,
                    source: match target.family {
                        DeviceFamily::Lunii => AssemblySource::ImportedPack,
                        DeviceFamily::Flam => AssemblySource::FlamBackup,
                    },
                })
            },
        )
        .optional()
}
