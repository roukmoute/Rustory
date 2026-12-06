//! Structured-archive (pack archive) creation application service.
//!
//! The archive I/O shell around the pure domain analysis
//! (`analyze_structured_archive_components`) — phase for phase the folder
//! flow's shape. The DOCUMENTED archive is a zip carrying `story.json` and
//! its `assets/`: it is read here, entry by entry, as it always was. Any
//! other archive that holds a pack — the same pack in a 7z, or the files of
//! a device pack in the clear, in a zip or a 7z — is READ AS the documented
//! one ([`pack_archive`](super::pack_archive)): looked at in one bounded
//! pass for the analysis, and written as the documented archive when the
//! story is created, so that everything downstream (the extraction below,
//! the retention, the device send) keeps ONE format to read. A device pack
//! ciphered under the key every Lunii V1/V2 shares is deciphered under that
//! key and read as the same pack in the clear; one ciphered under a key
//! Rustory does not hold is refused with its reason.
//!
//! The phases:
//!
//! 1. [`analyze_structured_archive`] — bounded reads only, ZERO mutation
//!    and ZERO extraction: the descriptor entry (`story.json`) is read
//!    under its byte bound, each referenced media entry is probed by its
//!    16 header bytes straight from the archive. Every archive-STATE
//!    problem (unreadable zip, descriptor absent / oversize / malformed…)
//!    is a typed VERDICT; only transport crosses as an error.
//! 2. [`prepare_structured_archive_creation`] — RE-ANALYZES from zero,
//!    writes the documented archive first when the picked one is not it,
//!    extracts each retained entry into a bounded TEMPORARY directory
//!    (sober basenames only — validated before any path join), then hands
//!    the promotion / wiring / serialization to the SHARED tail
//!    ([`prepare_from_creatable`]); the provenance rides
//!    `source_format = 'structured-archive'`. The commit and the
//!    compensation are the folder flow's own, unchanged.
//!
//! Zip-bomb posture: entry-count ceiling, per-entry byte bounds enforced
//! on the bytes ACTUALLY read (`take(bound + 1)` — a lying header cannot
//! bypass them), and the shared total-bytes bound re-applied by the
//! promotion. Nothing is ever extracted at analysis time.
//!
//! One media bound, three steps: the probe, the extraction and the
//! promotion all apply [`MAX_ARCHIVE_MEDIA_BYTES`], so a media the analysis
//! retained is never refused further down for its size alone.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::domain::import::{
    analyze_structured_archive_components, archive_referenced_media, is_artifact_checksum,
    is_supported_folder_source_name, MediaProbe, RecognitionAspect, RecognitionFinding,
    StructuredFolderAnalysis, MAX_ARCHIVE_MEDIA_BYTES, MAX_ARCHIVE_TOTAL_MEDIA_BYTES,
    STRUCTURED_ARCHIVE_ASSETS_PREFIX, STRUCTURED_ARCHIVE_FORMAT_VERSION,
    STRUCTURED_ARCHIVE_STORY_JSON_NAME,
};
use crate::domain::shared::AppError;
use crate::domain::story::content_checksum_bytes;
use crate::infrastructure::db::DbHandle;
use crate::infrastructure::filesystem::{
    ensure_source_archive_store, sniff_media, WEB_MAX_MEDIA_BYTES,
};
use crate::ipc::dto::import_export::archive_import_report_dto;
use crate::ipc::dto::StoryCardDto;

use super::pack_archive::{open_picked_archive, ConvertedArchive, PickedArchive};
use super::structured_creation::{
    commit_structured_creation, compensate_structured_creation, folder_kind,
    prepare_from_creatable, CreationProvenance, MediaBounds, PrepareFailure, PreparedCreation,
};

// The archive media bound IS the widest ceiling of the node-media store, in
// both directions: a media this flow promotes must stay readable from the
// store (its read-back refuses anything larger), and a media the store
// holds must fit an archive as is. Moving one without the other breaks one
// of the two — refused at compile time.
const _: () = assert!(MAX_ARCHIVE_MEDIA_BYTES == WEB_MAX_MEDIA_BYTES as u64);

/// Hard ceiling on the descriptor bytes. A community descriptor is a few
/// hundred kB at the very worst; a bigger entry is refused as an
/// unreadable envelope (typed verdict).
pub const MAX_STORY_JSON_BYTES: u64 = 4 * 1024 * 1024;

/// Ceiling on the archive's ENTRY COUNT (anti-DoS: bounds every directory
/// walk before a single entry is read). Beyond it the envelope blocks.
pub const MAX_ARCHIVE_ENTRIES: usize = 32_768;

/// Bytes read by the media PROBE — the sniffer's longest magic-byte need.
const MEDIA_SNIFF_BYTES: usize = 16;

/// Import progress splits into MEASURABLE segments so a big pack never
/// looks frozen: extracting every retained media from the zip fills
/// 0 → [`EXTRACT_SEGMENT`] %, then promoting them (transcoding images /
/// copying audio into the store — the heavy step) fills up to
/// [`PROMOTE_SEGMENT_END`] %. 100 % is the committed terminal. An archive
/// that is first written as the documented one spends the head of the
/// extraction segment on that pass: 0 → [`CONVERT_SEGMENT`] %.
const CONVERT_SEGMENT: u8 = 20;
const EXTRACT_SEGMENT: u8 = 30;
const PROMOTE_SEGMENT_END: u8 = 99;

/// The verdict copy of a device pack whose tables are ciphered under a key
/// Rustory does not hold (frozen in
/// `product-language.md#Structured-archive recognition copy`): what the
/// archive is, what Rustory does not do with it, and the next gesture. A
/// pack ciphered under the key every Lunii V1/V2 shares is deciphered and
/// read, and never reaches this verdict.
pub const CIPHERED_PACK_MESSAGE: &str = "L'archive contient un pack chiffré, tel qu'un appareil le stocke. Rustory ne déchiffre pas ce type de pack : choisis une archive de pack en clair.";

/// The application-level outcome of analyzing a picked archive: the typed
/// domain verdict + the provenance facts the accept phase re-derives.
#[derive(Debug, Clone)]
pub struct ArchiveCreationOutcome {
    pub analysis: StructuredFolderAnalysis,
    /// The archive's basename — the only name that ever crosses to the
    /// provenance row (never an absolute path, PII).
    pub archive_name: String,
    /// SHA-256 of the descriptor bytes (the provenance fingerprint);
    /// `None` when the descriptor could not be read (envelope-blocked).
    pub descriptor_checksum: Option<String>,
}

/// Phase 1 — analyze the archive with bounded reads, ZERO mutation and
/// ZERO extraction. An archive whose NAME Rustory cannot carry as a
/// provenance source is an honest TRANSPORT refusal; every archive-STATE
/// problem is a typed verdict.
pub fn analyze_structured_archive(archive_path: &Path) -> Result<ArchiveCreationOutcome, AppError> {
    analyze_picked_archive(archive_path).map(|(outcome, _converted)| outcome)
}

/// [`analyze_structured_archive`] for ONE archive of a batch — several
/// archives picked, dropped or opened in one gesture, each analyzed on its
/// own. The same verdicts, under the transport discipline of a dropped
/// archive: an element that is not a regular file — before the analysis or
/// once it ran — is a READ failure, never a calm verdict about a file that
/// is not there.
pub fn analyze_structured_archive_at(
    archive_path: &Path,
) -> Result<ArchiveCreationOutcome, AppError> {
    let regular_file = |path: &Path| match std::fs::metadata(path) {
        Err(_) => Err(super::import::file_read_error("metadata")),
        Ok(meta) if !meta.is_file() => Err(super::import::file_read_error("not_regular_file")),
        Ok(_) => Ok(()),
    };
    regular_file(archive_path)?;
    let outcome = analyze_structured_archive(archive_path)?;
    regular_file(archive_path)?;
    Ok(outcome)
}

/// More archives were picked in one dialog than a batch holds: nothing is
/// analyzed. The refusal names the bound and the gesture left.
pub fn too_many_archives_error() -> AppError {
    AppError::import_failed(
        "Création impossible: Rustory importe au plus 100 archives de pack à la fois.",
        "Choisis moins d'archives puis recommence.",
    )
    .with_details(serde_json::json!({
        "source": "archive_batch",
        "stage": "too_many_archives",
        "max": super::drop_intent::MAX_ARCHIVE_BATCH_ITEMS,
    }))
}

/// [`analyze_structured_archive`], plus what it takes to write the
/// documented archive when the picked one is not it (`None` for the
/// documented archive itself, and for an archive that blocks).
fn analyze_picked_archive(
    archive_path: &Path,
) -> Result<(ArchiveCreationOutcome, Option<ConvertedArchive>), AppError> {
    let archive_name = archive_path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .ok_or_else(archive_name_unusable_error)?;
    if !is_supported_folder_source_name(&archive_name) {
        return Err(archive_name_unusable_error());
    }
    let fallback_title = archive_stem(&archive_name);
    let blocked = |analysis: StructuredFolderAnalysis, archive_name: String| {
        Ok((
            ArchiveCreationOutcome {
                analysis,
                archive_name,
                descriptor_checksum: None,
            },
            None,
        ))
    };

    match open_picked_archive(archive_path) {
        PickedArchive::Unreadable => {
            blocked(StructuredFolderAnalysis::envelope_blocked(), archive_name)
        }
        PickedArchive::CipheredPack => blocked(ciphered_pack_analysis(), archive_name),
        PickedArchive::Documented => {
            analyze_documented_archive(archive_path, archive_name, &fallback_title)
                .map(|outcome| (outcome, None))
        }
        PickedArchive::Converted(converted) => {
            // The same analysis over the same facts — the descriptor and a
            // probe per referenced media —, taken from the one pass that
            // looked at the archive.
            let descriptor_checksum = Some(content_checksum_bytes(&converted.story_json));
            let probes: BTreeMap<String, MediaProbe> =
                archive_referenced_media(&converted.story_json)
                    .into_iter()
                    .map(|(basename, _kind)| {
                        let probe = converted.probe(&basename);
                        (basename, probe)
                    })
                    .collect();
            let analysis = analyze_structured_archive_components(
                Some(&converted.story_json),
                &probes,
                Some(&fallback_title),
            );
            Ok((
                ArchiveCreationOutcome {
                    analysis,
                    archive_name,
                    descriptor_checksum,
                },
                Some(converted),
            ))
        }
    }
}

