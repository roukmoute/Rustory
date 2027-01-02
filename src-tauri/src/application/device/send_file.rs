//! Send a pack archive FILE to a connected device WITHOUT adding it to the
//! library — the story ends up on the device only.
//!
//! The library keeps a story as a row, its media and, for a pack archive,
//! the archive itself: twice the size of the pack on the computer. A pack
//! that is only meant for the device needs none of it. So the file is read
//! where it is and handed to the very engine that sends a library story
//! ([`send_archive_to_device`]):
//!
//! - the DOCUMENTED archive — a zip carrying `story.json` and its `assets/`
//!   — is sent straight from the picked file: nothing is written on the
//!   computer at all;
//! - any other archive that holds a pack — the same pack in a 7z, a device
//!   pack in the clear — is first written as the documented archive in the
//!   staging area of the archive store, sent from there, and that file is
//!   removed once the send settled, whatever its outcome
//!   ([`prepare_archive_for_send`]).
//!
//! No story, no retained archive, no media in the store, no record of the
//! send: the library is not touched. The engine still looks at what the
//! device holds before it writes, so the same file sent twice is written
//! once.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::application::import_export::{prepare_archive_for_send, ArchiveNotReadyToSend};
use crate::domain::shared::AppError;
use crate::infrastructure::device::{DeviceScanner, DeviceV3PackWriter};

use super::send::{
    check_send_target, send_archive_to_device, SendArchiveRequest, SendPhase, SendProgress,
    SentToDevice,
};

/// Share of the progress scale that writing the documented archive takes,
/// when one has to be written: the send's own scale then fills the rest.
const CONVERT_SHARE: u8 = 20;
/// Last percent a running send reports (100 is the settled outcome).
const PROGRESS_END: u8 = 99;

/// Input of [`send_archive_file_to_device`]. `device_identifier` is validated
/// at the IPC boundary; `archive_path` is a pointer to the picked file — it
/// carries no authority, the archive is analyzed from zero.
#[derive(Debug, Clone)]
pub struct SendArchiveFileRequest {
    pub device_identifier: String,
    pub archive_path: PathBuf,
}

/// A pack archive file that reached the device (or was found there).
#[derive(Debug, Clone)]
pub struct SentArchiveFile {
    pub sent: SentToDevice,
    /// The title of the story the archive holds — what names the pack in
    /// the device's list, since no library story does.
    pub title: String,
}

/// Send the pack archive at `request.archive_path` to the device, keeping
/// nothing of it in the library. See the module doc.
pub fn send_archive_file_to_device(
    scanner: &dyn DeviceScanner,
    writer: &dyn DeviceV3PackWriter,
    app_data_dir: &Path,
    request: &SendArchiveFileRequest,
    budget: Duration,
    on_progress: &dyn Fn(SendProgress),
) -> Result<SentArchiveFile, AppError> {
    // The device first: an archive to convert can take minutes, and a
    // device that is gone or does not receive packs is known before them.
    check_send_target(scanner, &request.device_identifier, budget)?;

    let ready = prepare_archive_for_send(app_data_dir, &request.archive_path, &|done, total| {
        if total > 0 {
            let pct = (done as f64 / total as f64 * f64::from(CONVERT_SHARE)).round() as u8;
            on_progress(SendProgress {
                percent: pct.min(CONVERT_SHARE),
                phase: SendPhase::Preparing,
            });
        }
    })
    .map_err(not_ready_error)?;

    // One scale: the share of the conversion is behind when there was one.
    let converted = ready.was_converted();
    let forward = |tick: SendProgress| {
        if !converted {
            on_progress(tick);
            return;
        }
        let span = f64::from(PROGRESS_END - CONVERT_SHARE);
        let pct =
            f64::from(CONVERT_SHARE) + f64::from(tick.percent) / f64::from(PROGRESS_END) * span;
        on_progress(SendProgress {
            percent: (pct.round() as u8).min(PROGRESS_END),
            phase: tick.phase,
        });
    };
    let sent = send_archive_to_device(
        scanner,
        writer,
        &SendArchiveRequest {
            device_identifier: request.device_identifier.clone(),
            archive_path: ready.archive_path.clone(),
            // A bare archive file: no library story behind it, so the
            // pack's own `story.json` title stands as is.
            story_title: None,
        },
        budget,
        &forward,
    )?;
    Ok(SentArchiveFile {
        sent,
        title: ready.title.clone(),
    })
    // `ready` goes here, on this path and on every refusal above: the
    // archive written for the send goes with it.
}

/// The send refusal for an archive that could not be readied.
fn not_ready_error(reason: ArchiveNotReadyToSend) -> AppError {
    let (cause, message, action) = match reason {
        ArchiveNotReadyToSend::InvalidPath => (
            "invalid_path",
            "Envoi impossible: l'emplacement de l'archive est invalide.",
            "Dépose à nouveau l'archive puis réessaie.",
        ),
        ArchiveNotReadyToSend::Missing => (
            "missing_file",
            "Envoi impossible: le fichier de l'archive est introuvable.",
            "Vérifie que le fichier est toujours à sa place puis dépose-le à nouveau.",
        ),
        ArchiveNotReadyToSend::Unreachable(_) => (
            "archive_name",
            "Envoi impossible: le nom de l'archive ne peut pas être utilisé par Rustory.",
            "Renomme l'archive (nom plus court, sans caractère spécial) puis dépose-la à nouveau.",
        ),
        ArchiveNotReadyToSend::NotAPack => (
            "not_a_pack",
            "Envoi impossible: cette archive ne contient pas une histoire que Rustory sait lire.",
            "Dépose une archive de pack (.zip, .7z ou .pk) puis réessaie.",
        ),
        ArchiveNotReadyToSend::Conversion => (
            "conversion",
            "Envoi impossible: l'archive n'a pas pu être préparée sur cet ordinateur.",
            "Vérifie l'espace libre de ton disque puis réessaie.",
        ),
    };
    AppError::device_write_failed(message, action)
        .with_details(serde_json::json!({ "source": "archive", "cause": cause }))
}