/// The verdict for a device pack whose tables are ciphered: the envelope
/// blocks, with the copy that says what the archive is.
fn ciphered_pack_analysis() -> StructuredFolderAnalysis {
    let mut analysis = StructuredFolderAnalysis::envelope_blocked();
    analysis.findings = vec![RecognitionFinding::blocking_with_message(
        RecognitionAspect::Envelope,
        CIPHERED_PACK_MESSAGE.to_string(),
    )];
    analysis
}

/// The analysis of the DOCUMENTED archive (a zip carrying `story.json` at
/// its root), read entry by entry straight from the zip.
fn analyze_documented_archive(
    archive_path: &Path,
    archive_name: String,
    fallback_title: &str,
) -> Result<ArchiveCreationOutcome, AppError> {
    let Some(mut archive) = open_archive_bounded(archive_path) else {
        return Ok(ArchiveCreationOutcome {
            analysis: StructuredFolderAnalysis::envelope_blocked(),
            archive_name,
            descriptor_checksum: None,
        });
    };

    let story_json = read_descriptor_bounded(&mut archive);
    let descriptor_checksum = story_json.as_deref().map(content_checksum_bytes);

    // Probe each DISTINCT sober referenced basename straight from the
    // archive's central directory — 16 header bytes per entry, no
    // extraction. A basename the domain never returned is never probed.
    let mut probes: BTreeMap<String, MediaProbe> = BTreeMap::new();
    if let Some(bytes) = story_json.as_deref() {
        for (basename, _kind) in archive_referenced_media(bytes) {
            let probe = probe_archive_entry(&mut archive, &basename);
            probes.insert(basename, probe);
        }
    }

    let analysis =
        analyze_structured_archive_components(story_json.as_deref(), &probes, Some(fallback_title));

    Ok(ArchiveCreationOutcome {
        analysis,
        archive_name,
        descriptor_checksum,
    })
}

/// Phase 2a — re-analyze from zero, extract the retained entries into a
/// bounded temporary directory, and hand the shared tail the promotion.
/// NO DB access at all (the command runs this BEFORE taking the DB lock).
pub fn prepare_structured_archive_creation(
    app_data_dir: &Path,
    archive_path: &Path,
    on_progress: &dyn Fn(u8),
) -> Result<PreparedCreation, PrepareFailure> {
    if !archive_path.is_absolute() {
        return Err(PrepareFailure::bare(invalid_archive_path_error()));
    }

    let (outcome, converted) =
        analyze_picked_archive(archive_path).map_err(PrepareFailure::bare)?;
    let Some(creatable) = outcome.analysis.creatable.clone() else {
        return Err(PrepareFailure::bare(revalidation_error()));
    };
    let Some(descriptor_checksum) = outcome.descriptor_checksum.clone() else {
        return Err(PrepareFailure::bare(revalidation_error()));
    };

    // Provenance re-validation BEFORE any write (defense in depth).
    if !is_supported_folder_source_name(&outcome.archive_name) {
        return Err(PrepareFailure::bare(invalid_provenance_error(
            "source_name",
        )));
    }
    if !is_artifact_checksum(&descriptor_checksum) {
        return Err(PrepareFailure::bare(invalid_provenance_error(
            "artifact_checksum",
        )));
    }

    // An archive that is not the documented one is first WRITTEN as it —
    // one pass over the picked archive, into the staging area of the store
    // that will retain it (the same volume, never the system's temporary
    // folder: a pack can weigh gigabytes). From here on the documented
    // archive is the only thing read, and the one retained at commit.
    let documented = match &converted {
        None => None,
        Some(converted) => {
            let (_, store_staging) =
                ensure_source_archive_store(app_data_dir).map_err(PrepareFailure::bare)?;
            let staging = tempfile::Builder::new()
                .prefix("documented-")
                .tempdir_in(&store_staging)
                .map_err(|_| PrepareFailure::bare(archive_read_error("staging_dir")))?;
            let path = staging.path().join("pack.zip");
            converted
                .write_documented_archive(archive_path, &path, &|done, total| {
                    if total > 0 {
                        let pct = (done as f32 / total as f32) * CONVERT_SEGMENT as f32;
                        on_progress((pct.round() as u8).min(CONVERT_SEGMENT));
                    }
                })
                .map_err(|_| PrepareFailure::bare(archive_read_error("conversion")))?;
            Some((staging, path))
        }
    };
    let reading_path = documented
        .as_ref()
        .map_or(archive_path, |(_, path)| path.as_path());
    // Where the extraction starts on the progress scale.
    let extract_from = if documented.is_some() {
        CONVERT_SEGMENT
    } else {
        0
    };

    // Bounded extraction of every DISTINCT retained basename into a
    // temporary directory: the promotion then reads REGULAR files exactly
    // like the folder flow. Basenames are sober by construction (the
    // domain never retains a non-sober one), so the join cannot traverse.
    let staging =
        tempfile::tempdir().map_err(|_| PrepareFailure::bare(archive_read_error("staging_dir")))?;
    let Some(mut archive) = open_archive_bounded(reading_path) else {
        return Err(PrepareFailure::bare(revalidation_error()));
    };
    let total_media = creatable
        .retained_media
        .iter()
        .map(|m| m.basename.as_str())
        .collect::<std::collections::BTreeSet<_>>()
        .len();
    let mut extracted: std::collections::BTreeSet<&str> = std::collections::BTreeSet::new();
    for retained in &creatable.retained_media {
        if !extracted.insert(retained.basename.as_str()) {
            continue;
        }
        let bytes = read_entry_bounded(&mut archive, &retained.basename, MAX_ARCHIVE_MEDIA_BYTES)
            .ok_or_else(|| PrepareFailure::bare(archive_read_error("entry_read")))?;
        std::fs::write(staging.path().join(&retained.basename), bytes)
            .map_err(|_| PrepareFailure::bare(archive_read_error("staging_write")))?;
        if total_media > 0 {
            let span = (EXTRACT_SEGMENT - extract_from) as f32;
            let pct = extract_from as f32 + (extracted.len() as f32 / total_media as f32) * span;
            on_progress((pct.round() as u8).min(EXTRACT_SEGMENT));
        }
    }
    drop(archive);

    let prepared = prepare_from_creatable(
        app_data_dir,
        staging.path(),
        &creatable,
        CreationProvenance {
            source_format: "structured-archive",
            source_format_version: STRUCTURED_ARCHIVE_FORMAT_VERSION,
            source_name: outcome.archive_name,
            artifact_checksum: descriptor_checksum,
            state: outcome.analysis.state,
            findings: outcome.analysis.findings,
            import_report: archive_import_report_dto,
        },
        // The archive's own bounds — the very ones the probe and the
        // extraction above applied.
        MediaBounds {
            per_media: MAX_ARCHIVE_MEDIA_BYTES,
            total: MAX_ARCHIVE_TOTAL_MEDIA_BYTES,
        },
        // Promotion (transcoding / copying) rides the [EXTRACT_SEGMENT, 99] tail.
        &|done, total| {
            if total > 0 {
                let span = (PROMOTE_SEGMENT_END - EXTRACT_SEGMENT) as f32;
                let pct = EXTRACT_SEGMENT as f32 + (done as f32 / total as f32) * span;
                on_progress((pct.round() as u8).min(PROMOTE_SEGMENT_END));
            }
        },
    )?;
    // Retain the pack archive at commit: it carries the device-format
    // `story.json` + assets the V3 send engine needs, which the canonical
    // import above discards. This is what lets "Envoyer vers la Lunii" send
    // this story to a Lunii V3 without re-picking the file. The ORIGINAL
    // `.zip` when it is the documented archive; else the documented archive
    // written from it above, whose staging folder lives until the commit.
    Ok(match documented {
        None => prepared.with_retained_source_archive(archive_path),
        Some((documented_staging, path)) => {
            prepared.with_documented_source_archive(documented_staging, path)
        }
    })
    // `staging` drops here — the promotion copied what it needed into the
    // content-addressed store.
}

/// A picked archive made ready to be SENT to a device without entering the
/// library: the documented archive the send engine reads, and the title its
/// story would bear.
///
/// Nothing of it lands in the library — no story, no retained archive, no
/// media in the store. The documented archive is the picked file itself
/// when it is one; otherwise it is WRITTEN from it, in the staging area of
/// the archive store, and removed with this value: it lives exactly as long
/// as the send that reads it (and the boot sweep reclaims it after a crash).
#[derive(Debug)]
pub struct ArchiveReadyToSend {
    /// The documented archive to read.
    pub archive_path: PathBuf,
    /// The title of the story this archive holds — the one a creation from
    /// it would give the story.
    pub title: String,
    /// The folder of the archive written for the send, removed on drop.
    /// `None` when the picked archive is read as it is.
    written: Option<tempfile::TempDir>,
}

impl ArchiveReadyToSend {
    /// Whether a documented archive had to be written from the picked one.
    pub fn was_converted(&self) -> bool {
        self.written.is_some()
    }
}

/// Why a picked archive cannot be readied for a send.
#[derive(Debug)]
pub enum ArchiveNotReadyToSend {
    /// The pointer is not an absolute path.
    InvalidPath,
    /// The file is no longer where it was picked (moved, deleted, its disk
    /// unplugged) — or can no longer be looked at.
    Missing,
    /// The archive could not be reached at all — the refusal the analysis
    /// itself words (a name Rustory cannot carry, a file that is gone).
    Unreachable(AppError),
    /// The archive holds no pack Rustory reads (its analysis blocks).
    NotAPack,
    /// The documented archive could not be written on this computer.
    Conversion,
}

/// Ready a picked archive for a send that keeps NOTHING in the library:
/// analyze it from zero (the wire path is a pointer, never an authority),
/// and write the documented archive when the picked one is not it — a 7z, a
/// device pack in the clear. `on_converted(done, total)` follows that
/// write; it is never called for an archive read as it is.
pub fn prepare_archive_for_send(
    app_data_dir: &Path,
    archive_path: &Path,
    on_converted: &dyn Fn(u64, u64),
) -> Result<ArchiveReadyToSend, ArchiveNotReadyToSend> {
    if !archive_path.is_absolute() {
        return Err(ArchiveNotReadyToSend::InvalidPath);
    }
    // The file was looked at when it was picked; in a batch its turn can
    // come much later. A file that is gone is said to be gone — the
    // analysis would only say it holds no pack.
    if std::fs::metadata(archive_path).is_err() {
        return Err(ArchiveNotReadyToSend::Missing);
    }
    let (outcome, converted) =
        analyze_picked_archive(archive_path).map_err(ArchiveNotReadyToSend::Unreachable)?;
    let Some(creatable) = outcome.analysis.creatable.as_ref() else {
        // Gone while it was being looked at: still a file that is gone.
        if std::fs::metadata(archive_path).is_err() {
            return Err(ArchiveNotReadyToSend::Missing);
        }
        return Err(ArchiveNotReadyToSend::NotAPack);
    };
    let title = creatable.title.clone();
    let Some(converted) = converted else {
        return Ok(ArchiveReadyToSend {
            archive_path: archive_path.to_path_buf(),
            title,
            written: None,
        });
    };
    // Written beside the retained archives, never in the system's temporary
    // folder: a pack can weigh gigabytes.
    let (_, store_staging) =
        ensure_source_archive_store(app_data_dir).map_err(|_| ArchiveNotReadyToSend::Conversion)?;
    let staging = tempfile::Builder::new()
        .prefix("send-")
        .tempdir_in(&store_staging)
        .map_err(|_| ArchiveNotReadyToSend::Conversion)?;
    let path = staging.path().join("pack.zip");
    converted
        .write_documented_archive(archive_path, &path, on_converted)
        .map_err(|_| ArchiveNotReadyToSend::Conversion)?;
    Ok(ArchiveReadyToSend {
        archive_path: path,
        title,
        written: Some(staging),
    })
}

/// Convenience: prepare + commit under the SAME borrowed handle (tests and
/// single-threaded callers). The IPC command does NOT use this — it runs
/// the prepare before taking the DB lock and only locks for the commit.
pub fn accept_structured_archive_creation(
    db: &mut DbHandle,
    app_data_dir: &Path,
    archive_path: &Path,
) -> Result<StoryCardDto, AppError> {
    match prepare_structured_archive_creation(app_data_dir, archive_path, &|_| {}) {
        Ok(prepared) => commit_structured_creation(db, app_data_dir, prepared),
        Err(failure) => {
            compensate_structured_creation(db, app_data_dir, &failure.promoted);
            Err(failure.error)
        }
    }
}

/// Open the archive read-only with the flow's file discipline: the path
/// must be a REGULAR file (a symlink or any special file is refused
/// unread), the zip directory must parse, and the entry count must sit
/// under the anti-DoS ceiling. `None` = an archive-STATE problem (the
/// envelope blocks); I/O transport failures land there too — the verdict
/// stays honest ("this archive could not be read").
fn open_archive_bounded(path: &Path) -> Option<zip::ZipArchive<std::fs::File>> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    // TOCTOU re-check on the OPENED handle: what we hold is what we probed.
    let opened = file.metadata().ok()?;
    if !opened.is_file() {
        return None;
    }
    let archive = zip::ZipArchive::new(file).ok()?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return None;
    }
    Some(archive)
}

/// Read the descriptor entry under its byte bound. `None` = absent,
/// oversize (declared OR actual — `take(bound + 1)` catches a lying
/// header) or unreadable: the envelope blocks.
fn read_descriptor_bounded(archive: &mut zip::ZipArchive<std::fs::File>) -> Option<Vec<u8>> {
    read_entry_bounded(
        archive,
        STRUCTURED_ARCHIVE_STORY_JSON_NAME,
        MAX_STORY_JSON_BYTES,
    )
}

/// Read ONE entry by its canonical names (`assets/<basename>` first — the
/// documented layout —, bare `<basename>` as the hand-made-zip fallback),
/// bounded by `max_bytes` on the bytes ACTUALLY read.
fn read_entry_bounded(
    archive: &mut zip::ZipArchive<std::fs::File>,
    basename: &str,
    max_bytes: u64,
) -> Option<Vec<u8>> {
    let prefixed = format!("{STRUCTURED_ARCHIVE_ASSETS_PREFIX}{basename}");
    let name = if archive.by_name(&prefixed).is_ok() {
        prefixed
    } else if archive.by_name(basename).is_ok() {
        basename.to_string()
    } else {
        return None;
    };
    let entry = archive.by_name(&name).ok()?;
    if entry.size() > max_bytes {
        return None;
    }
    let mut bytes = Vec::new();
    entry.take(max_bytes + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > max_bytes {
        return None;
    }
    Some(bytes)
}

/// Probe one referenced basename straight from the archive: presence,
/// declared size bound, magic-byte sniff on the first header bytes. An
/// entry over [`MAX_ARCHIVE_MEDIA_BYTES`] is PRESENT and named for what
/// keeps it out — its size ([`MediaProbe::Oversize`]) —, never reported
/// absent nor merely "unusable". Its header is sniffed all the same (the
/// first bytes only — the entry is never extracted), so a media both too
/// large and of an unknown format is reported for both.
fn probe_archive_entry(archive: &mut zip::ZipArchive<std::fs::File>, basename: &str) -> MediaProbe {
    let prefixed = format!("{STRUCTURED_ARCHIVE_ASSETS_PREFIX}{basename}");
    let name = if archive.by_name(&prefixed).is_ok() {
        prefixed
    } else if archive.by_name(basename).is_ok() {
        basename.to_string()
    } else {
        return MediaProbe::Absent;
    };
    let Ok(entry) = archive.by_name(&name) else {
        return MediaProbe::Absent;
    };
    let byte_size = entry.size();
    let mut header = Vec::with_capacity(MEDIA_SNIFF_BYTES);
    let kind = match entry
        .take(MEDIA_SNIFF_BYTES as u64)
        .read_to_end(&mut header)
    {
        Ok(_) => sniff_media(&header).map(|sniffed| folder_kind(sniffed.kind)),
        Err(_) => None,
    };
    if byte_size > MAX_ARCHIVE_MEDIA_BYTES {
        return MediaProbe::Oversize { kind };
    }
    match kind {
        Some(kind) => MediaProbe::Usable { kind, byte_size },
        None => MediaProbe::Unusable,
    }
}

/// The extensions a pack archive is picked under, longest first: the zip
/// and the 7z containers, and the `.pk` (`.plain.pk`) the tools that export
/// a device pack in the clear name their zip with.
pub(crate) const PACK_ARCHIVE_SUFFIXES: [&str; 4] = [".plain.pk", ".zip", ".7z", ".pk"];

/// The archive's stem — its sober basename minus ONE trailing archive
/// extension (any ASCII case): the honest fallback title of a pack that
/// carries none. A suffix is ASCII, so cutting it off the end of the name
/// cannot split a character.
fn archive_stem(archive_name: &str) -> String {
    let folded = archive_name.to_ascii_lowercase();
    PACK_ARCHIVE_SUFFIXES
        .iter()
        .find(|suffix| folded.ends_with(*suffix) && archive_name.len() > suffix.len())
        .map_or_else(
            || archive_name.to_string(),
            |suffix| archive_name[..archive_name.len() - suffix.len()].to_string(),
        )
}

fn archive_name_unusable_error() -> AppError {
    AppError::import_failed(
        "Création impossible: le nom de l'archive choisie ne peut pas être utilisé par Rustory.",
        "Renomme l'archive (nom plus court, sans caractère spécial) puis relance l'analyse.",
    )
    .with_details(serde_json::json!({
        "source": "file_read",
        "stage": "archive_name",
    }))
}

fn invalid_archive_path_error() -> AppError {
    AppError::import_failed(
        "Création impossible: l'emplacement de l'archive est invalide.",
        "Relance l'analyse de l'archive puis réessaie.",
    )
    .with_details(serde_json::json!({
        "source": "file_read",
        "stage": "invalid_path",
    }))
}

fn revalidation_error() -> AppError {
    AppError::import_failed(
        "Création impossible: l'archive n'a pas pu être revalidée.",
        "Le contenu de l'archive a peut-être changé. Relance l'analyse puis réessaie.",
    )
    .with_details(serde_json::json!({ "source": "other", "cause": "revalidation" }))
}

fn invalid_provenance_error(field: &'static str) -> AppError {
    AppError::import_failed(
        "Création impossible: informations de provenance invalides.",
        "Relance l'analyse de l'archive puis réessaie.",
    )
    .with_details(serde_json::json!({
        "source": "other",
        "cause": "invalid_provenance",
        "field": field,
    }))
}

fn archive_read_error(stage: &'static str) -> AppError {
    AppError::import_failed(
        "Création impossible: un fichier de l'archive n'a pas pu être lu.",
        "Vérifie le contenu de l'archive puis réessaie.",
    )
    .with_details(serde_json::json!({
        "source": "file_read",
        "stage": stage,
    }))
}

#[cfg(test)]
pub(crate) mod test_support {
    //! Pack archives whose media are sized to the byte — shared by the tests
    //! of every flow that reads an archive media under the per-media bound
    //! (creation, device send, archive export).

    use std::io::Write;
    use std::path::Path;

    /// First frame header of a device-ready sound (MPEG-1 Layer III,
    /// 44 100 Hz, mono): the signature every reader of these tests sniffs.
    pub const DEVICE_SOUND_HEADER: [u8; 4] = [0xFF, 0xFB, 0x90, 0xC0];

    /// Write a pack archive at `path`: `descriptor` as `story.json` when
    /// given, then one `assets/<name>` sound of EXACTLY `byte_size` bytes per
    /// `sounds` entry — a device-sound header followed by zeros, deflated, so
    /// a sound at the per-media bound costs a few hundred kilobytes on disk
    /// (the very shape a per-media bound exists for). Streamed in chunks:
    /// the writer never holds a whole sound.
    pub fn write_pack_archive(path: &Path, descriptor: Option<&str>, sounds: &[(&str, u64)]) {
        let assets: Vec<(&str, &[u8], u64)> = sounds
            .iter()
            .map(|(name, byte_size)| (*name, DEVICE_SOUND_HEADER.as_slice(), *byte_size))
            .collect();
        write_pack_archive_with_assets(path, descriptor, &assets);
    }

    /// The same harness for ANY asset: each `(name, header, byte_size)` entry
    /// is written as `assets/<name>`, EXACTLY `byte_size` bytes long — its
    /// `header` (what a reader sniffs) followed by zeros.
    pub fn write_pack_archive_with_assets(
        path: &Path,
        descriptor: Option<&str>,
        assets: &[(&str, &[u8], u64)],
    ) {
        let file = std::fs::File::create(path).expect("create pack archive");
        let mut writer = zip::ZipWriter::new(file);
        write_descriptor(&mut writer, descriptor);
        for (name, header, byte_size) in assets {
            write_sized_asset(&mut writer, name, header, *byte_size);
        }
        writer.finish().expect("finish pack archive");
    }

    /// Write a pack archive whose `names.len()` sounds each weigh EXACTLY
    /// `byte_size` bytes. The first one is deflated; every other one is a
    /// raw copy of its compressed bytes under its own name — so a pack whose
    /// sounds add up to tens of gigabytes costs ONE compression and a few
    /// megabytes on disk, while every entry declares its full size.
    pub fn write_pack_archive_of_identical_sounds(
        path: &Path,
        descriptor: &str,
        names: &[String],
        byte_size: u64,
    ) {
        // `deep_copy_file` reads the archive back: the handle is read-write.
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)
            .expect("create pack archive");
        let mut writer = zip::ZipWriter::new(file);
        write_descriptor(&mut writer, Some(descriptor));
        let Some((first, others)) = names.split_first() else {
            writer.finish().expect("finish pack archive");
            return;
        };
        write_sized_asset(&mut writer, first, &DEVICE_SOUND_HEADER, byte_size);
        for name in others {
            writer
                .deep_copy_file(&format!("assets/{first}"), &format!("assets/{name}"))
                .expect("copy the sound entry");
        }
        writer.finish().expect("finish pack archive");
    }

    fn deflated() -> zip::write::SimpleFileOptions {
        zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
    }

    fn write_descriptor<W: Write + std::io::Seek>(
        writer: &mut zip::ZipWriter<W>,
        descriptor: Option<&str>,
    ) {
        if let Some(descriptor) = descriptor {
            writer
                .start_file("story.json", deflated())
                .expect("descriptor entry");
            writer
                .write_all(descriptor.as_bytes())
                .expect("descriptor bytes");
        }
    }

    fn write_sized_asset<W: Write + std::io::Seek>(
        writer: &mut zip::ZipWriter<W>,
        name: &str,
        header: &[u8],
        byte_size: u64,
    ) {
        writer
            .start_file(format!("assets/{name}"), deflated())
            .expect("asset entry");
        writer.write_all(header).expect("asset header");
        let mut remaining = byte_size
            .checked_sub(header.len() as u64)
            .expect("an asset holds at least its header");
        let filler = vec![0u8; 1024 * 1024];
        while remaining > 0 {
            let chunk = remaining.min(filler.len() as u64) as usize;
            writer.write_all(&filler[..chunk]).expect("asset filler");
            remaining -= chunk as u64;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::write_pack_archive;
    use super::*;
    use crate::domain::import::{
        ImportState, RecognitionAspect, RecognitionCategory, RecognitionQuality,
    };
    use crate::infrastructure::db;
    use crate::ipc::dto::import_export::{
        archive_import_findings_from_summary, ArchiveCreationAnalysisDto, ImportAspectDto,
        ImportCategoryDto, ImportFindingDto, ImportQualityDto, ImportStateDto,
    };
    use std::io::Write;

    const CLEAN_STORY_JSON: &str = r#"{
        "format": "v1",
        "version": 2,
        "title": "Le pack du smoke",
        "stageNodes": [
            {
                "uuid": "stage-1",
                "squareOne": true,
                "name": "Départ",
                "image": "cover.png",
                "audio": "intro.mp3",
                "okTransition": { "actionNode": "action-1", "optionIndex": 0 },
                "controlSettings": { "wheel": true, "ok": true, "home": false, "pause": false, "autoplay": false }
            },
            {
                "uuid": "stage-2",
                "name": "Suite",
                "image": null,
                "audio": null,
                "okTransition": null,
                "controlSettings": {}
            }
        ],
        "actionNodes": [ { "id": "action-1", "options": ["stage-2"] } ]
    }"#;

    // Audio is stored verbatim (not decoded), so a magic-only fixture is fine.
    const MP3_BYTES: &[u8] = &[b'I', b'D', b'3', 4, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4];
    // GIF: a format Rustory does NOT support — used to prove discarding still
    // works now that BMP is recognized.
    const GIF_BYTES: &[u8] = b"GIF89a\x01\x00\x01\x00\x00\x00\x00";

    // REAL, decodable images (the store transcodes images, so magic-only
    // bytes are refused). A 4:3 source so the transcode keeps 320×240.
    fn real_image(fmt: image::ImageFormat) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(64, 48, image::Rgba([12, 34, 56, 255]));
        let mut out = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut std::io::Cursor::new(&mut out), fmt)
            .expect("encode");
        out
    }
    fn png_bytes() -> Vec<u8> {
        real_image(image::ImageFormat::Png)
    }
    fn bmp_bytes() -> Vec<u8> {
        real_image(image::ImageFormat::Bmp)
    }

    fn write_zip(path: &std::path::Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).expect("create zip");
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in entries {
            writer.start_file(name.to_string(), options).expect("entry");
            writer.write_all(bytes).expect("bytes");
        }
        writer.finish().expect("finish zip");
    }

    fn fresh_db() -> DbHandle {
        let mut handle = db::open_in_memory().expect("open in-memory db");
        db::run_migrations(&mut handle).expect("migrate");
        handle
    }

    #[test]
    fn accepts_a_clean_pack_end_to_end() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("Mon pack.zip");
        write_zip(
            &zip_path,
            &[
                ("story.json", CLEAN_STORY_JSON.as_bytes()),
                ("assets/cover.png", &png_bytes()),
                ("assets/intro.mp3", MP3_BYTES),
            ],
        );

        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("accept");
        assert_eq!(card.title, "Le pack du smoke");

        // Canonical row + wired structure.
        let (title, structure_json): (String, String) = handle
            .conn()
            .query_row(
                "SELECT title, structure_json FROM stories WHERE id = ?1",
                rusqlite::params![&card.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("story row");
        assert_eq!(title, "Le pack du smoke");
        let structure: serde_json::Value =
            serde_json::from_str(&structure_json).expect("structure json");
        assert_eq!(structure["startNodeId"], "stage-1");
        assert_eq!(structure["nodes"].as_array().expect("nodes").len(), 2);
        assert!(structure["nodes"][0]["imageAssetId"].is_string());
        assert!(structure["nodes"][0]["audioAssetId"].is_string());
        assert_eq!(structure["nodes"][0]["options"][0]["target"], "stage-2");

        // Provenance row carries the archive identity.
        let (source_format, source_name): (String, String) = handle
            .conn()
            .query_row(
                "SELECT source_format, source_name FROM story_local_imports WHERE story_id = ?1",
                rusqlite::params![&card.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("provenance row");
        assert_eq!(source_format, "structured-archive");
        assert_eq!(source_name, "Mon pack.zip");

        // Two promoted media rows, files present in the store.
        let asset_count: i64 = handle
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM assets WHERE story_id = ?1",
                rusqlite::params![&card.id],
                |r| r.get(0),
            )
            .expect("assets count");
        assert_eq!(asset_count, 2);
    }

    #[test]
    fn accept_retains_the_source_archive_and_marks_the_story_v3_sendable() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("Mon pack.zip");
        let entries: &[(&str, &[u8])] = &[
            ("story.json", CLEAN_STORY_JSON.as_bytes()),
            ("assets/cover.png", &png_bytes()),
            ("assets/intro.mp3", MP3_BYTES),
        ];
        write_zip(&zip_path, entries);
        let source_bytes = std::fs::read(&zip_path).expect("read source zip");

        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("accept");

        // The card returned right after import already reports V3-sendable.
        assert!(
            card.sendable,
            "a structured-archive import must be V3-sendable"
        );

        // The provenance flag is persisted.
        let retained: i64 = handle
            .conn()
            .query_row(
                "SELECT source_archive_retained FROM story_local_imports WHERE story_id = ?1",
                rusqlite::params![&card.id],
                |r| r.get(0),
            )
            .expect("provenance row");
        assert_eq!(retained, 1);

        // The source `.zip` is retained VERBATIM at the by-convention path —
        // exactly what the V3 send engine will re-read (no picker).
        let retained_path =
            crate::infrastructure::filesystem::resolve_source_archive_path(&app_data_dir, &card.id);
        assert!(retained_path.is_file(), "the source archive must be kept");
        assert_eq!(
            std::fs::read(&retained_path).expect("read retained"),
            source_bytes,
            "the retained archive must be byte-identical to the source"
        );
    }

    #[test]
    fn the_created_card_words_its_report_with_the_archive_copy() {
        // A pack without a title falls back to the archive stem: an
        // ambiguity, so the created card carries a report — worded for an
        // archive (its descriptor), exactly like the review before it and
        // the durable report after it. Never the folder copy (a manifest).
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("Histoire du soir.zip");
        let story = r#"{
            "stageNodes": [
                { "uuid": "s1", "squareOne": true, "image": null, "audio": null,
                  "okTransition": null, "controlSettings": {} }
            ],
            "actionNodes": []
        }"#;
        write_zip(&zip_path, &[("story.json", story.as_bytes())]);

        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("accept");
        let report = card.import_report.expect("an ambiguity carries a report");
        let message_of = |aspect: crate::ipc::dto::ImportAspectDto| {
            report
                .iter()
                .find(|finding| finding.aspect == aspect)
                .expect("a finding for the aspect")
                .message
                .clone()
        };
        assert_eq!(
            message_of(crate::ipc::dto::ImportAspectDto::Envelope),
            "Le pack de l'archive est présent et lisible."
        );
        assert_eq!(
            message_of(crate::ipc::dto::ImportAspectDto::Title),
            "Le titre a été complété ou normalisé à la création (titre absent du pack ou espaces ajustés)."
        );
        assert_eq!(
            message_of(crate::ipc::dto::ImportAspectDto::Media),
            "Tous les fichiers audio et image référencés par le pack sont présents dans l'archive et reconnus."
        );
        assert!(
            report.iter().all(|finding| {
                !finding.message.contains("manifest") && !finding.message.contains("dossier")
            }),
            "an archive has no manifest and is not a folder: {report:?}"
        );
    }

    #[test]
    fn a_media_absent_from_the_archive_is_worded_for_an_archive_from_the_review_to_the_card() {
        // The pack references a cover its archive does not carry: the review,
        // the card returned at creation and the summary the library re-reads
        // after a restart all say so in the archive's words — never the
        // folder's.
        const MISSING: &str = "Certains fichiers audio ou image référencés par le pack sont introuvables dans l'archive. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.";
        fn media_line(report: &[ImportFindingDto]) -> (ImportCategoryDto, &str) {
            let finding = report
                .iter()
                .find(|finding| finding.aspect == ImportAspectDto::Media)
                .expect("a media finding");
            (finding.category, finding.message.as_str())
        }
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("sans-couverture.zip");
        write_zip(
            &zip_path,
            &[
                ("story.json", CLEAN_STORY_JSON.as_bytes()),
                ("assets/intro.mp3", MP3_BYTES),
            ],
        );

        // The review, as the command serializes it.
        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        let ArchiveCreationAnalysisDto::Analyzed {
            state,
            findings,
            creatable_summary,
            ..
        } = ArchiveCreationAnalysisDto::analyzed(
            &outcome.analysis,
            outcome.archive_name.clone(),
            zip_path.to_string_lossy().into_owned(),
        )
        else {
            unreachable!("an analysis always maps to the analyzed verdict");
        };
        assert_eq!(state, ImportStateDto::Partial);
        assert_eq!(media_line(&findings), (ImportCategoryDto::Missing, MISSING));
        assert_eq!(
            creatable_summary.expect("creatable").discarded_media,
            vec!["cover.png".to_string()]
        );

        // The card returned at creation.
        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("the story is created without the missing cover");
        assert_eq!(card.import_state, Some(ImportStateDto::Partial));
        let report = card
            .import_report
            .expect("a pending review carries a report");
        assert_eq!(media_line(&report), (ImportCategoryDto::Missing, MISSING));
        assert!(
            report
                .iter()
                .all(|finding| !finding.message.contains("dossier")),
            "an archive is not a folder: {report:?}"
        );

        // The durable summary: codes only, re-worded at read time.
        let summary: String = handle
            .conn()
            .query_row(
                "SELECT findings_summary FROM story_local_imports WHERE story_id = ?1",
                rusqlite::params![&card.id],
                |row| row.get(0),
            )
            .expect("findings summary");
        assert!(summary.contains(r#"{"aspect":"media","category":"missing"}"#));
        assert_eq!(archive_import_findings_from_summary(&summary), report);
    }

    #[test]
    fn analyze_discards_unsupported_media_and_stays_creatable() {
        let dir = tempfile::tempdir().expect("tempdir");
        let zip_path = dir.path().join("gif-pack.zip");
        // A GIF cover: a format Rustory does not support → discarded, but the
        // pack stays creatable (the audio is retained).
        let story = CLEAN_STORY_JSON.replace("cover.png", "cover.gif");
        write_zip(
            &zip_path,
            &[
                ("story.json", story.as_bytes()),
                ("assets/cover.gif", GIF_BYTES),
                ("assets/intro.mp3", MP3_BYTES),
            ],
        );

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        assert_eq!(
            outcome.analysis.discarded_media,
            vec!["cover.gif".to_string()]
        );
        let creatable = outcome.analysis.creatable.expect("creatable");
        assert_eq!(creatable.retained_media.len(), 1);
    }

    #[test]
    fn accepts_a_pack_with_bmp_images_transcoding_them_to_png() {
        // Community packs store illustrations as BMP: they must be RETAINED
        // (recognized) and transcoded to PNG on store, not discarded.
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("bmp-pack.zip");
        let story = CLEAN_STORY_JSON.replace("cover.png", "cover.bmp");
        write_zip(
            &zip_path,
            &[
                ("story.json", story.as_bytes()),
                ("assets/cover.bmp", &bmp_bytes()),
                ("assets/intro.mp3", MP3_BYTES),
            ],
        );

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        assert!(
            outcome.analysis.discarded_media.is_empty(),
            "a BMP image is recognized, not discarded"
        );

        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("accept");
        // The BMP image asset was stored — transcoded to png.
        let format: String = handle
            .conn()
            .query_row(
                "SELECT media_format FROM assets WHERE story_id = ?1 AND media_type = 'image'",
                rusqlite::params![&card.id],
                |r| r.get(0),
            )
            .expect("image asset row");
        assert_eq!(format, "png", "bmp source stored as png");
    }

    #[test]
    fn a_zip_without_story_json_blocks_and_never_creates() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("vide.zip");
        write_zip(&zip_path, &[("lisez-moi.txt", b"pas un pack")]);

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        assert!(outcome.analysis.creatable.is_none());
        assert!(outcome.descriptor_checksum.is_none());

        let mut handle = fresh_db();
        let err = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect_err("blocked pack must refuse acceptance");
        assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);
        let count: i64 = handle
            .conn()
            .query_row("SELECT COUNT(*) FROM stories", [], |r| r.get(0))
            .expect("count");
        assert_eq!(count, 0);
    }

    #[test]
    fn a_non_zip_file_is_an_envelope_block_not_a_transport_error() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("pas-une-archive.zip");
        std::fs::write(&path, b"contenu quelconque").expect("write");
        let outcome = analyze_structured_archive(&path).expect("analyze");
        assert!(outcome.analysis.creatable.is_none());
        assert!(outcome.descriptor_checksum.is_none());
    }

    #[test]
    fn a_lying_descriptor_declaring_a_small_size_is_still_bounded() {
        // The declared entry size is what `size()` reports; the read is
        // bounded on ACTUAL bytes. A descriptor entry larger than the
        // ceiling is refused as an envelope block.
        let dir = tempfile::tempdir().expect("tempdir");
        let zip_path = dir.path().join("gros.zip");
        let big = vec![b' '; (MAX_STORY_JSON_BYTES + 10) as usize];
        write_zip(&zip_path, &[("story.json", &big)]);
        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        assert!(outcome.analysis.creatable.is_none());
    }

    /// A two-stage pack: the entry stage plays `limite.mp3`, the second one
    /// `trop.mp3`.
    const TWO_SOUNDS_STORY_JSON: &str = r#"{
        "format": "v1",
        "version": 1,
        "title": "Deux longs sons",
        "stageNodes": [
            {
                "uuid": "stage-1",
                "squareOne": true,
                "name": "Premier",
                "image": null,
                "audio": "limite.mp3",
                "okTransition": { "actionNode": "action-1", "optionIndex": 0 },
                "controlSettings": { "wheel": true, "ok": true, "home": false, "pause": false, "autoplay": false }
            },
            {
                "uuid": "stage-2",
                "name": "Second",
                "image": null,
                "audio": "trop.mp3",
                "okTransition": null,
                "controlSettings": {}
            }
        ],
        "actionNodes": [ { "id": "action-1", "options": ["stage-2"] } ]
    }"#;

    #[test]
    fn a_media_of_exactly_the_archive_bound_is_created_and_one_byte_more_is_discarded() {
        // The bound is inclusive, and the probe, the extraction and the
        // promotion all apply the same one: the sound of exactly
        // MAX_ARCHIVE_MEDIA_BYTES goes all the way to the store. The sound
        // one byte larger is PRESENT but too large: discarded, flagged as a
        // SIZE ambiguity (never as a missing file, never as an unreadable
        // one), and the story is created without it.
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("longs-sons.zip");
        write_pack_archive(
            &zip_path,
            Some(TWO_SOUNDS_STORY_JSON),
            &[
                ("limite.mp3", MAX_ARCHIVE_MEDIA_BYTES),
                ("trop.mp3", MAX_ARCHIVE_MEDIA_BYTES + 1),
            ],
        );

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        assert_eq!(
            outcome.analysis.discarded_media,
            vec!["trop.mp3".to_string()]
        );
        let category_of = |aspect: RecognitionAspect| {
            outcome
                .analysis
                .findings
                .iter()
                .find(|finding| finding.aspect == aspect)
                .expect("a finding for the aspect")
                .category
        };
        assert_eq!(
            category_of(RecognitionAspect::MediaSize),
            RecognitionCategory::Ambiguous,
            "a media that is there but too large is named for its size"
        );
        assert_eq!(
            category_of(RecognitionAspect::Media),
            RecognitionCategory::Recognized,
            "it is neither missing nor of an unknown format"
        );
        assert_eq!(outcome.analysis.state, ImportState::NeedsReview);
        let creatable = outcome.analysis.creatable.as_ref().expect("creatable");
        assert_eq!(creatable.retained_media.len(), 1);
        assert_eq!(creatable.retained_media[0].basename, "limite.mp3");

        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("a media of exactly the bound is extracted and promoted");
        let mut statement = handle
            .conn()
            .prepare("SELECT byte_size FROM assets WHERE story_id = ?1 AND media_type = 'audio'")
            .expect("prepare");
        let stored_sizes: Vec<u64> = statement
            .query_map(rusqlite::params![&card.id], |row| row.get(0))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("rows");
        assert_eq!(
            stored_sizes,
            vec![MAX_ARCHIVE_MEDIA_BYTES],
            "the sound at the bound is stored whole, the larger one never is"
        );
    }

    /// The `mediaSize` line of a report, as the surface renders it.
    fn media_size_line(report: &[ImportFindingDto]) -> (ImportCategoryDto, &str) {
        let finding = report
            .iter()
            .find(|finding| finding.aspect == ImportAspectDto::MediaSize)
            .expect("a media-size finding");
        (finding.category, finding.message.as_str())
    }

    #[test]
    fn a_media_one_byte_over_the_bound_is_named_for_its_size_from_the_review_to_the_card() {
        // The whole way of ONE too-large sound (128 MiB + 1 byte): the
        // review names the size with the bound in decimal units, the card
        // returned at creation says the same, and so does the summary the
        // library re-reads after a restart.
        const NAMED: &str = "Certains fichiers audio ou image référencés dépassent la taille autorisée (134 Mo par fichier). L'histoire sera créée sans eux ; pour les garder, remplace-les dans l'archive par des fichiers plus légers puis relance l'analyse.";
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("un-long-son.zip");
        write_pack_archive(
            &zip_path,
            Some(TWO_SOUNDS_STORY_JSON),
            &[
                ("limite.mp3", 4096),
                ("trop.mp3", MAX_ARCHIVE_MEDIA_BYTES + 1),
            ],
        );

        // The review, as the command serializes it.
        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        let ArchiveCreationAnalysisDto::Analyzed {
            quality,
            state,
            findings,
            creatable_summary,
            ..
        } = ArchiveCreationAnalysisDto::analyzed(
            &outcome.analysis,
            outcome.archive_name.clone(),
            zip_path.to_string_lossy().into_owned(),
        )
        else {
            unreachable!("an analysis always maps to the analyzed verdict");
        };
        assert_eq!(quality, ImportQualityDto::Partial);
        assert_eq!(state, ImportStateDto::NeedsReview);
        assert_eq!(
            media_size_line(&findings),
            (ImportCategoryDto::Ambiguous, NAMED)
        );
        // The format and the presence of the media are not in question.
        let media = findings
            .iter()
            .find(|finding| finding.aspect == ImportAspectDto::Media)
            .expect("a media finding");
        assert_eq!(media.category, ImportCategoryDto::Recognized);
        assert_eq!(
            creatable_summary.expect("creatable").discarded_media,
            vec!["trop.mp3".to_string()]
        );

        // The card returned at creation.
        let mut handle = fresh_db();
        let card = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect("the story is created without the too-large sound");
        assert_eq!(card.import_state, Some(ImportStateDto::NeedsReview));
        let report = card
            .import_report
            .expect("a pending review carries a report");
        assert_eq!(
            media_size_line(&report),
            (ImportCategoryDto::Ambiguous, NAMED)
        );

        // The durable summary: codes only, re-worded at read time.
        let summary: String = handle
            .conn()
            .query_row(
                "SELECT findings_summary FROM story_local_imports WHERE story_id = ?1",
                rusqlite::params![&card.id],
                |row| row.get(0),
            )
            .expect("findings summary");
        assert!(summary.contains(r#"{"aspect":"mediaSize","category":"ambiguous"}"#));
        assert!(!summary.contains("134"), "no copy is ever persisted");
        assert_eq!(archive_import_findings_from_summary(&summary), report);
    }

    #[test]
    fn a_too_large_media_of_an_unknown_format_is_named_for_both_reasons() {
        // The header of a too-large entry is still sniffed (its first bytes
        // only): lightening this file would not be enough, and the review
        // says so in the same pass.
        let dir = tempfile::tempdir().expect("tempdir");
        let zip_path = dir.path().join("lourd-et-inconnu.zip");
        test_support::write_pack_archive_with_assets(
            &zip_path,
            Some(TWO_SOUNDS_STORY_JSON),
            &[
                ("limite.mp3", &test_support::DEVICE_SOUND_HEADER, 4096),
                ("trop.mp3", b"fLaC\0\0\0\x22", MAX_ARCHIVE_MEDIA_BYTES + 1),
            ],
        );

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        let category_of = |aspect: RecognitionAspect| {
            outcome
                .analysis
                .findings
                .iter()
                .find(|finding| finding.aspect == aspect)
                .expect("a finding for the aspect")
                .category
        };
        assert_eq!(
            category_of(RecognitionAspect::MediaSize),
            RecognitionCategory::Ambiguous
        );
        assert_eq!(
            category_of(RecognitionAspect::Media),
            RecognitionCategory::Ambiguous
        );
        assert_eq!(
            outcome.analysis.discarded_media,
            vec!["trop.mp3".to_string()]
        );
    }

    /// A pack of `count` stages, each playing its own `son-<i>.mp3`.
    fn many_sounds_descriptor(count: usize) -> (String, Vec<String>) {
        let names: Vec<String> = (0..count).map(|i| format!("son-{i}.mp3")).collect();
        let stages: Vec<serde_json::Value> = names
            .iter()
            .enumerate()
            .map(|(i, name)| {
                serde_json::json!({
                    "uuid": format!("stage-{i}"),
                    "squareOne": i == 0,
                    "name": format!("Épisode {}", i + 1),
                    "image": null,
                    "audio": name,
                    "okTransition": null,
                    "controlSettings": {}
                })
            })
            .collect();
        let descriptor = serde_json::json!({
            "format": "v1",
            "version": 1,
            "title": "Collection complète",
            "stageNodes": stages,
            "actionNodes": []
        })
        .to_string();
        (descriptor, names)
    }

    /// How many sounds of exactly the per-media bound fill the aggregate
    /// bound to the byte.
    const SOUNDS_AT_THE_AGGREGATE_BOUND: usize =
        (MAX_ARCHIVE_TOTAL_MEDIA_BYTES / MAX_ARCHIVE_MEDIA_BYTES) as usize;

    #[test]
    fn media_of_exactly_the_aggregate_bound_stay_creatable() {
        // 256 sounds of 128 MiB: 32 GiB to the byte — the bound is inclusive.
        // (Analysis only: nothing is extracted before the acceptance.)
        let dir = tempfile::tempdir().expect("tempdir");
        let zip_path = dir.path().join("collection-limite.zip");
        let (descriptor, names) = many_sounds_descriptor(SOUNDS_AT_THE_AGGREGATE_BOUND);
        test_support::write_pack_archive_of_identical_sounds(
            &zip_path,
            &descriptor,
            &names,
            MAX_ARCHIVE_MEDIA_BYTES,
        );

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        assert_eq!(outcome.analysis.quality, RecognitionQuality::Clean);
        let creatable = outcome.analysis.creatable.expect("creatable");
        assert_eq!(
            creatable.retained_media.len(),
            SOUNDS_AT_THE_AGGREGATE_BOUND
        );
    }

    #[test]
    fn media_over_the_aggregate_bound_block_with_the_size_as_the_stated_reason() {
        // One sound more: 32 GiB + 128 MiB of REFERENCED media. The review
        // blocks, and what it names is the size — with the bound in decimal
        // units — while the structure and the media read as what they are:
        // sound. Nothing is created.
        const NAMED: &str = "Les fichiers audio et image référencés dépassent ensemble la taille autorisée (34,4 Go). Allège l'archive (moins de médias ou des fichiers plus légers) puis relance l'analyse.";
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("collection-trop-lourde.zip");
        let (descriptor, names) = many_sounds_descriptor(SOUNDS_AT_THE_AGGREGATE_BOUND + 1);
        test_support::write_pack_archive_of_identical_sounds(
            &zip_path,
            &descriptor,
            &names,
            MAX_ARCHIVE_MEDIA_BYTES,
        );

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        let ArchiveCreationAnalysisDto::Analyzed {
            quality,
            state,
            findings,
            creatable_summary,
            ..
        } = ArchiveCreationAnalysisDto::analyzed(
            &outcome.analysis,
            outcome.archive_name.clone(),
            zip_path.to_string_lossy().into_owned(),
        )
        else {
            unreachable!("an analysis always maps to the analyzed verdict");
        };
        assert_eq!(quality, ImportQualityDto::Unusable);
        assert_eq!(state, ImportStateDto::Blocked);
        assert!(creatable_summary.is_none(), "nothing will be created");
        assert_eq!(
            media_size_line(&findings),
            (ImportCategoryDto::Blocking, NAMED)
        );
        // The size is the ONLY blocker: no other line carries the blame.
        let blockers: Vec<ImportAspectDto> = findings
            .iter()
            .filter(|finding| finding.category == ImportCategoryDto::Blocking)
            .map(|finding| finding.aspect)
            .collect();
        assert_eq!(blockers, vec![ImportAspectDto::MediaSize]);
        let structure = findings
            .iter()
            .find(|finding| finding.aspect == ImportAspectDto::Structure)
            .expect("a structure finding");
        assert_eq!(
            structure.message,
            "La structure du pack est reconnue et convertie en histoire."
        );

        // The acceptance re-analyzes and refuses before extracting a byte.
        let mut handle = fresh_db();
        let err = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect_err("a blocked pack must refuse acceptance");
        assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);
        let count: i64 = handle
            .conn()
            .query_row("SELECT COUNT(*) FROM stories", [], |r| r.get(0))
            .expect("count");
        assert_eq!(count, 0);
    }

    #[test]
    fn a_pack_referencing_too_many_media_blocks_with_their_number_as_the_stated_reason() {
        // One picture of its own per stage, one stage more than the
        // reference bound. The archive carries the descriptor alone: beyond
        // the bound no entry is ever looked up, so the review blocks on the
        // NUMBER — with the bound and the gesture — and reports neither a
        // missing media nor a structure that is in fact sound.
        const NAMED: &str = "Les fichiers audio et image référencés dépassent le nombre autorisé (8192 fichiers différents). Réduis le nombre de médias de l'archive (par exemple en répartissant le pack sur plusieurs archives) puis relance l'analyse.";
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        let zip_path = dir.path().join("pack-sans-fin.zip");
        let stages: Vec<serde_json::Value> = (0..=crate::domain::import::MAX_ARCHIVE_MEDIA_FILES)
            .map(|i| {
                serde_json::json!({
                    "uuid": format!("stage-{i}"),
                    "squareOne": i == 0,
                    "image": format!("image-{i}.png"),
                    "audio": null,
                    "okTransition": null,
                    "controlSettings": {}
                })
            })
            .collect();
        let descriptor = serde_json::json!({
            "title": "Pack sans fin",
            "stageNodes": stages,
            "actionNodes": []
        })
        .to_string();
        write_zip(&zip_path, &[("story.json", descriptor.as_bytes())]);

        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        let ArchiveCreationAnalysisDto::Analyzed {
            quality,
            state,
            findings,
            creatable_summary,
            ..
        } = ArchiveCreationAnalysisDto::analyzed(
            &outcome.analysis,
            outcome.archive_name.clone(),
            zip_path.to_string_lossy().into_owned(),
        )
        else {
            unreachable!("an analysis always maps to the analyzed verdict");
        };
        assert_eq!(quality, ImportQualityDto::Unusable);
        assert_eq!(state, ImportStateDto::Blocked);
        assert!(creatable_summary.is_none(), "nothing will be created");
        let blockers: Vec<(ImportAspectDto, &str)> = findings
            .iter()
            .filter(|finding| finding.category == ImportCategoryDto::Blocking)
            .map(|finding| (finding.aspect, finding.message.as_str()))
            .collect();
        assert_eq!(
            blockers,
            vec![(ImportAspectDto::MediaCount, NAMED)],
            "the number is the only blocker, and it is named"
        );
        let aspects: Vec<ImportAspectDto> = findings.iter().map(|f| f.aspect).collect();
        assert_eq!(
            aspects,
            vec![
                ImportAspectDto::Envelope,
                ImportAspectDto::Title,
                ImportAspectDto::Structure,
                ImportAspectDto::MediaCount,
            ],
            "no entry was read: neither `media` nor `mediaSize` is asserted"
        );
        let structure = findings
            .iter()
            .find(|finding| finding.aspect == ImportAspectDto::Structure)
            .expect("a structure finding");
        assert_eq!(
            structure.message,
            "La structure du pack est reconnue et convertie en histoire."
        );
        assert!(outcome.analysis.discarded_media.is_empty());

        // The acceptance re-analyzes and refuses before extracting a byte.
        let mut handle = fresh_db();
        let err = accept_structured_archive_creation(&mut handle, &app_data_dir, &zip_path)
            .expect_err("a blocked pack must refuse acceptance");
        assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);
        let count: i64 = handle
            .conn()
            .query_row("SELECT COUNT(*) FROM stories", [], |r| r.get(0))
            .expect("count");
        assert_eq!(count, 0);
    }

    #[test]
    fn missing_title_uses_the_archive_stem() {
        let dir = tempfile::tempdir().expect("tempdir");
        let zip_path = dir.path().join("Histoire du soir.zip");
        let story = r#"{
            "stageNodes": [
                { "uuid": "s1", "squareOne": true, "image": null, "audio": null,
                  "okTransition": null, "controlSettings": {} }
            ],
            "actionNodes": []
        }"#;
        write_zip(&zip_path, &[("story.json", story.as_bytes())]);
        let outcome = analyze_structured_archive(&zip_path).expect("analyze");
        let creatable = outcome.analysis.creatable.expect("creatable");
        assert_eq!(creatable.title, "Histoire du soir");
    }

    // ===== archives that are not the documented one =====

    use crate::application::import_export::pack_archive::test_support::{
        declare_size, device_entries, menu_pack, plain_export_entries, read_zip, scrambled,
        write_7z, write_zip as write_entries, PACK_UUID,
    };
    use crate::domain::device::{transcode_pack, StudioStoryPack};
    use crate::infrastructure::filesystem::resolve_source_archive_path;

    fn app_data(dir: &tempfile::TempDir) -> std::path::PathBuf {
        let app_data_dir = dir.path().join("appdata");
        std::fs::create_dir_all(&app_data_dir).expect("appdata");
        app_data_dir
    }

    /// The canonical structure of story `id`.
    fn structure_of(handle: &DbHandle, id: &str) -> serde_json::Value {
        let json: String = handle
            .conn()
            .query_row(
                "SELECT structure_json FROM stories WHERE id = ?1",
                rusqlite::params![id],
                |r| r.get(0),
            )
            .expect("structure");
        serde_json::from_str(&json).expect("json")
    }

    /// The destinations of the options of node `index`.
    fn targets(structure: &serde_json::Value, index: usize) -> Vec<String> {
        structure["nodes"][index]["options"]
            .as_array()
            .expect("options")
            .iter()
            .map(|option| option["target"].as_str().expect("target").to_string())
            .collect()
    }

    /// What is left in the staging area of the retained archives.
    fn staging_residue(app_data_dir: &std::path::Path) -> usize {
        std::fs::read_dir(app_data_dir.join("source-archives").join(".staging"))
            .map(|entries| entries.count())
            .unwrap_or(0)
    }

    #[test]
    fn a_pack_exported_in_the_clear_is_created_as_a_story_and_retained_as_the_documented_archive() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = app_data(&dir);
        let pack = menu_pack();
        let path = dir.path().join("Les Bestioles.29F4E954.plain.pk");
        write_entries(&path, &plain_export_entries(&pack, Some("Les Bestioles")));
        let picked_bytes = std::fs::read(&path).expect("picked archive");

        // The analysis: a pack like any other — nothing to review.
        let outcome = analyze_structured_archive(&path).expect("analyze");
        assert_eq!(outcome.archive_name, "Les Bestioles.29F4E954.plain.pk");
        assert_eq!(
            outcome.analysis.quality,
            crate::domain::import::RecognitionQuality::Clean
        );
        assert!(outcome.descriptor_checksum.is_some());

        let mut handle = fresh_db();
        let card =
            accept_structured_archive_creation(&mut handle, &app_data_dir, &path).expect("accept");
        assert_eq!(card.title, "Les Bestioles");
        assert!(card.import_report.is_none(), "nothing to review");
        assert!(card.sendable, "sendable from its retained archive");

        // The story: one node per stage, the start node the pack itself,
        // and the wheels of the pack as the options of its nodes.
        let structure = structure_of(&handle, &card.id);
        let nodes = structure["nodes"].as_array().expect("nodes");
        assert_eq!(nodes.len(), 6);
        assert_eq!(structure["startNodeId"], PACK_UUID);
        let id = |index: usize| nodes[index]["id"].as_str().expect("id").to_string();
        assert_eq!(
            targets(&structure, 0),
            vec![id(1)],
            "the cover leads to the question"
        );
        assert_eq!(
            targets(&structure, 1),
            vec![id(2), id(3)],
            "the question opens the wheel"
        );
        assert_eq!(targets(&structure, 2), vec![id(4)]);
        assert_eq!(
            targets(&structure, 4),
            vec![id(2), id(3)],
            "a story returns to the wheel"
        );
        assert_eq!(nodes[0]["label"], "Étape 1");
        // Every stage's media is in the library.
        assert!(nodes.iter().all(|node| node["audioAssetId"].is_string()));
        assert_eq!(
            nodes
                .iter()
                .filter(|node| node["imageAssetId"].is_string())
                .count(),
            3
        );
        let assets: i64 = handle
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM assets WHERE story_id = ?1",
                [&card.id],
                |r| r.get(0),
            )
            .expect("assets");
        assert_eq!(assets, 9);
        // The provenance names the archive that was picked.
        let (source_format, source_name): (String, String) = handle
            .conn()
            .query_row(
                "SELECT source_format, source_name FROM story_local_imports WHERE story_id = ?1",
                [&card.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("provenance");
        assert_eq!(source_format, "structured-archive");
        assert_eq!(source_name, "Les Bestioles.29F4E954.plain.pk");

        // What is retained is the DOCUMENTED archive of that pack: a zip
        // with its descriptor, whose graph lays out as the same pack.
        let retained = resolve_source_archive_path(&app_data_dir, &card.id);
        let entries = read_zip(&retained);
        assert_eq!(entries.len(), 10, "the descriptor and nine media");
        let read: StudioStoryPack = serde_json::from_slice(&entries["story.json"]).expect("pack");
        let laid_out = transcode_pack(&read).expect("transcode");
        assert_eq!(laid_out.ni, pack.ni);
        assert_eq!(laid_out.li, pack.li);
        // Nothing is left behind, and the picked archive is untouched.
        assert_eq!(staging_residue(&app_data_dir), 0);
        assert_eq!(std::fs::read(&path).expect("picked archive"), picked_bytes);
    }

    #[test]
    fn a_device_pack_in_the_clear_packed_as_7z_is_created_under_the_name_of_its_archive() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = app_data(&dir);
        let pack = menu_pack();
        let path = dir.path().join("Le pack du grenier.7z");
        write_7z(
            &path,
            &device_entries(&pack, &format!("{PACK_UUID}/")),
            true,
        );

        // The pack carries no title: the story takes the archive's name,
        // and the review says so.
        let outcome = analyze_structured_archive(&path).expect("analyze");
        let ArchiveCreationAnalysisDto::Analyzed {
            findings, quality, ..
        } = ArchiveCreationAnalysisDto::analyzed(
            &outcome.analysis,
            outcome.archive_name.clone(),
            "/chemin".into(),
        )
        else {
            panic!("analyzed");
        };
        assert_eq!(quality, ImportQualityDto::Partial);
        let title = findings
            .iter()
            .find(|finding| finding.aspect == ImportAspectDto::Title)
            .expect("title finding");
        assert_eq!(title.category, ImportCategoryDto::Ambiguous);
        assert_eq!(
            title.message,
            "Le titre a été complété ou normalisé à la création (titre absent du pack ou espaces ajustés)."
        );
        let envelope = &findings[0];
        assert_eq!(envelope.aspect, ImportAspectDto::Envelope);
        assert_eq!(
            envelope.message,
            "Le pack de l'archive est présent et lisible."
        );

        let mut handle = fresh_db();
        let progress = std::cell::RefCell::new(Vec::<u8>::new());
        let prepared = prepare_structured_archive_creation(&app_data_dir, &path, &|pct| {
            progress.borrow_mut().push(pct)
        })
        .expect("prepare");
        let card =
            commit_structured_creation(&mut handle, &app_data_dir, prepared).expect("commit");
        assert_eq!(card.title, "Le pack du grenier");
        assert!(card.sendable);
        let structure = structure_of(&handle, &card.id);
        assert_eq!(structure["nodes"].as_array().expect("nodes").len(), 6);
        assert_eq!(structure["startNodeId"], PACK_UUID);
        // The progress never goes back, from the conversion to the promotion.
        let progress = progress.borrow();
        assert!(!progress.is_empty());
        assert!(progress.windows(2).all(|w| w[0] <= w[1]), "{progress:?}");
        assert!(progress.iter().all(|pct| *pct <= 99));

        let entries = read_zip(&resolve_source_archive_path(&app_data_dir, &card.id));
        let read: StudioStoryPack = serde_json::from_slice(&entries["story.json"]).expect("pack");
        assert_eq!(transcode_pack(&read).expect("transcode").ni, pack.ni);
        assert_eq!(staging_residue(&app_data_dir), 0);
    }

    #[test]
    fn a_pack_with_its_descriptor_packed_as_7z_is_created_like_its_zip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = app_data(&dir);
        let path = dir.path().join("Mon pack.7z");
        write_7z(
            &path,
            &[
                ("assets/cover.png".to_string(), png_bytes()),
                ("assets/intro.mp3".to_string(), MP3_BYTES.to_vec()),
                (
                    "story.json".to_string(),
                    CLEAN_STORY_JSON.as_bytes().to_vec(),
                ),
            ],
            true,
        );

        let mut handle = fresh_db();
        let card =
            accept_structured_archive_creation(&mut handle, &app_data_dir, &path).expect("accept");
        assert_eq!(card.title, "Le pack du smoke");
        assert!(card.import_report.is_none());
        let structure = structure_of(&handle, &card.id);
        assert_eq!(structure["nodes"].as_array().expect("nodes").len(), 2);
        assert!(structure["nodes"][0]["imageAssetId"].is_string());
        assert!(structure["nodes"][0]["audioAssetId"].is_string());

        // Retained as the zip the documented archive is: the descriptor
        // verbatim, its media byte for byte.
        let entries = read_zip(&resolve_source_archive_path(&app_data_dir, &card.id));
        assert_eq!(entries["story.json"], CLEAN_STORY_JSON.as_bytes());
        assert_eq!(entries["assets/cover.png"], png_bytes());
        assert_eq!(entries["assets/intro.mp3"], MP3_BYTES);
        assert_eq!(entries.len(), 3);
    }

    #[test]
    fn a_ciphered_device_pack_blocks_with_its_reason_and_creates_nothing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = app_data(&dir);
        let ciphered = scrambled(device_entries(&menu_pack(), &format!("{PACK_UUID}/")));
        let zip_path = dir.path().join("pack-chiffre.zip");
        write_entries(&zip_path, &ciphered);
        let sevenz_path = dir.path().join("pack-chiffre.7z");
        write_7z(&sevenz_path, &ciphered, true);

        let mut handle = fresh_db();
        for path in [&zip_path, &sevenz_path] {
            let outcome = analyze_structured_archive(path).expect("analyze");
            assert!(outcome.analysis.creatable.is_none());
            assert!(outcome.descriptor_checksum.is_none());
            let ArchiveCreationAnalysisDto::Analyzed {
                findings,
                quality,
                state,
                creatable_summary,
                ..
            } = ArchiveCreationAnalysisDto::analyzed(
                &outcome.analysis,
                outcome.archive_name.clone(),
                "/chemin".into(),
            )
            else {
                panic!("analyzed");
            };
            assert_eq!(quality, ImportQualityDto::Unusable);
            assert_eq!(state, ImportStateDto::Blocked);
            assert!(creatable_summary.is_none());
            // ONE finding, which says what the archive is.
            assert_eq!(
                findings,
                vec![ImportFindingDto {
                    aspect: ImportAspectDto::Envelope,
                    category: ImportCategoryDto::Blocking,
                    message: "L'archive contient un pack chiffré, tel qu'un appareil le stocke. Rustory ne déchiffre pas ce type de pack : choisis une archive de pack en clair.".into(),
                }]
            );

            // The acceptance refuses it too, and leaves nothing behind.
            let err = accept_structured_archive_creation(&mut handle, &app_data_dir, path)
                .expect_err("refused");
            assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);
        }
        let stories: i64 = handle
            .conn()
            .query_row("SELECT COUNT(*) FROM stories", [], |r| r.get(0))
            .expect("count");
        assert_eq!(stories, 0);
        assert!(!app_data_dir.join("source-archives").exists());
        assert!(!app_data_dir.join("node-media").exists());
    }

    #[test]
    fn an_archive_whose_media_is_not_the_size_it_declares_creates_nothing_and_leaves_nothing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let app_data_dir = app_data(&dir);
        let path = dir.path().join("menteur.zip");
        write_entries(&path, &device_entries(&menu_pack(), ""));
        declare_size(&path, "sf/000/BBBB0001", 600);

        // The review reads the pack as it declares itself; the creation
        // then meets a media that is not the size it was judged on.
        let outcome = analyze_structured_archive(&path).expect("analyze");
        assert!(outcome.analysis.creatable.is_some());
        let mut handle = fresh_db();
        let err = accept_structured_archive_creation(&mut handle, &app_data_dir, &path)
            .expect_err("refused");
        assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);

        let stories: i64 = handle
            .conn()
            .query_row("SELECT COUNT(*) FROM stories", [], |r| r.get(0))
            .expect("count");
        assert_eq!(stories, 0);
        // The archive that was being written is gone with its folder, and
        // nothing was retained.
        assert_eq!(staging_residue(&app_data_dir), 0);
        let retained = std::fs::read_dir(app_data_dir.join("source-archives"))
            .expect("store")
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name() != ".staging")
            .count();
        assert_eq!(retained, 0);
        assert!(!app_data_dir.join("node-media").exists());
    }

    #[test]
    fn an_archive_without_any_pack_blocks_on_its_envelope_whatever_its_container() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("photos.7z");
        write_7z(&path, &[("photo.png".to_string(), png_bytes())], false);
        let outcome = analyze_structured_archive(&path).expect("analyze");
        let ArchiveCreationAnalysisDto::Analyzed { findings, .. } =
            ArchiveCreationAnalysisDto::analyzed(
                &outcome.analysis,
                "photos.7z".into(),
                "/c".into(),
            )
        else {
            panic!("analyzed");
        };
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].category, ImportCategoryDto::Blocking);
        assert_eq!(
            findings[0].message,
            "L'archive ne contient pas de pack lisible : ni descripteur story.json, ni fichiers de pack en clair. Corrige l'archive puis relance l'analyse."
        );
    }

    #[test]
    fn one_archive_of_a_batch_is_analyzed_like_a_picked_one() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("Les Bestioles.29F4E954.plain.pk");
        write_entries(
            &path,
            &plain_export_entries(&menu_pack(), Some("Les Bestioles")),
        );
        let picked = analyze_structured_archive(&path).expect("picked");
        let of_a_batch = analyze_structured_archive_at(&path).expect("of a batch");
        assert_eq!(of_a_batch.archive_name, picked.archive_name);
        assert_eq!(of_a_batch.descriptor_checksum, picked.descriptor_checksum);
        assert_eq!(of_a_batch.analysis.quality, picked.analysis.quality);
        assert_eq!(
            of_a_batch
                .analysis
                .creatable
                .map(|creatable| creatable.title),
            Some("Les Bestioles".to_string())
        );
    }

    #[test]
    fn an_element_of_a_batch_that_is_not_a_regular_file_is_a_read_failure() {
        let dir = tempfile::tempdir().expect("tempdir");
        let stage_of = |err: AppError| -> String {
            assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);
            let wire = serde_json::to_value(&err).expect("serialize");
            assert_eq!(wire["details"]["source"], "file_read");
            wire["details"]["stage"]
                .as_str()
                .expect("stage")
                .to_string()
        };
        // Gone since it was listed: never a calm verdict about a file that
        // is not there.
        let gone = dir.path().join("parti.zip");
        assert_eq!(
            stage_of(analyze_structured_archive_at(&gone).expect_err("gone")),
            "metadata"
        );
        // A folder that only bears an archive's name.
        let folder = dir.path().join("un-dossier.zip");
        std::fs::create_dir(&folder).expect("folder");
        assert_eq!(
            stage_of(analyze_structured_archive_at(&folder).expect_err("folder")),
            "not_regular_file"
        );
    }

    #[test]
    fn the_refusal_of_too_many_picked_archives_names_the_bound() {
        let err = too_many_archives_error();
        assert_eq!(err.code, crate::domain::shared::AppErrorCode::ImportFailed);
        let max = crate::application::import_export::drop_intent::MAX_ARCHIVE_BATCH_ITEMS;
        assert!(err.message.contains(&max.to_string()), "{}", err.message);
        assert!(err.user_action.is_some());
        let wire = serde_json::to_value(&err).expect("serialize");
        assert_eq!(wire["details"]["source"], "archive_batch");
        assert_eq!(wire["details"]["max"], max);
    }

    #[test]
    fn the_fallback_title_drops_one_archive_extension_whatever_its_case() {
        for (name, stem) in [
            ("Histoire du soir.zip", "Histoire du soir"),
            ("Histoire du soir.ZIP", "Histoire du soir"),
            ("7+ Le pack.7z", "7+ Le pack"),
            ("Les Bestioles.29F4E954.plain.pk", "Les Bestioles.29F4E954"),
            ("Les Bestioles.PK", "Les Bestioles"),
            ("Écoutons.7Z", "Écoutons"),
            // One extension only, and never the whole name.
            ("pack.zip.zip", "pack.zip"),
            (".zip", ".zip"),
            ("sans-extension", "sans-extension"),
        ] {
            assert_eq!(archive_stem(name), stem, "{name}");
        }
    }
}

#[cfg(test)]
mod real_pack_smoke {
    //! Ignored by default — points at a REAL community pack on disk via
    //! `RUSTORY_TEST_ZIP`. Proves the analyzer accepts genuine large packs
    //! (hundreds/thousands of media) rather than falsely blocking them.
    use super::*;

    #[test]
    #[ignore = "requires RUSTORY_TEST_ZIP pointing at a real .zip pack"]
    fn analyzes_a_real_pack_as_creatable() {
        let path = std::env::var("RUSTORY_TEST_ZIP").expect("set RUSTORY_TEST_ZIP");
        let outcome = analyze_structured_archive(std::path::Path::new(&path)).expect("analyze");
        let quality = &outcome.analysis.quality;
        let retained = outcome
            .analysis
            .creatable
            .as_ref()
            .map(|c| c.retained_media.len())
            .unwrap_or(0);
        let discarded = outcome.analysis.discarded_media.len();
        let nodes = outcome
            .analysis
            .creatable
            .as_ref()
            .map(|c| c.structure.nodes.len())
            .unwrap_or(0);
        eprintln!(
            "REAL PACK '{}': quality={:?} nodes={} retained_media={} discarded_media={}",
            outcome.archive_name, quality, nodes, retained, discarded,
        );
        assert!(
            outcome.analysis.creatable.is_some(),
            "a real pack must be creatable, not blocked as unusable"
        );
    }
}
