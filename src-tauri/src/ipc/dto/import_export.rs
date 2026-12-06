use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::application::import_export::WebEpisode;
use crate::domain::device::format_device_bytes;
use crate::domain::import::{
    ArtifactAnalysis, ContentSourceActivation, ContentSourceKind, ContentSourceLine, ImportState,
    ImportableContent, RecognitionAspect, RecognitionCategory, RecognitionFinding,
    RecognitionQuality, RssItemRef, StructuredFolderAnalysis, MAX_ARCHIVE_MEDIA_BYTES,
    MAX_ARCHIVE_MEDIA_FILES, MAX_ARCHIVE_TOTAL_MEDIA_BYTES, MAX_FOLDER_MEDIA_BYTES,
    MAX_FOLDER_MEDIA_FILES, MAX_FOLDER_TOTAL_MEDIA_BYTES,
};
use crate::domain::story::normalize_title;
/// `deny_unknown_fields` fails the deserialization if the UI ever adds a
/// `suggested_filename` is the default text pre-filled in the native save
/// dialog (typically `{sanitizedTitle}.rustory`). The frontend never
/// constructs the actual destination path — the dialog returns it, and
/// Rust validates it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportStoryDialogInputDto {
    pub story_id: String,
    pub suggested_filename: String,
}

/// Tagged outcome returned by `export_story_with_save_dialog`.
///
/// A cancelled dialog is NOT an error — the command resolves with
/// `{ kind: "cancelled" }` so the UI can silently return to idle.
/// Errors (file-system denied, story missing, I/O failure, dialog
/// backend failure) cross the boundary as [`AppError`] rejections.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExportStoryDialogOutcomeDto {
    Exported {
        #[serde(rename = "destinationPath")]
        destination_path: String,
        #[serde(rename = "bytesWritten")]
        bytes_written: u64,
        #[serde(rename = "contentChecksum")]
        content_checksum: String,
    },
    Cancelled,
}

/// Tagged outcome returned by `export_story_archive_with_save_dialog`.
///
/// Same rule as [`ExportStoryDialogOutcomeDto`]: a cancelled dialog is NOT
/// an error (`{ kind: "cancelled" }`), and every failure crosses the
/// boundary as an [`AppError`] rejection. The `exported` variant echoes the
/// destination the user picked and what the archive carries — the counts of
/// DISTINCT pictures and sounds, which the success surface announces.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExportStoryArchiveOutcomeDto {
    Exported {
        #[serde(rename = "destinationPath")]
        destination_path: String,
        #[serde(rename = "bytesWritten")]
        bytes_written: u64,
        #[serde(rename = "imageCount")]
        image_count: u32,
        #[serde(rename = "audioCount")]
        audio_count: u32,
    },
    Cancelled,
}

// ===== Local artifact import (`.rustory` file → library) =====

/// Recognition quality of an analyzed local artifact. Mirror of the domain
/// [`RecognitionQuality`] (UI: `Propre` / `Partiellement exploitable` /
/// `Inexploitable`).
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImportQualityDto {
    Clean,
    Partial,
    Unusable,
}

/// Durable per-story import state. Mirror of the domain [`ImportState`].
/// `recognized` / `partial` / `needsReview` are persisted at import time;
/// `resolved` is persisted by the write-path review resolution (a card chip
/// is never rendered for it); `blocked` is never imported nor persisted.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImportStateDto {
    Recognized,
    Partial,
    NeedsReview,
    Blocked,
    Resolved,
}

impl ImportStateDto {
    /// The camelCase wire value as a plain string, for DTOs that carry the
    /// state as an `Option<String>` (`importState` on the story detail and
    /// the write acknowledgements). Must stay byte-identical to the serde
    /// rename above.
    pub fn wire_tag(self) -> &'static str {
        match self {
            ImportStateDto::Recognized => "recognized",
            ImportStateDto::Partial => "partial",
            ImportStateDto::NeedsReview => "needsReview",
            ImportStateDto::Blocked => "blocked",
            ImportStateDto::Resolved => "resolved",
        }
    }
}

/// The aspect of the analyzed input a finding refers to. Mirror of the
/// domain [`RecognitionAspect`] (`media` belongs to the structured-folder,
/// structured-archive and RSS flows, `mediaSize` and `mediaCount` to the
/// structured-folder and structured-archive flows only — `mediaCount` only
/// ever as a `blocking` finding, and never next to `media` or `mediaSize` —,
/// `source` to the RSS ingestion flow only).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImportAspectDto {
    Envelope,
    FormatVersion,
    SchemaVersion,
    Structure,
    Integrity,
    Title,
    Timestamps,
    Media,
    MediaSize,
    MediaCount,
    Source,
}

/// The recognition category of a finding. Mirror of the domain
/// [`RecognitionCategory`].
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImportCategoryDto {
    Recognized,
    Ambiguous,
    Missing,
    Blocking,
}

/// A single recognition finding surfaced in the analysis report: a closed
/// `(aspect, category)` pair plus the canonical FR `message`. The message
/// is Rust-authoritative and rendered verbatim — the UI branches on
/// `aspect` / `category`, never on the text.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportFindingDto {
    pub aspect: ImportAspectDto,
    pub category: ImportCategoryDto,
    pub message: String,
}

/// The validated canonical content carried from the analyze phase to the
/// accept phase. The frontend round-trips it verbatim; `accept` NEVER
/// trusts it — it re-validates every field from zero before committing
/// (the canonical schema version is the supported constant, re-proven
/// against the `structureJson`'s embedded `schemaVersion`, so it is not
/// carried on the wire). `deny_unknown_fields` keeps the boundary
/// authoritative on the way in.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportableContentDto {
    pub title: String,
    pub structure_json: String,
    pub content_checksum: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Tagged outcome of `analyze_artifact_for_import`: either the typed
/// recognition verdict (`analyzed`) or a cancelled dialog (`cancelled`). A
/// TRANSPORT failure rejects with `AppError` instead — the functional
/// verdict is NEVER an error.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImportArtifactAnalysisDto {
    #[serde(rename_all = "camelCase")]
    Analyzed {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        /// The validated canonical content — present iff importable
        /// (`quality != unusable`). `None` ⇒ blocked (only `Abandonner`).
        #[serde(skip_serializing_if = "Option::is_none")]
        importable_content: Option<ImportableContentDto>,
        source_name: String,
        artifact_checksum: String,
    },
    Cancelled,
}

/// Input accepted by the `accept_artifact_import` Tauri command: the
/// validated content from a prior analysis, plus the provenance metadata.
/// `deny_unknown_fields` fails deserialization if the UI drifts ahead of
/// the contract.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptArtifactImportInputDto {
    pub content: ImportableContentDto,
    pub source_name: String,
    pub artifact_checksum: String,
}

// ===== OS open channel (a file opened through the operating system) =====

/// Frozen calm-limit copy when one OS gesture hands SEVERAL files that are
/// not all pack archives (`product-language.md`): the intent is consumed,
/// nothing is partially processed, and the frontend renders this
/// Rust-carried copy VERBATIM (`role="status"` — never a toast, never an
/// error). Several PACK ARCHIVES in one gesture are a batch, not a limit.
pub const OS_OPEN_MULTIPLE_FILES_MESSAGE: &str =
    "Rustory ouvre plusieurs fichiers ensemble seulement si ce sont tous des archives de pack. Rouvre les autres fichiers un par un.";

/// Frozen calm-limit copy when one OS gesture hands MORE pack archives than
/// a batch holds (`MAX_ARCHIVE_BATCH_ITEMS`): nothing is processed. It names
/// the bound and the gesture left.
pub const OS_OPEN_TOO_MANY_ARCHIVES_MESSAGE: &str =
    "Rustory ouvre au plus 100 archives de pack à la fois. Ouvre-les en plusieurs fois.";

/// One element of a BATCH of pack archives — several archives picked,
/// dropped or opened in ONE gesture. The batch is a LIST: nothing is read
/// when it is handed over; each archive is then analyzed on its own
/// (`analyze_structured_archive_at`) and created on its own
/// (`accept_structured_archive_creation`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ArchiveBatchEntryDto {
    /// An archive to analyze.
    #[serde(rename_all = "camelCase")]
    Archive {
        /// The archive's basename — the only name the surface renders.
        archive_name: String,
        /// The absolute path of the archive, carried ONLY to be passed back
        /// to the analysis and to the accept — NEVER rendered, persisted or
        /// logged (PII); both re-read the archive.
        archive_path: String,
    },
    /// An element that cannot be handed to the analysis at all (its path
    /// cannot cross the wire verbatim): listed with its reason, never
    /// dropped silently.
    #[serde(rename_all = "camelCase")]
    Unreadable {
        archive_name: String,
        message: String,
    },
}

/// Tagged outcome of `analyze_os_open_request` (the OS open channel — see
/// `ui-states.md#OS Open Contract`). `none` is the TOTAL silent no-op (no
/// pending intent — also the StrictMode-safe second answer after a one-shot
/// take); `multipleFiles` carries the frozen calm-limit copy; `analyzed`
/// COMPOSES the exact field set of [`ImportArtifactAnalysisDto::Analyzed`]
/// (same keys, same types — the review renders both identically) WITHOUT
/// touching that locked contract. Only TRANSPORT failures (the file became
/// unreadable) reject with `AppError` — the intent then STAYS pending so
/// `Réessayer` can replay it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OsOpenAnalysisDto {
    None,
    #[serde(rename_all = "camelCase")]
    MultipleFiles {
        message: String,
    },
    #[serde(rename_all = "camelCase")]
    Analyzed {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        /// The validated canonical content — present iff importable
        /// (`quality != unusable`). `None` ⇒ blocked (only `Abandonner`).
        #[serde(skip_serializing_if = "Option::is_none")]
        importable_content: Option<ImportableContentDto>,
        source_name: String,
        artifact_checksum: String,
    },
    /// An OS-opened structured ARCHIVE (.zip pack): the exact field set of
    /// the picker archive `analyzed` verdict under its own tag — the
    /// library routes it to the archive-creation machine.
    #[serde(rename_all = "camelCase")]
    Archive {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        #[serde(skip_serializing_if = "Option::is_none")]
        creatable_summary: Option<CreatableSummaryDto>,
        /// The archive's basename — the only name the surface renders.
        archive_name: String,
        /// The absolute path of the opened archive, carried ONLY to be
        /// passed back to `accept_structured_archive_creation` — NEVER
        /// rendered, persisted or logged (PII); the accept re-analyzes.
        archive_path: String,
    },
    /// SEVERAL pack archives opened in ONE gesture: the batch, as the list
    /// of the archives to analyze — the library routes it to the
    /// batch-creation machine.
    #[serde(rename_all = "camelCase")]
    Archives {
        archives: Vec<ArchiveBatchEntryDto>,
    },
}

impl OsOpenAnalysisDto {
    /// The `multipleFiles` calm limit, carrying its frozen copy.
    pub fn multiple_files() -> Self {
        Self::MultipleFiles {
            message: OS_OPEN_MULTIPLE_FILES_MESSAGE.to_string(),
        }
    }

    /// The calm limit of a gesture handing more pack archives than a batch
    /// holds — the `multipleFiles` wire variant, with its own frozen copy.
    pub fn too_many_archives() -> Self {
        Self::MultipleFiles {
            message: OS_OPEN_TOO_MANY_ARCHIVES_MESSAGE.to_string(),
        }
    }

    /// Map a domain archive analysis + the intent facts to the `archive`
    /// wire verdict — the picker mapping, re-tagged.
    pub fn archive(
        analysis: &StructuredFolderAnalysis,
        archive_name: String,
        archive_path: String,
    ) -> Self {
        let ArchiveCreationAnalysisDto::Analyzed {
            quality,
            state,
            findings,
            creatable_summary,
            archive_name,
            archive_path,
        } = ArchiveCreationAnalysisDto::analyzed(analysis, archive_name, archive_path)
        else {
            unreachable!("ArchiveCreationAnalysisDto::analyzed always returns Analyzed");
        };
        Self::Archive {
            quality,
            state,
            findings,
            creatable_summary,
            archive_name,
            archive_path,
        }
    }

    /// Map a domain analysis + its provenance metadata to the `analyzed`
    /// wire verdict — the SAME mapping as the dialog-import
    /// [`ImportArtifactAnalysisDto::analyzed`], field for field.
    pub fn analyzed(
        analysis: &ArtifactAnalysis,
        source_name: String,
        artifact_checksum: String,
    ) -> Self {
        Self::Analyzed {
            quality: quality_dto(analysis.quality),
            state: state_dto(analysis.state),
            findings: analysis
                .findings
                .iter()
                .map(ImportFindingDto::from_domain)
                .collect(),
            importable_content: analysis
                .importable
                .as_ref()
                .map(ImportableContentDto::from_domain),
            source_name,
            artifact_checksum,
        }
    }
}

// ===== Structured-folder creation (folder → new canonical story) =====

/// The creatable-content summary carried by an `analyzed` folder verdict:
/// what WILL be created if accepted — the (normalized) title, the node
/// count, the retained media and the discarded ones (by basename). The
/// per-file detail lives HERE only; the persisted findings stay aggregated
/// `(aspect, category)` pairs.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreatableSummaryDto {
    pub title: String,
    pub node_count: u32,
    pub retained_media: Vec<String>,
    pub discarded_media: Vec<String>,
}

/// Tagged outcome of `analyze_structured_folder_for_creation`: either the
/// typed recognition verdict (`analyzed`) or a cancelled dialog
/// (`cancelled`). A TRANSPORT failure rejects with `AppError` instead —
/// the functional verdict is NEVER an error.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StructuredCreationAnalysisDto {
    #[serde(rename_all = "camelCase")]
    Analyzed {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        /// Present iff creatable (`quality != unusable`). `None` ⇒ blocked
        /// (only `Abandonner`).
        #[serde(skip_serializing_if = "Option::is_none")]
        creatable_summary: Option<CreatableSummaryDto>,
        /// The folder's basename — the only name the surface renders.
        folder_name: String,
        /// The absolute path returned by the SYSTEM dialog, carried ONLY to
        /// be passed back to `accept_structured_creation`. NEVER rendered,
        /// NEVER persisted, NEVER logged (PII) — the accept phase grants it
        /// no authority (it re-analyzes the disk from zero).
        folder_path: String,
    },
    Cancelled,
}

impl StructuredCreationAnalysisDto {
    /// Map a domain folder analysis + the dialog facts to the `analyzed`
    /// wire verdict, with the FOLDER per-pair FR copy.
    pub fn analyzed(
        analysis: &StructuredFolderAnalysis,
        folder_name: String,
        folder_path: String,
    ) -> Self {
        Self::Analyzed {
            quality: quality_dto(analysis.quality),
            state: state_dto(analysis.state),
            findings: analysis
                .findings
                .iter()
                .map(ImportFindingDto::from_folder_domain)
                .collect(),
            creatable_summary: analysis.creatable.as_ref().map(|creatable| {
                let mut seen = std::collections::BTreeSet::new();
                let retained_media: Vec<String> = creatable
                    .retained_media
                    .iter()
                    .filter(|media| seen.insert(media.basename.clone()))
                    .map(|media| media.basename.clone())
                    .collect();
                CreatableSummaryDto {
                    // The summary shows what WILL be stored — the
                    // normalized title, exactly like the created row.
                    title: normalize_title(&creatable.title),
                    node_count: creatable.structure.nodes.len() as u32,
                    retained_media,
                    discarded_media: analysis.discarded_media.clone(),
                }
            }),
            folder_name,
            folder_path,
        }
    }
}

/// Input accepted by the `accept_structured_creation` Tauri command: the
/// folder path from a prior analysis, round-tripped verbatim. The accept
/// phase re-analyzes the disk from zero — the wire carries a POINTER, never
/// an authority. `deny_unknown_fields` keeps the boundary authoritative.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptStructuredCreationInputDto {
    pub folder_path: String,
}

/// Functional verdict of the structured-ARCHIVE analysis (`analyzed`) or a
/// user-cancelled picker (`cancelled`) — the folder DTO's exact shape with
/// the archive identity fields. A TRANSPORT failure rejects with
/// `AppError` instead; the functional verdict is NEVER an error.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ArchiveCreationAnalysisDto {
    #[serde(rename_all = "camelCase")]
    Analyzed {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        /// Present iff creatable (`quality != unusable`). `None` ⇒ blocked
        /// (only `Abandonner`).
        #[serde(skip_serializing_if = "Option::is_none")]
        creatable_summary: Option<CreatableSummaryDto>,
        /// The archive's basename — the only name the surface renders.
        archive_name: String,
        /// The absolute path returned by the SYSTEM dialog, carried ONLY to
        /// be passed back to `accept_structured_archive_creation`. NEVER
        /// rendered, NEVER persisted, NEVER logged (PII) — the accept phase
        /// grants it no authority (it re-analyzes the archive from zero).
        archive_path: String,
    },
    /// SEVERAL archives picked in the same dialog: the batch, as the list
    /// of the archives to analyze — nothing is read yet. Also the shape a
    /// batch dropped or opened through the OS takes under its own tag.
    #[serde(rename_all = "camelCase")]
    Archives {
        archives: Vec<ArchiveBatchEntryDto>,
    },
    Cancelled,
}

impl ArchiveCreationAnalysisDto {
    /// Map a domain analysis + the dialog facts to the `analyzed` wire
    /// verdict, with the ARCHIVE per-pair FR copy.
    pub fn analyzed(
        analysis: &StructuredFolderAnalysis,
        archive_name: String,
        archive_path: String,
    ) -> Self {
        Self::Analyzed {
            quality: quality_dto(analysis.quality),
            state: state_dto(analysis.state),
            findings: analysis
                .findings
                .iter()
                .map(ImportFindingDto::from_archive_domain)
                .collect(),
            creatable_summary: analysis.creatable.as_ref().map(|creatable| {
                let mut seen = std::collections::BTreeSet::new();
                let retained_media: Vec<String> = creatable
                    .retained_media
                    .iter()
                    .filter(|media| seen.insert(media.basename.clone()))
                    .map(|media| media.basename.clone())
                    .collect();
                CreatableSummaryDto {
                    title: normalize_title(&creatable.title),
                    node_count: creatable.structure.nodes.len() as u32,
                    retained_media,
                    discarded_media: analysis.discarded_media.clone(),
                }
            }),
            archive_name,
            archive_path,
        }
    }
}

/// Input accepted by the `accept_structured_archive_creation` Tauri
/// command: the archive path from a prior analysis, round-tripped
/// verbatim — a POINTER, never an authority (the accept re-analyzes).
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptArchiveCreationInputDto {
    pub archive_path: String,
}

/// Input accepted by the `analyze_structured_archive_at` Tauri command:
/// the path of ONE archive of a batch, as its batch entry carried it — a
/// POINTER, never an authority (the analysis reads the archive itself).
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalyzeArchiveAtInputDto {
    pub archive_path: String,
}

// ===== Drop channel (a file or folder dropped on the window) =====

/// Frozen calm-limit copy when one drop gesture hands SEVERAL elements
/// that are not all pack archives (`product-language.md`): the intent is
/// consumed, NOTHING is processed (neither the first element nor the
/// rest), and the frontend renders this Rust-carried copy VERBATIM
/// (`role="status"` — never a toast, never an error). Several PACK
/// ARCHIVES in one gesture are a batch, not a limit. A SISTER literal of
/// the OS-open multi-file copy, deliberately distinct (reopening ≠
/// dropping).
pub const DROP_MULTIPLE_ITEMS_MESSAGE: &str =
    "Rustory traite plusieurs éléments déposés ensemble seulement si ce sont tous des archives de pack. Dépose les autres éléments un par un.";

/// Frozen calm-limit copy when one drop gesture hands MORE pack archives
/// than a batch holds (`MAX_ARCHIVE_BATCH_ITEMS`): nothing is processed. It
/// names the bound and the gesture left.
pub const DROP_TOO_MANY_ARCHIVES_MESSAGE: &str =
    "Rustory traite au plus 100 archives de pack à la fois. Dépose-les en plusieurs fois.";

/// Tagged outcome of `analyze_drop_request` (the drop channel — see
/// `ui-states.md#Drop Intent Contract`). `none` is the TOTAL silent no-op
/// (no pending intent — also the StrictMode-safe second answer after a
/// one-shot take); `multipleItems` carries the frozen calm-limit copy;
/// `artifact` COMPOSES the exact field set of
/// [`ImportArtifactAnalysisDto::Analyzed`] (a dropped FILE feeds the same
/// import review, same keys, same types) and `folder` the exact field set
/// of [`StructuredCreationAnalysisDto::Analyzed`] (a dropped FOLDER feeds
/// the same creation review, `folderPath` doctrine included) — WITHOUT
/// touching those locked contracts. Only TRANSPORT failures (the element
/// became unreadable) reject with `AppError` — the intent then STAYS
/// pending so `Réessayer` can replay it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DropAnalysisDto {
    None,
    #[serde(rename_all = "camelCase")]
    MultipleItems {
        message: String,
    },
    #[serde(rename_all = "camelCase")]
    Artifact {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        /// The validated canonical content — present iff importable
        /// (`quality != unusable`). `None` ⇒ blocked (only `Abandonner`).
        #[serde(skip_serializing_if = "Option::is_none")]
        importable_content: Option<ImportableContentDto>,
        source_name: String,
        artifact_checksum: String,
    },
    #[serde(rename_all = "camelCase")]
    Folder {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        /// Present iff creatable (`quality != unusable`). `None` ⇒ blocked
        /// (only `Abandonner`).
        #[serde(skip_serializing_if = "Option::is_none")]
        creatable_summary: Option<CreatableSummaryDto>,
        /// The folder's basename — the only name the surface renders.
        folder_name: String,
        /// The absolute path of the dropped folder, carried ONLY to be
        /// passed back to `accept_structured_creation` — the unchanged
        /// folder-creation doctrine: NEVER rendered, NEVER persisted,
        /// NEVER logged (PII); the accept phase grants it no authority
        /// (re-analyzes from zero).
        folder_path: String,
    },
    /// A dropped structured ARCHIVE (.zip pack): the exact field set of
    /// the picker archive `analyzed` verdict under its own tag — the
    /// library routes it to the archive-creation machine (the drop
    /// replaces the picker, the folder-drop doctrine verbatim).
    #[serde(rename_all = "camelCase")]
    Archive {
        quality: ImportQualityDto,
        state: ImportStateDto,
        findings: Vec<ImportFindingDto>,
        #[serde(skip_serializing_if = "Option::is_none")]
        creatable_summary: Option<CreatableSummaryDto>,
        /// The archive's basename — the only name the surface renders.
        archive_name: String,
        /// The absolute path of the dropped archive, carried ONLY to be
        /// passed back to `accept_structured_archive_creation` — NEVER
        /// rendered, persisted or logged (PII); the accept re-analyzes.
        archive_path: String,
    },
    /// SEVERAL pack archives dropped in ONE gesture: the batch, as the list
    /// of the archives to analyze — the library routes it to the
    /// batch-creation machine.
    #[serde(rename_all = "camelCase")]
    Archives {
        archives: Vec<ArchiveBatchEntryDto>,
    },
}

impl DropAnalysisDto {
    /// The `multipleItems` calm limit, carrying its frozen copy.
    pub fn multiple_items() -> Self {
        Self::MultipleItems {
            message: DROP_MULTIPLE_ITEMS_MESSAGE.to_string(),
        }
    }

    /// The calm limit of a gesture handing more pack archives than a batch
    /// holds — the `multipleItems` wire variant, with its own frozen copy.
    pub fn too_many_archives() -> Self {
        Self::MultipleItems {
            message: DROP_TOO_MANY_ARCHIVES_MESSAGE.to_string(),
        }
    }

    /// Map a domain artifact analysis + its provenance metadata to the
    /// `artifact` wire verdict — the SAME mapping as the dialog-import
    /// [`ImportArtifactAnalysisDto::analyzed`], field for field.
    pub fn artifact(
        analysis: &ArtifactAnalysis,
        source_name: String,
        artifact_checksum: String,
    ) -> Self {
        Self::Artifact {
            quality: quality_dto(analysis.quality),
            state: state_dto(analysis.state),
            findings: analysis
                .findings
                .iter()
                .map(ImportFindingDto::from_domain)
                .collect(),
            importable_content: analysis
                .importable
                .as_ref()
                .map(ImportableContentDto::from_domain),
            source_name,
            artifact_checksum,
        }
    }

    /// Map a domain folder analysis + the drop facts to the `folder` wire
    /// verdict — the SAME mapping as the picker
    /// [`StructuredCreationAnalysisDto::analyzed`], field for field.
    pub fn folder(
        analysis: &StructuredFolderAnalysis,
        folder_name: String,
        folder_path: String,
    ) -> Self {
        let StructuredCreationAnalysisDto::Analyzed {
            quality,
            state,
            findings,
            creatable_summary,
            folder_name,
            folder_path,
        } = StructuredCreationAnalysisDto::analyzed(analysis, folder_name, folder_path)
        else {
            unreachable!("StructuredCreationAnalysisDto::analyzed always returns Analyzed");
        };
        Self::Folder {
            quality,
            state,
            findings,
            creatable_summary,
            folder_name,
            folder_path,
        }
    }

    /// Map a domain archive analysis + the drop facts to the `archive`
    /// wire verdict — the picker mapping, re-tagged.
    pub fn archive(
        analysis: &StructuredFolderAnalysis,
        archive_name: String,
        archive_path: String,
    ) -> Self {
        let ArchiveCreationAnalysisDto::Analyzed {
            quality,
            state,
            findings,
            creatable_summary,
            archive_name,
            archive_path,
        } = ArchiveCreationAnalysisDto::analyzed(analysis, archive_name, archive_path)
        else {
            unreachable!("ArchiveCreationAnalysisDto::analyzed always returns Analyzed");
        };
        Self::Archive {
            quality,
            state,
            findings,
            creatable_summary,
            archive_name,
            archive_path,
        }
    }
}

// ===== RSS external-source creation (feed → new canonical story) =====

/// Ceiling on one previewed item's `summary`, in Unicode scalar values —
/// a WIRE bound (the full cleaned text can reach 65 536 chars per item ×
/// 100 items; the preview only needs a readable excerpt). Truncation
/// appends an ellipsis.
pub const MAX_RSS_SUMMARY_CHARS: usize = 280;

/// The stable reference of one previewed feed item, round-tripped by the
/// frontend to `accept_rss_story_creation` and re-resolved from zero
/// against a FRESH fetch. The selector mirrors the domain [`RssItemRef`];
/// `fingerprint` is the canonical proof of the PREVIEWED content
/// ([`crate::domain::import::rss_item_fingerprint`]) — the accept
/// recomputes it on the fresh item and refuses any divergence (the wire
/// carries a pointer + a proof, never content). `deny_unknown_fields`
/// keeps the boundary authoritative on the way in.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RssItemRefDto {
    #[serde(rename_all = "camelCase")]
    Guid { guid: String, fingerprint: String },
    #[serde(rename_all = "camelCase")]
    TitleLink {
        title: String,
        link: Option<String>,
        fingerprint: String,
    },
}

impl RssItemRefDto {
    pub fn from_domain(reference: &RssItemRef, fingerprint: String) -> Self {
        match reference {
            RssItemRef::Guid(guid) => Self::Guid {
                guid: guid.clone(),
                fingerprint,
            },
            RssItemRef::TitleLink { title, link } => Self::TitleLink {
                title: title.clone(),
                link: link.clone(),
                fingerprint,
            },
        }
    }

    pub fn to_domain(&self) -> RssItemRef {
        match self {
            Self::Guid { guid, .. } => RssItemRef::Guid(guid.clone()),
            Self::TitleLink { title, link, .. } => RssItemRef::TitleLink {
                title: title.clone(),
                link: link.clone(),
            },
        }
    }

    /// The previewed-content proof carried by this reference.
    pub fn fingerprint(&self) -> &str {
        match self {
            Self::Guid { fingerprint, .. } => fingerprint,
            Self::TitleLink { fingerprint, .. } => fingerprint,
        }
    }
}

/// One selectable item of a previewed feed: the cleaned title (possibly
/// empty — the surface then leads with the summary), a bounded summary
/// excerpt, the enclosure fact, whether an artwork will be attached (the
/// item's own or the channel's) and the round-trip reference.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RssPreviewItemDto {
    pub title: String,
    pub summary: String,
    pub has_enclosure: bool,
    pub has_image: bool,
    pub item_ref: RssItemRefDto,
}

/// The typed outcome of `fetch_rss_source_preview`: the source HOST (the
/// only address fragment that ever crosses), the channel title (the
/// story title the accept will give, when the feed names one), the
/// selectable items in LISTENING order, the flow-level findings (RSS
/// per-pair copy) and the derived state. `blocked` is the
/// redundant-but-explicit branch flag — always coherent with `state` (the
/// TS guard refuses a divergence). A TRANSPORT failure rejects with
/// `RSS_SOURCE_UNREACHABLE` instead — the functional verdict is NEVER an
/// error.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RssPreviewDto {
    pub source_host: String,
    pub channel_title: Option<String>,
    pub items: Vec<RssPreviewItemDto>,
    pub findings: Vec<ImportFindingDto>,
    pub state: ImportStateDto,
    pub blocked: bool,
}

impl RssPreviewDto {
    /// Map a domain feed analysis + the validated host to the wire preview
    /// (RSS per-pair copy, bounded summaries, per-item references).
    pub fn from_analysis(
        source_host: String,
        analysis: &crate::domain::import::RssAnalysis,
    ) -> Self {
        Self {
            source_host,
            channel_title: analysis.channel_title.clone(),
            items: analysis
                .items
                .iter()
                .map(|item| RssPreviewItemDto {
                    title: item.title.clone(),
                    summary: truncate_rss_summary(&item.text),
                    has_enclosure: item.has_enclosure,
                    has_image: item.image_url.is_some() || analysis.channel_image_url.is_some(),
                    item_ref: RssItemRefDto::from_domain(
                        &crate::domain::import::rss_item_ref(item),
                        crate::domain::import::rss_item_fingerprint(item),
                    ),
                })
                .collect(),
            findings: analysis
                .findings
                .iter()
                .map(ImportFindingDto::from_rss_domain)
                .collect(),
            state: state_dto(analysis.state),
            blocked: analysis.is_blocked(),
        }
    }
}

/// Truncate a cleaned item text to the wire summary bound, appending an
/// ellipsis when something was cut.
fn truncate_rss_summary(text: &str) -> String {
    if text.chars().count() <= MAX_RSS_SUMMARY_CHARS {
        return text.to_string();
    }
    let mut truncated: String = text.chars().take(MAX_RSS_SUMMARY_CHARS).collect();
    truncated.push('…');
    truncated
}

/// Tagged outcome of `accept_rss_story_creation`: the created card + its
/// report, or the honest recoverable refusal (`sourceChanged` — the feed
/// diverged since the preview; NOTHING was created). The refusal is a
/// typed verdict, never an `AppError` (only transport rejects).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RssCreationOutcomeDto {
    #[serde(rename_all = "camelCase")]
    Created {
        story: crate::ipc::dto::StoryCardDto,
        report: Vec<ImportFindingDto>,
    },
    SourceChanged,
}

/// Tagged outcome of `accept_web_podcast_creation`: the created card + its
/// report, or the honest recoverable refusal (`sourceChanged` — the page
/// diverged since the preview; NOTHING was created). The refusal is a
/// typed verdict, never an `AppError` (only transport rejects).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WebCreationOutcomeDto {
    #[serde(rename_all = "camelCase")]
    Created {
        story: crate::ipc::dto::StoryCardDto,
        report: Vec<ImportFindingDto>,
    },
    SourceChanged,
}

/// The frozen user-facing label of a content-source kind
/// (`product-language.md`). Exhaustive match — adding a kind without
/// deciding its label is a compile error (the DTO tripwire pattern).
pub fn content_source_label(kind: ContentSourceKind) -> &'static str {
    match kind {
        ContentSourceKind::Rss => "Flux RSS",
        ContentSourceKind::Atom => "Flux Atom",
        ContentSourceKind::JsonFeed => "Flux JSON Feed",
        ContentSourceKind::Web => "Page web",
    }
}

/// The frozen disabled-entry reason of an activation state — `None` for
/// an enabled line (an active entry carries the activation marker, not a
/// reason). Exhaustive match (tripwire): a new activation state cannot
/// ship without deciding its reason copy.
pub fn content_source_reason(activation: ContentSourceActivation) -> Option<&'static str> {
    match activation {
        ContentSourceActivation::Enabled => None,
        ContentSourceActivation::NotActivated => {
            Some("Source indisponible: non activée dans la distribution officielle")
        }
        ContentSourceActivation::BlockedByPolicy => {
            Some("Source indisponible: bloquée par la politique de distribution")
        }
    }
}

/// The frozen entry-level activation marker of an ENABLED line — `None`
/// otherwise (a non-enabled line carries its reason instead). Carried by
/// the policy DTO so EVERY surface rendering the marker (the creation
/// dialog, the support-profile screen) renders the SAME Rust-owned copy
/// verbatim — never a re-typed frontend literal. Exhaustive match
/// (tripwire).
pub fn content_source_activation_marker(
    activation: ContentSourceActivation,
) -> Option<&'static str> {
    match activation {
        ContentSourceActivation::Enabled => Some("Activée par la distribution officielle"),
        ContentSourceActivation::NotActivated | ContentSourceActivation::BlockedByPolicy => None,
    }
}

/// One serialized line of the content-source policy: the closed wire tags
/// (`kind`, `activation`), the frozen label, and EXACTLY ONE of — the
/// frozen entry-level activation marker on an enabled line, or the frozen
/// disabled-entry reason on a non-enabled one (each key is OMITTED
/// otherwise, and the TS guard refuses any incoherence). Every copy is
/// Rust-authoritative: the frontend renders these strings verbatim and
/// never recomposes them.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContentSourceDto {
    pub kind: &'static str,
    pub label: &'static str,
    pub activation: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activation_marker: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

/// The serialized content-source policy: every line of the received
/// matrix, in its stable order (`read_content_source_policy` hands the
/// official matrix; tests may serialize custom ones).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContentSourcePolicyDto {
    pub sources: Vec<ContentSourceDto>,
}

impl ContentSourcePolicyDto {
    /// Map a content-source matrix to its wire policy (tags, frozen
    /// labels, frozen reasons).
    pub fn from_lines(lines: &[ContentSourceLine]) -> Self {
        Self {
            sources: lines
                .iter()
                .map(|line| ContentSourceDto {
                    kind: line.kind.wire_tag(),
                    label: content_source_label(line.kind),
                    activation: line.activation.wire_tag(),
                    activation_marker: content_source_activation_marker(line.activation),
                    reason: content_source_reason(line.activation),
                })
                .collect(),
        }
    }
}

/// The persisted shape of one attention finding inside
/// `story_local_imports.findings_summary` — `(aspect, category)` codes
/// only, NEVER the localized message (re-derived at read time, so the
/// stored JSON is PII-free and i18n-stable). `deny_unknown_fields` guards
/// against a drifting stored shape.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredImportFinding {
    pub aspect: ImportAspectDto,
    pub category: ImportCategoryDto,
}

/// The durable DB tag stored in `story_local_imports.import_state` for a
/// persistable import state. `recognized` / `partial` / `needs_review` are
/// written at import time; `resolved` is written by the write-path review
/// resolution ONLY (`application::story::review`). `Blocked` (never
/// imported) is unreachable here and falls back to `needs_review` so a
/// future code path passes the CHECK rather than corrupting the row.
pub fn state_db_tag(state: ImportState) -> &'static str {
    match state {
        ImportState::Recognized => "recognized",
        ImportState::Partial => "partial",
        ImportState::Resolved => "resolved",
        ImportState::NeedsReview | ImportState::Blocked => "needs_review",
    }
}

/// Parse a stored `story_local_imports.import_state` tag into its wire DTO.
/// An unknown tag yields `None` so the overview read degrades a corrupt
/// provenance row to a native card instead of failing the whole read.
pub fn import_state_dto_from_tag(tag: &str) -> Option<ImportStateDto> {
    match tag {
        "recognized" => Some(ImportStateDto::Recognized),
        "partial" => Some(ImportStateDto::Partial),
        "needs_review" => Some(ImportStateDto::NeedsReview),
        "resolved" => Some(ImportStateDto::Resolved),
        _ => None,
    }
}

pub fn quality_dto(quality: RecognitionQuality) -> ImportQualityDto {
    match quality {
        RecognitionQuality::Clean => ImportQualityDto::Clean,
        RecognitionQuality::Partial => ImportQualityDto::Partial,
        RecognitionQuality::Unusable => ImportQualityDto::Unusable,
    }
}

pub fn state_dto(state: ImportState) -> ImportStateDto {
    match state {
        ImportState::Recognized => ImportStateDto::Recognized,
        ImportState::Partial => ImportStateDto::Partial,
        ImportState::NeedsReview => ImportStateDto::NeedsReview,
        ImportState::Blocked => ImportStateDto::Blocked,
        ImportState::Resolved => ImportStateDto::Resolved,
    }
}

pub fn aspect_dto(aspect: RecognitionAspect) -> ImportAspectDto {
    match aspect {
        RecognitionAspect::Envelope => ImportAspectDto::Envelope,
        RecognitionAspect::FormatVersion => ImportAspectDto::FormatVersion,
        RecognitionAspect::SchemaVersion => ImportAspectDto::SchemaVersion,
        RecognitionAspect::Structure => ImportAspectDto::Structure,
        RecognitionAspect::Integrity => ImportAspectDto::Integrity,
        RecognitionAspect::Title => ImportAspectDto::Title,
        RecognitionAspect::Timestamps => ImportAspectDto::Timestamps,
        RecognitionAspect::Media => ImportAspectDto::Media,
        RecognitionAspect::MediaSize => ImportAspectDto::MediaSize,
        RecognitionAspect::MediaCount => ImportAspectDto::MediaCount,
        RecognitionAspect::Source => ImportAspectDto::Source,
    }
}

pub fn category_dto(category: RecognitionCategory) -> ImportCategoryDto {
    match category {
        RecognitionCategory::Recognized => ImportCategoryDto::Recognized,
        RecognitionCategory::Ambiguous => ImportCategoryDto::Ambiguous,
        RecognitionCategory::Missing => ImportCategoryDto::Missing,
        RecognitionCategory::Blocking => ImportCategoryDto::Blocking,
    }
}

impl ImportFindingDto {
    /// Map a domain finding to its wire shape, generating the single
    /// canonical FR message for its `(aspect, category)` pair.
    pub fn from_domain(finding: &RecognitionFinding) -> Self {
        let aspect = aspect_dto(finding.aspect);
        let category = category_dto(finding.category);
        Self {
            aspect,
            category,
            message: finding_message(aspect, category).to_string(),
        }
    }

    /// The structured-folder variant: same discriminants, the FOLDER
    /// per-pair FR copy ([`structured_folder_finding_message`]).
    pub fn from_folder_domain(finding: &RecognitionFinding) -> Self {
        let aspect = aspect_dto(finding.aspect);
        let category = category_dto(finding.category);
        Self {
            aspect,
            category,
            message: structured_folder_finding_message(aspect, category).to_string(),
        }
    }

    /// The structured-ARCHIVE variant: same discriminants, the archive
    /// per-pair FR copy ([`structured_archive_finding_message`]) — unless
    /// the finding carries a copy of its own, which then says what the
    /// pair alone cannot (an archive that holds a CIPHERED device pack is
    /// an envelope block like any other, with another reason).
    pub fn from_archive_domain(finding: &RecognitionFinding) -> Self {
        let aspect = aspect_dto(finding.aspect);
        let category = category_dto(finding.category);
        Self {
            aspect,
            category,
            message: finding.message.clone().unwrap_or_else(|| {
                structured_archive_finding_message(aspect, category).to_string()
            }),
        }
    }

    /// The RSS-ingestion variant: same discriminants, the RSS per-pair FR
    /// copy ([`rss_finding_message`]).
    pub fn from_rss_domain(finding: &RecognitionFinding) -> Self {
        let aspect = aspect_dto(finding.aspect);
        let category = category_dto(finding.category);
        Self {
            aspect,
            category,
            message: rss_finding_message(aspect, category).to_string(),
        }
    }
}

/// The `(media, ambiguous)` copy as it was written while the size of a media
/// was one of its possible causes — kept VERBATIM for the summaries
/// persisted back then: nobody recorded which of the three causes applied,
/// so the report of such a story keeps saying exactly what it said.
pub const LEGACY_MEDIA_UNUSABLE_COPY: &str = "Certains fichiers audio ou image référencés ne sont pas utilisables (format non reconnu, fichier trop volumineux ou nom invalide). L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.";

/// The `(media, ambiguous)` copy of the flows that judge the size on its
/// own line (structured folder, structured archive): a media left out HERE
/// is never left out for its size.
pub const MEDIA_UNUSABLE_COPY: &str = "Certains fichiers audio ou image référencés ne sont pas utilisables (format non reconnu ou nom invalide). L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.";

// The size-aware copies carry their bound, spelled from the very constant
// the analysis applies and in the decimal units of the send and export
// refusals (`134 Mo`, `34,4 Go`): a bound that moves takes its copy with it.

/// Structured folder — a media over the per-file bound, left out. The
/// editor's attach has the same bound: a lighter file can be added there.
static FOLDER_MEDIA_OVERSIZE_COPY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "Certains fichiers audio ou image référencés dépassent la taille autorisée ({} par fichier). L'histoire sera créée sans eux ; tu pourras ajouter des fichiers plus légers dans l'éditeur.",
        format_device_bytes(MAX_FOLDER_MEDIA_BYTES)
    )
});

/// Structured folder — the retained media together over the aggregate
/// bound: nothing is created.
static FOLDER_MEDIA_TOTAL_OVERSIZE_COPY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "Les fichiers audio et image référencés dépassent ensemble la taille autorisée ({}). Allège le dossier (moins de médias ou des fichiers plus légers) puis relance l'analyse.",
        format_device_bytes(MAX_FOLDER_TOTAL_MEDIA_BYTES)
    )
});

/// Structured archive — a media over the per-media bound, left out. The
/// story keeps its archive (it is sent from it): the gesture that keeps the
/// media is to replace it IN the archive, not in the editor.
static ARCHIVE_MEDIA_OVERSIZE_COPY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "Certains fichiers audio ou image référencés dépassent la taille autorisée ({} par fichier). L'histoire sera créée sans eux ; pour les garder, remplace-les dans l'archive par des fichiers plus légers puis relance l'analyse.",
        format_device_bytes(MAX_ARCHIVE_MEDIA_BYTES)
    )
});

/// Structured archive — the retained media together over the aggregate
/// bound: nothing is created.
static ARCHIVE_MEDIA_TOTAL_OVERSIZE_COPY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "Les fichiers audio et image référencés dépassent ensemble la taille autorisée ({}). Allège l'archive (moins de médias ou des fichiers plus légers) puis relance l'analyse.",
        format_device_bytes(MAX_ARCHIVE_TOTAL_MEDIA_BYTES)
    )
});

// The count-aware copies carry their bound too, spelled in digits from the
// very constant the analysis applies. A count reason only ever blocks (no
// media is read beyond the bound), so each copy closes on its gesture.

/// Structured folder — more distinct referenced media than the reference
/// bound: nothing is created. The editor has no such bound, so the media
/// taken out of the manifest can be added there once the story exists.
static FOLDER_MEDIA_COUNT_COPY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "Les fichiers audio et image référencés dépassent le nombre autorisé ({MAX_FOLDER_MEDIA_FILES} fichiers différents). Réduis le nombre de médias référencés par le manifest puis relance l'analyse ; tu pourras ajouter les autres dans l'éditeur."
    )
});

/// Structured archive — more distinct referenced media than the reference
/// bound: nothing is created. The story would be sent from its archive, so
/// the gesture is on the pack itself — never in the editor.
static ARCHIVE_MEDIA_COUNT_COPY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "Les fichiers audio et image référencés dépassent le nombre autorisé ({MAX_ARCHIVE_MEDIA_FILES} fichiers différents). Réduis le nombre de médias de l'archive (par exemple en répartissant le pack sur plusieurs archives) puis relance l'analyse."
    )
});

/// Single canonical FR copy per `(aspect, category)` — never two wordings
/// for one pair WITHIN a flow. Mirrors `docs/architecture/ui-states.md#Local
/// Artifact Import Contract`; the `media` pairs mirror
/// `product-language.md#Structured-folder recognition copy`. The folder
/// and the archive flows override the pairs whose wording is their own
/// through [`structured_folder_finding_message`] and
/// [`structured_archive_finding_message`].
pub fn finding_message(aspect: ImportAspectDto, category: ImportCategoryDto) -> &'static str {
    use ImportAspectDto as A;
    use ImportCategoryDto as C;
    match (aspect, category) {
        (A::Envelope, C::Recognized) => "L'enveloppe de l'artefact est valide.",
        (A::Envelope, _) => "Le fichier n'est pas un artefact Rustory valide.",
        (A::FormatVersion, C::Recognized) => "La version de format de l'artefact est prise en charge.",
        (A::FormatVersion, _) => {
            "La version de format de cet artefact n'est pas prise en charge par cette version de Rustory."
        }
        (A::SchemaVersion, C::Recognized) => "La version de schéma de l'histoire est prise en charge.",
        (A::SchemaVersion, _) => {
            "Cette histoire utilise un format plus récent que celui pris en charge par cette version de Rustory."
        }
        (A::Structure, C::Recognized) => "La structure interne de l'histoire est reconnue.",
        (A::Structure, _) => "La structure interne de l'histoire est illisible ou incohérente.",
        (A::Integrity, C::Recognized) => "L'intégrité de l'histoire est vérifiée (empreinte conforme).",
        (A::Integrity, _) => {
            "Les données de l'histoire ont changé de façon inattendue (corruption détectée)."
        }
        (A::Title, C::Recognized) => "Le titre de l'histoire est valide.",
        (A::Title, C::Ambiguous) => {
            "Le titre a été normalisé à l'import (espaces ou caractères ajustés)."
        }
        (A::Title, _) => "Le titre enregistré de l'histoire n'est pas valide.",
        (A::Timestamps, C::Recognized) => "Les dates de l'histoire sont au format attendu.",
        (A::Timestamps, _) => {
            "Une date de l'histoire n'a pas le format attendu ; elle a été conservée telle quelle."
        }
        // `media` pairs — the structured-FOLDER flow's copy (it delegates
        // here; the archive flow words its own pairs, an archive is not a
        // folder). It lives in the shared table so a persisted `(media, …)`
        // pair re-rendered through the shared path never panics nor falls
        // back empty.
        (A::Media, C::Recognized) => {
            "Tous les fichiers audio et image référencés par le dossier sont présents et reconnus."
        }
        (A::Media, C::Missing) => {
            "Certains fichiers audio ou image référencés par le dossier sont introuvables. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
        }
        // No flow emits `(media, blocking)` — the defensive copy stays
        // COHERENT with its chip (a real block promises no creation) in
        // case a persisted/forged summary carries the pair.
        (A::Media, C::Blocking) => "Un média référencé par le dossier bloque la création.",
        // The copy of a report written BEFORE the size had an aspect of its
        // own: it lists the size among its possible causes because, back
        // then, it could be one. The folder and the archive flows override
        // it for what they analyze today (the size is named on the
        // `mediaSize` line); it stays the copy of the summaries persisted
        // before ([`LEGACY_MEDIA_UNUSABLE_COPY`]).
        (A::Media, C::Ambiguous) => LEGACY_MEDIA_UNUSABLE_COPY,
        // `mediaSize` pairs — the folder and the archive flows own the
        // living copies, each with ITS bounds
        // ([`structured_folder_finding_message`],
        // [`structured_archive_finding_message`]). The copies below name no
        // figure: they keep a pair renderable through a flow that has no
        // bound to name, without a panic and without promising anything.
        (A::MediaSize, C::Recognized) => {
            "Aucun fichier audio ou image référencé ne dépasse la taille autorisée."
        }
        (A::MediaSize, C::Ambiguous) => {
            "Certains fichiers audio ou image référencés dépassent la taille autorisée. L'histoire sera créée sans eux."
        }
        (A::MediaSize, C::Missing) => {
            "La taille des fichiers audio et image référencés n'a pas pu être vérifiée."
        }
        (A::MediaSize, C::Blocking) => {
            "Les fichiers audio et image référencés dépassent ensemble la taille autorisée."
        }
        // `mediaCount` pairs — only `(mediaCount, blocking)` is ever
        // emitted, by the folder and the archive flows, each naming ITS
        // bound ([`structured_folder_finding_message`],
        // [`structured_archive_finding_message`]), and no summary Rustory
        // stores carries the aspect (it only ever blocks, and a blocked
        // verdict is never persisted). The copies below name no figure, for
        // the same reason as the `mediaSize` ones: a foreign or forged pair
        // stays renderable through a flow that has no bound to name,
        // without a panic and without promising anything.
        (A::MediaCount, C::Recognized) => {
            "Les fichiers audio et image référencés ne dépassent pas le nombre autorisé."
        }
        (A::MediaCount, C::Ambiguous | C::Missing) => {
            "Le nombre de fichiers audio et image référencés n'a pas pu être vérifié."
        }
        (A::MediaCount, C::Blocking) => {
            "Les fichiers audio et image référencés dépassent le nombre autorisé."
        }
        // `source` pairs — the RSS ingestion flow owns the living copy
        // ([`rss_finding_message`]); only its `(source, ambiguous)` pair is
        // ever emitted. The defensive copies below keep a persisted/forged
        // pair renderable through the shared path without a panic and
        // without promising anything.
        (A::Source, C::Ambiguous) => {
            "Contenu ingéré depuis une source externe (RSS). Relis le texte et complète l'histoire avant de l'utiliser."
        }
        (A::Source, C::Recognized) => "La provenance de cette histoire a été enregistrée.",
        (A::Source, C::Missing) => "La provenance de cette histoire n'a pas pu être établie.",
        (A::Source, C::Blocking) => "La provenance de cette histoire bloque la création.",
    }
}

/// The RSS-INGESTION per-pair FR copy (frozen in
/// `product-language.md#RSS ingestion copy`). The RSS flow owns the wording
/// of every pair it emits — it speaks of a feed, an episode and an
/// ingestion; the BLOCKING pairs ARE the feed verdicts, each carrying the
/// corrective gesture. Every other pair delegates to the shared table.
/// Used by the RSS preview/creation DTOs AND by the durable card report
/// when the provenance's `source_format` is `rss`.
pub fn rss_finding_message(aspect: ImportAspectDto, category: ImportCategoryDto) -> &'static str {
    use ImportAspectDto as A;
    use ImportCategoryDto as C;
    match (aspect, category) {
        (A::Envelope, C::Recognized) => "Le flux RSS est lisible.",
        (A::Envelope, C::Ambiguous | C::Missing | C::Blocking) => {
            "Ce contenu n'est pas un flux RSS lisible. Relance la récupération du flux."
        }
        (A::FormatVersion, C::Recognized) => "Le flux est au format RSS 2.0 supporté.",
        (A::FormatVersion, C::Ambiguous | C::Missing | C::Blocking) => {
            "Ce flux n'est pas au format RSS supporté. Relance la récupération du flux."
        }
        (A::Title, C::Recognized) => "Le titre de l'épisode est valide.",
        (A::Title, C::Ambiguous | C::Missing | C::Blocking) => {
            "Le titre de l'épisode était absent ou a été ajusté à l'ingestion. Vérifie le titre de l'histoire dans l'éditeur."
        }
        (A::Structure, C::Recognized) => "Le texte de l'épisode est reconnu.",
        (A::Structure, C::Ambiguous) => {
            "Le texte de l'épisode était absent ou a été ajusté à l'ingestion (balises HTML retirées, blancs ou longueur réduits). Relis le texte dans l'éditeur."
        }
        (A::Structure, C::Missing | C::Blocking) => {
            "Ce flux ne contient aucun épisode exploitable. Relance la récupération du flux."
        }
        (A::Media, C::Missing) => {
            "Le média distant référencé par la source n'a pas été récupéré. Ajoute le média manuellement dans l'éditeur."
        }
        _ => finding_message(aspect, category),
    }
}

/// The STRUCTURED-FOLDER per-pair FR copy (frozen in
/// `product-language.md#Structured-folder recognition copy`). The folder
/// flow owns the wording of the shared-aspect pairs that speak of a
/// manifest and a creation (`Envelope`, `FormatVersion`, `Title`,
/// `Structure`) — the `.rustory` copy keeps speaking of an artifact and an
/// import —, of the `mediaSize` and `mediaCount` pairs that name ITS
/// bounds, and of the `media` ambiguity (never a size reason here); every
/// other pair delegates to the shared table. Used by the folder analysis
/// DTO AND by the durable card report when the provenance's `source_format`
/// is `structured-folder`.
pub fn structured_folder_finding_message(
    aspect: ImportAspectDto,
    category: ImportCategoryDto,
) -> &'static str {
    use ImportAspectDto as A;
    use ImportCategoryDto as C;
    match (aspect, category) {
        (A::Envelope, C::Recognized) => "Le manifest histoire.json est présent et lisible.",
        (A::Envelope, C::Ambiguous | C::Missing | C::Blocking) => {
            "Le dossier ne contient pas de manifest histoire.json lisible. Corrige le dossier puis relance l'analyse."
        }
        (A::FormatVersion, C::Recognized) => "La version de format du manifest est prise en charge.",
        (A::FormatVersion, C::Ambiguous | C::Missing | C::Blocking) => {
            "La version de format de ce manifest n'est pas prise en charge par cette version de Rustory. Corrige le manifest puis relance l'analyse."
        }
        (A::Title, C::Ambiguous) => {
            "Le titre a été normalisé à la création (espaces ou caractères ajustés)."
        }
        (A::Title, C::Missing | C::Blocking) => {
            "Le titre du manifest est manquant ou n'est pas valide. Corrige le manifest puis relance l'analyse."
        }
        (A::Structure, C::Recognized) => "La structure de l'histoire est reconnue.",
        (A::Structure, C::Ambiguous) => {
            "La structure contient un champ inattendu ou un lien d'option vers un nœud inconnu ; l'histoire sera créée telle quelle et tu pourras corriger dans l'éditeur."
        }
        (A::Structure, C::Missing | C::Blocking) => {
            "La structure du manifest est incomplète ou incohérente. Corrige le manifest puis relance l'analyse."
        }
        (A::Media, C::Ambiguous) => MEDIA_UNUSABLE_COPY,
        (A::MediaSize, C::Ambiguous) => FOLDER_MEDIA_OVERSIZE_COPY.as_str(),
        (A::MediaSize, C::Blocking) => FOLDER_MEDIA_TOTAL_OVERSIZE_COPY.as_str(),
        (A::MediaCount, C::Blocking) => FOLDER_MEDIA_COUNT_COPY.as_str(),
        _ => finding_message(aspect, category),
    }
}

/// The structured-ARCHIVE per-pair FR copy (frozen in
/// `product-language.md#Structured-archive recognition copy`): the PACK
/// wording — an archive carries a pack either as a `story.json` descriptor
/// or as the files of a device pack in the clear, and a copy that named
/// only the first would lie about the second —, the `media` pairs that
/// speak of presence — an archive is not a folder: its PACK references
/// files that
/// are, or are not, IN THE ARCHIVE —, the `media` ambiguity (never a size
/// reason here) and the `mediaSize` and `mediaCount` pairs that name ITS
/// bounds. Every other pair delegates to the shared table. Used by the
/// archive analysis DTO AND by the card report of an archive story — the
/// one returned at creation and the durable one, picked by the provenance's
/// `source_format = 'structured-archive'`.
pub fn structured_archive_finding_message(
    aspect: ImportAspectDto,
    category: ImportCategoryDto,
) -> &'static str {
    use ImportAspectDto as A;
    use ImportCategoryDto as C;
    match (aspect, category) {
        (A::Envelope, C::Recognized) => "Le pack de l'archive est présent et lisible.",
        (A::Envelope, C::Ambiguous | C::Missing | C::Blocking) => {
            "L'archive ne contient pas de pack lisible : ni descripteur story.json, ni fichiers de pack en clair. Corrige l'archive puis relance l'analyse."
        }
        (A::Title, C::Ambiguous) => {
            "Le titre a été complété ou normalisé à la création (titre absent du pack ou espaces ajustés)."
        }
        (A::Title, C::Missing | C::Blocking) => {
            "Le titre du pack est manquant ou n'est pas valide. Corrige l'archive puis relance l'analyse."
        }
        (A::Structure, C::Recognized) => {
            "La structure du pack est reconnue et convertie en histoire."
        }
        (A::Structure, C::Ambiguous) => {
            "La structure du pack contient des références incomplètes ; l'histoire sera créée telle quelle et tu pourras corriger dans l'éditeur."
        }
        (A::Structure, C::Missing | C::Blocking) => {
            "La structure du pack est incomplète ou incohérente. Corrige l'archive puis relance l'analyse."
        }
        (A::Media, C::Recognized) => {
            "Tous les fichiers audio et image référencés par le pack sont présents dans l'archive et reconnus."
        }
        (A::Media, C::Ambiguous) => MEDIA_UNUSABLE_COPY,
        (A::Media, C::Missing) => {
            "Certains fichiers audio ou image référencés par le pack sont introuvables dans l'archive. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
        }
        // No flow emits `(media, blocking)` — the archive's own defensive
        // copy, coherent with its chip like the shared one, so a
        // persisted/forged pair never makes an archive report speak of a
        // folder.
        (A::Media, C::Blocking) => "Un média référencé par le pack bloque la création.",
        (A::MediaSize, C::Ambiguous) => ARCHIVE_MEDIA_OVERSIZE_COPY.as_str(),
        (A::MediaSize, C::Blocking) => ARCHIVE_MEDIA_TOTAL_OVERSIZE_COPY.as_str(),
        (A::MediaCount, C::Blocking) => ARCHIVE_MEDIA_COUNT_COPY.as_str(),
        _ => finding_message(aspect, category),
    }
}

/// Serialize the FULL per-aspect report of an analysis into the compact
/// JSON stored in `story_local_imports.findings_summary`. Returns `None`
/// for a clean import (all aspects recognized ⇒ no marker, no report, NULL
/// column). When there IS at least one point of attention, EVERY aspect is
/// stored — recognized AND attention — so the durable on-demand report can
/// show the global outcome + the recognized elements + the points of
/// attention after a restart, not just the attention items (§5).
pub fn serialize_findings_summary(findings: &[RecognitionFinding]) -> Option<String> {
    if findings
        .iter()
        .all(|f| f.category == RecognitionCategory::Recognized)
    {
        return None;
    }
    let report: Vec<StoredImportFinding> = findings
        .iter()
        .map(|f| StoredImportFinding {
            aspect: aspect_dto(f.aspect),
            category: category_dto(f.category),
        })
        .collect();
    // Serializing a small `Vec` of plain enums cannot fail in practice.
    serde_json::to_string(&report).ok()
}

/// Reconstruct the on-demand report (with each aspect's canonical message)
/// from a stored `findings_summary` JSON — the FULL per-aspect report
/// (recognized + attention). A malformed summary degrades to an empty list
/// (the marker still shows from the state column; the report is just empty)
/// — never a hard failure of the overview read.
pub fn import_findings_from_summary(summary: &str) -> Vec<ImportFindingDto> {
    findings_from_summary_with(summary, finding_message)
}

/// The structured-folder variant of [`import_findings_from_summary`]: the
/// same stored pairs, re-rendered with the FOLDER per-pair copy. The
/// projection picks it by the provenance's `source_format` so a folder
/// story's durable card report speaks of a manifest, never of an artifact.
/// A summary persisted before the size had its own aspect keeps its copy
/// ([`size_aware_findings_from_summary`]).
pub fn folder_import_findings_from_summary(summary: &str) -> Vec<ImportFindingDto> {
    size_aware_findings_from_summary(summary, structured_folder_finding_message)
}

/// The structured-archive variant of [`import_findings_from_summary`]: the
/// same stored pairs, re-rendered with the ARCHIVE per-pair copy. Picked by
/// the provenance's `source_format = 'structured-archive'` so an archive
/// story's durable card report speaks of its descriptor — never of a
/// manifest it does not have, nor of an artifact. A summary persisted
/// before the size had its own aspect keeps its copy
/// ([`size_aware_findings_from_summary`]).
pub fn archive_import_findings_from_summary(summary: &str) -> Vec<ImportFindingDto> {
    size_aware_findings_from_summary(summary, structured_archive_finding_message)
}

/// Re-render the stored summary of a flow that judges the media size on its
/// own line (structured folder, structured archive).
///
/// Such a flow stores a `mediaSize` pair in EVERY summary that carries a
/// `media` pair — the two findings are emitted together. A summary with a
/// `media` pair and NO `mediaSize` pair was therefore persisted before the
/// size had its aspect: its `(media, ambiguous)` pair could then mean a
/// media left out for its size, and nobody recorded which cause applied.
/// It keeps the copy it was written under ([`LEGACY_MEDIA_UNUSABLE_COPY`]),
/// which still lists the size among the possible causes — the summary stays
/// as readable, and as true, as the day it was stored.
fn size_aware_findings_from_summary(
    summary: &str,
    message: fn(ImportAspectDto, ImportCategoryDto) -> &'static str,
) -> Vec<ImportFindingDto> {
    let mut findings = findings_from_summary_with(summary, message);
    let judged_the_size = findings
        .iter()
        .any(|finding| finding.aspect == ImportAspectDto::MediaSize);
    if !judged_the_size {
        for finding in &mut findings {
            if (finding.aspect, finding.category)
                == (ImportAspectDto::Media, ImportCategoryDto::Ambiguous)
            {
                finding.message = LEGACY_MEDIA_UNUSABLE_COPY.to_string();
            }
        }
    }
    findings
}

/// The RSS variant of [`import_findings_from_summary`]: the same stored
/// pairs, re-rendered with the RSS per-pair copy. Picked by the
/// provenance's `source_format = 'rss'` so an ingested story's durable
/// card report speaks of a feed and an episode.
pub fn rss_import_findings_from_summary(summary: &str) -> Vec<ImportFindingDto> {
    findings_from_summary_with(summary, rss_finding_message)
}

fn findings_from_summary_with(
    summary: &str,
    message: fn(ImportAspectDto, ImportCategoryDto) -> &'static str,
) -> Vec<ImportFindingDto> {
    serde_json::from_str::<Vec<StoredImportFinding>>(summary)
        .unwrap_or_default()
        .into_iter()
        .map(|stored| ImportFindingDto {
            aspect: stored.aspect,
            category: stored.category,
            message: message(stored.aspect, stored.category).to_string(),
        })
        .collect()
}

/// The FULL per-aspect report of an analysis as wire DTOs with their
/// canonical messages — the `importReport` carried on a freshly imported
/// Story Card, built directly without the storage round-trip. Empty for a
/// clean import (no marker, no report).
pub fn import_report_dto(findings: &[RecognitionFinding]) -> Vec<ImportFindingDto> {
    if findings
        .iter()
        .all(|f| f.category == RecognitionCategory::Recognized)
    {
        return Vec::new();
    }
    findings.iter().map(ImportFindingDto::from_domain).collect()
}

/// The structured-folder variant of [`import_report_dto`] — same rules,
/// the FOLDER per-pair copy.
pub fn folder_import_report_dto(findings: &[RecognitionFinding]) -> Vec<ImportFindingDto> {
    if findings
        .iter()
        .all(|f| f.category == RecognitionCategory::Recognized)
    {
        return Vec::new();
    }
    findings
        .iter()
        .map(ImportFindingDto::from_folder_domain)
        .collect()
}

/// The structured-archive variant of [`import_report_dto`] — same rules,
/// the ARCHIVE per-pair copy.
pub fn archive_import_report_dto(findings: &[RecognitionFinding]) -> Vec<ImportFindingDto> {
    if findings
        .iter()
        .all(|f| f.category == RecognitionCategory::Recognized)
    {
        return Vec::new();
    }
    findings
        .iter()
        .map(ImportFindingDto::from_archive_domain)
        .collect()
}

/// The RSS variant of [`import_report_dto`] — same rules, the RSS per-pair
/// copy. In practice never empty: every ingestion carries the nominal
/// `(source, ambiguous)` finding.
pub fn rss_import_report_dto(findings: &[RecognitionFinding]) -> Vec<ImportFindingDto> {
    if findings
        .iter()
        .all(|f| f.category == RecognitionCategory::Recognized)
    {
        return Vec::new();
    }
    findings
        .iter()
        .map(ImportFindingDto::from_rss_domain)
        .collect()
}

impl ImportableContentDto {
    pub fn from_domain(content: &ImportableContent) -> Self {
        Self {
            title: content.title.clone(),
            structure_json: content.structure_json.clone(),
            content_checksum: content.content_checksum.clone(),
            created_at: content.created_at.clone(),
            updated_at: content.updated_at.clone(),
        }
    }
}

impl ImportArtifactAnalysisDto {
    /// Map a domain analysis + its provenance metadata to the `analyzed`
    /// wire verdict (generating every finding's canonical message).
    pub fn analyzed(
        analysis: &ArtifactAnalysis,
        source_name: String,
        artifact_checksum: String,
    ) -> Self {
        Self::Analyzed {
            quality: quality_dto(analysis.quality),
            state: state_dto(analysis.state),
            findings: analysis
                .findings
                .iter()
                .map(ImportFindingDto::from_domain)
                .collect(),
            importable_content: analysis
                .importable
                .as_ref()
                .map(ImportableContentDto::from_domain),
            source_name,
            artifact_checksum,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_archive_finding_keeps_a_copy_of_its_own_and_else_takes_the_one_of_its_pair() {
        let own = RecognitionFinding::blocking_with_message(
            crate::domain::import::RecognitionAspect::Envelope,
            "Une raison que la paire ne dit pas.".to_string(),
        );
        assert_eq!(
            ImportFindingDto::from_archive_domain(&own),
            ImportFindingDto {
                aspect: ImportAspectDto::Envelope,
                category: ImportCategoryDto::Blocking,
                message: "Une raison que la paire ne dit pas.".into(),
            }
        );
        let plain =
            RecognitionFinding::blocking(crate::domain::import::RecognitionAspect::Envelope);
        assert_eq!(
            ImportFindingDto::from_archive_domain(&plain).message,
            structured_archive_finding_message(
                ImportAspectDto::Envelope,
                ImportCategoryDto::Blocking
            )
        );
    }

    #[test]
    fn export_story_dialog_input_accepts_canonical_camel_case_payload() {
        let dto: ExportStoryDialogInputDto = serde_json::from_value(serde_json::json!({
            "storyId": "0197a5d0-0000-7000-8000-000000000000",
            "suggestedFilename": "Mon histoire.rustory",
        }))
        .expect("deser");
        assert_eq!(dto.story_id, "0197a5d0-0000-7000-8000-000000000000");
        assert_eq!(dto.suggested_filename, "Mon histoire.rustory");
    }

    #[test]
    fn export_story_dialog_input_rejects_snake_case_story_id() {
        let err = serde_json::from_value::<ExportStoryDialogInputDto>(serde_json::json!({
            "story_id": "x",
            "suggestedFilename": "y.rustory",
        }))
        .expect_err("must reject snake_case");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("story_id") || message.contains("unknown field"),
            "expected snake_case or unknown-field rejection, got: {message}"
        );
    }

    #[test]
    fn export_story_dialog_input_rejects_unknown_field() {
        let err = serde_json::from_value::<ExportStoryDialogInputDto>(serde_json::json!({
            "storyId": "x",
            "suggestedFilename": "y.rustory",
            "extra": "z",
        }))
        .expect_err("must reject unknown field");
        assert!(err.to_string().contains("extra"));
    }

    #[test]
    fn export_story_dialog_input_rejects_missing_fields() {
        serde_json::from_value::<ExportStoryDialogInputDto>(serde_json::json!({
            "storyId": "x",
        }))
        .expect_err("must reject missing suggestedFilename");
        serde_json::from_value::<ExportStoryDialogInputDto>(serde_json::json!({
            "suggestedFilename": "y.rustory",
        }))
        .expect_err("must reject missing storyId");
    }

    #[test]
    fn exported_outcome_wire_shape_is_tagged_camel_case() {
        let dto = ExportStoryDialogOutcomeDto::Exported {
            destination_path: "/tmp/histoire.rustory".into(),
            bytes_written: 451,
            content_checksum: "a".repeat(64),
        };
        let v = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(v["kind"], "exported");
        assert_eq!(v["destinationPath"], "/tmp/histoire.rustory");
        assert_eq!(v["bytesWritten"], 451);
        assert_eq!(v["contentChecksum"].as_str().unwrap().len(), 64);
        for snake in ["destination_path", "bytes_written", "content_checksum"] {
            assert!(v.get(snake).is_none(), "{snake} must be camelCase");
        }
    }

    #[test]
    fn cancelled_outcome_wire_shape_carries_only_kind() {
        let dto = ExportStoryDialogOutcomeDto::Cancelled;
        let v = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(v["kind"], "cancelled");
        // Only the discriminant is present — no destination, no bytes.
        assert_eq!(v.as_object().expect("object").len(), 1);
    }

    #[test]
    fn exported_archive_outcome_wire_shape_is_tagged_camel_case() {
        let dto = ExportStoryArchiveOutcomeDto::Exported {
            destination_path: "/tmp/histoire.zip".into(),
            bytes_written: 1_048_576,
            image_count: 3,
            audio_count: 12,
        };
        let v = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(v["kind"], "exported");
        assert_eq!(v["destinationPath"], "/tmp/histoire.zip");
        assert_eq!(v["bytesWritten"], 1_048_576);
        assert_eq!(v["imageCount"], 3);
        assert_eq!(v["audioCount"], 12);
        assert_eq!(v.as_object().expect("object").len(), 5);
        for snake in [
            "destination_path",
            "bytes_written",
            "image_count",
            "audio_count",
        ] {
            assert!(v.get(snake).is_none(), "{snake} must be camelCase");
        }
    }

    #[test]
    fn cancelled_archive_outcome_wire_shape_carries_only_kind() {
        let dto = ExportStoryArchiveOutcomeDto::Cancelled;
        let v = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(v["kind"], "cancelled");
        assert_eq!(v.as_object().expect("object").len(), 1);
    }

    // ===== Local artifact import DTOs =====

    fn importable_content() -> ImportableContentDto {
        ImportableContentDto {
            title: "Le Soleil".into(),
            structure_json: "{\"schemaVersion\":3,\"startNodeId\":\"n1\",\"nodes\":[{\"id\":\"n1\",\"text\":\"\",\"label\":\"\",\"imageAssetId\":null,\"audioAssetId\":null,\"options\":[]}]}".into(),
            content_checksum: "a".repeat(64),
            created_at: "2026-06-20T10:00:00.000Z".into(),
            updated_at: "2026-06-24T14:15:00.000Z".into(),
        }
    }

    #[test]
    fn analyzed_verdict_wire_shape_is_tagged_camel_case() {
        let dto = ImportArtifactAnalysisDto::Analyzed {
            quality: ImportQualityDto::Partial,
            state: ImportStateDto::NeedsReview,
            findings: vec![ImportFindingDto {
                aspect: ImportAspectDto::Title,
                category: ImportCategoryDto::Ambiguous,
                message: "msg".into(),
            }],
            importable_content: Some(importable_content()),
            source_name: "histoire.rustory".into(),
            artifact_checksum: "b".repeat(64),
        };
        let v = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(v["kind"], "analyzed");
        assert_eq!(v["quality"], "partial");
        assert_eq!(v["state"], "needsReview");
        assert_eq!(v["findings"][0]["aspect"], "title");
        assert_eq!(v["findings"][0]["category"], "ambiguous");
        assert_eq!(v["sourceName"], "histoire.rustory");
        assert_eq!(
            v["importableContent"]["structureJson"].as_str().unwrap(),
            "{\"schemaVersion\":3,\"startNodeId\":\"n1\",\"nodes\":[{\"id\":\"n1\",\"text\":\"\",\"label\":\"\",\"imageAssetId\":null,\"audioAssetId\":null,\"options\":[]}]}"
        );
        for snake in ["source_name", "artifact_checksum", "importable_content"] {
            assert!(v.get(snake).is_none(), "{snake} must be camelCase");
        }
    }

    #[test]
    fn a_blocked_verdict_omits_importable_content() {
        let dto = ImportArtifactAnalysisDto::Analyzed {
            quality: ImportQualityDto::Unusable,
            state: ImportStateDto::Blocked,
            findings: vec![ImportFindingDto {
                aspect: ImportAspectDto::Integrity,
                category: ImportCategoryDto::Blocking,
                message: "msg".into(),
            }],
            importable_content: None,
            source_name: "corrompu.rustory".into(),
            artifact_checksum: "c".repeat(64),
        };
        let v = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(v["state"], "blocked");
        assert!(
            v.get("importableContent").is_none(),
            "a blocked verdict carries no importable content"
        );
    }

    #[test]
    fn analysis_cancelled_wire_shape_carries_only_kind() {
        let v = serde_json::to_value(ImportArtifactAnalysisDto::Cancelled).expect("serialize");
        assert_eq!(v, serde_json::json!({ "kind": "cancelled" }));
    }

    #[test]
    fn accept_input_accepts_canonical_camel_case_payload() {
        let dto: AcceptArtifactImportInputDto = serde_json::from_value(serde_json::json!({
            "content": {
                "title": "Le Soleil",
                "structureJson": "{\"schemaVersion\":3,\"startNodeId\":\"n1\",\"nodes\":[{\"id\":\"n1\",\"text\":\"\",\"label\":\"\",\"imageAssetId\":null,\"audioAssetId\":null,\"options\":[]}]}",
                "contentChecksum": "a".repeat(64),
                "createdAt": "2026-06-20T10:00:00.000Z",
                "updatedAt": "2026-06-24T14:15:00.000Z",
            },
            "sourceName": "histoire.rustory",
            "artifactChecksum": "b".repeat(64),
        }))
        .expect("deser");
        assert_eq!(dto.content.title, "Le Soleil");
        assert_eq!(dto.source_name, "histoire.rustory");
    }

    #[test]
    fn accept_input_rejects_snake_case_and_unknown_field() {
        let snake = serde_json::from_value::<AcceptArtifactImportInputDto>(serde_json::json!({
            "content": importable_content_json(),
            "source_name": "x.rustory",
            "artifactChecksum": "b".repeat(64),
        }));
        assert!(snake.is_err(), "snake_case source_name must be refused");

        let unknown = serde_json::from_value::<AcceptArtifactImportInputDto>(serde_json::json!({
            "content": importable_content_json(),
            "sourceName": "x.rustory",
            "artifactChecksum": "b".repeat(64),
            "extra": "z",
        }));
        assert!(unknown.is_err(), "unknown field must be refused");
    }

    #[test]
    fn importable_content_rejects_an_unknown_field() {
        let mut content = importable_content_json();
        content
            .as_object_mut()
            .expect("obj")
            .insert("schemaVersion".into(), serde_json::json!(1));
        let err = serde_json::from_value::<ImportableContentDto>(content)
            .expect_err("schemaVersion is not part of the wire content");
        assert!(err.to_string().contains("schemaVersion") || err.to_string().contains("unknown"));
    }

    fn importable_content_json() -> serde_json::Value {
        serde_json::json!({
            "title": "Le Soleil",
            "structureJson": "{\"schemaVersion\":3,\"startNodeId\":\"n1\",\"nodes\":[{\"id\":\"n1\",\"text\":\"\",\"label\":\"\",\"imageAssetId\":null,\"audioAssetId\":null,\"options\":[]}]}",
            "contentChecksum": "a".repeat(64),
            "createdAt": "2026-06-20T10:00:00.000Z",
            "updatedAt": "2026-06-24T14:15:00.000Z",
        })
    }

    #[test]
    fn every_aspect_category_pair_has_a_non_empty_message() {
        use ImportAspectDto::*;
        use ImportCategoryDto::*;
        let aspects = [
            Envelope,
            FormatVersion,
            SchemaVersion,
            Structure,
            Integrity,
            Title,
            Timestamps,
            Media,
            MediaSize,
            MediaCount,
            Source,
        ];
        let categories = [Recognized, Ambiguous, Missing, Blocking];
        for aspect in aspects {
            for category in categories {
                assert!(
                    !finding_message(aspect, category).is_empty(),
                    "{aspect:?}/{category:?} message empty"
                );
                // The folder copy covers every pair too (its own wording or
                // the shared delegation) — no panic, no empty fallback.
                assert!(
                    !structured_folder_finding_message(aspect, category).is_empty(),
                    "folder {aspect:?}/{category:?} message empty"
                );
                // So does the archive copy.
                assert!(
                    !structured_archive_finding_message(aspect, category).is_empty(),
                    "archive {aspect:?}/{category:?} message empty"
                );
                // The RSS copy covers every pair too.
                assert!(
                    !rss_finding_message(aspect, category).is_empty(),
                    "rss {aspect:?}/{category:?} message empty"
                );
            }
        }
    }

    #[test]
    fn folder_copy_speaks_of_the_manifest_and_shares_the_media_copy() {
        // The folder flow owns the wording of its shared-aspect pairs…
        assert_eq!(
            structured_folder_finding_message(
                ImportAspectDto::Envelope,
                ImportCategoryDto::Blocking
            ),
            "Le dossier ne contient pas de manifest histoire.json lisible. Corrige le dossier puis relance l'analyse."
        );
        assert_ne!(
            structured_folder_finding_message(
                ImportAspectDto::Envelope,
                ImportCategoryDto::Blocking
            ),
            finding_message(ImportAspectDto::Envelope, ImportCategoryDto::Blocking),
            "the .rustory copy keeps speaking of an artifact"
        );
        // …the `media` pairs that speak of presence are the shared table's,
        // by construction (the archive words its own: it is not a folder)…
        for category in [
            ImportCategoryDto::Recognized,
            ImportCategoryDto::Missing,
            ImportCategoryDto::Blocking,
        ] {
            assert_eq!(
                structured_folder_finding_message(ImportAspectDto::Media, category),
                finding_message(ImportAspectDto::Media, category)
            );
        }
        // …and the `media` ambiguity of the two flows that judge the size on
        // its own line no longer lists the size among its causes.
        for copy in [
            structured_folder_finding_message(ImportAspectDto::Media, ImportCategoryDto::Ambiguous),
            structured_archive_finding_message(
                ImportAspectDto::Media,
                ImportCategoryDto::Ambiguous,
            ),
        ] {
            assert_eq!(
                copy,
                "Certains fichiers audio ou image référencés ne sont pas utilisables (format non reconnu ou nom invalide). L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
            );
            assert!(!copy.contains("volumineux"), "the size has its own line");
        }
    }

    #[test]
    fn the_media_size_copies_name_the_bound_in_decimal_units() {
        use ImportAspectDto::MediaSize;
        use ImportCategoryDto::{Ambiguous, Blocking, Recognized};
        // A structured archive: 128 MiB per media, 32 GiB together.
        assert_eq!(
            structured_archive_finding_message(MediaSize, Ambiguous),
            "Certains fichiers audio ou image référencés dépassent la taille autorisée (134 Mo par fichier). L'histoire sera créée sans eux ; pour les garder, remplace-les dans l'archive par des fichiers plus légers puis relance l'analyse."
        );
        assert_eq!(
            structured_archive_finding_message(MediaSize, Blocking),
            "Les fichiers audio et image référencés dépassent ensemble la taille autorisée (34,4 Go). Allège l'archive (moins de médias ou des fichiers plus légers) puis relance l'analyse."
        );
        // A structured folder: 32 MiB per media, 256 MiB together.
        assert_eq!(
            structured_folder_finding_message(MediaSize, Ambiguous),
            "Certains fichiers audio ou image référencés dépassent la taille autorisée (34 Mo par fichier). L'histoire sera créée sans eux ; tu pourras ajouter des fichiers plus légers dans l'éditeur."
        );
        assert_eq!(
            structured_folder_finding_message(MediaSize, Blocking),
            "Les fichiers audio et image référencés dépassent ensemble la taille autorisée (268 Mo). Allège le dossier (moins de médias ou des fichiers plus légers) puis relance l'analyse."
        );
        // Within the bounds: one copy, no figure to name.
        for copy in [
            structured_archive_finding_message(MediaSize, Recognized),
            structured_folder_finding_message(MediaSize, Recognized),
        ] {
            assert_eq!(
                copy,
                "Aucun fichier audio ou image référencé ne dépasse la taille autorisée."
            );
        }
    }

    #[test]
    fn the_media_size_copies_follow_the_bounds_the_analysis_applies() {
        // Each figure is spelled from the constant the analysis applies —
        // never typed twice: a bound that moves takes its copy with it.
        use ImportAspectDto::MediaSize;
        use ImportCategoryDto::{Ambiguous, Blocking};
        for (copy, bound) in [
            (
                structured_archive_finding_message(MediaSize, Ambiguous),
                MAX_ARCHIVE_MEDIA_BYTES,
            ),
            (
                structured_archive_finding_message(MediaSize, Blocking),
                MAX_ARCHIVE_TOTAL_MEDIA_BYTES,
            ),
            (
                structured_folder_finding_message(MediaSize, Ambiguous),
                MAX_FOLDER_MEDIA_BYTES,
            ),
            (
                structured_folder_finding_message(MediaSize, Blocking),
                MAX_FOLDER_TOTAL_MEDIA_BYTES,
            ),
        ] {
            let figure = format!("({}", format_device_bytes(bound));
            assert!(copy.contains(&figure), "{copy} must name {figure}");
            // Decimal units only, like the send and export refusals.
            assert!(!copy.contains("Mio") && !copy.contains("Gio"), "{copy}");
        }
    }

    #[test]
    fn a_flow_without_a_bound_to_name_words_the_media_size_without_a_figure() {
        // The `.rustory` and RSS flows never emit `mediaSize`; a forged or
        // foreign pair re-rendered through them names no bound of theirs.
        for category in [
            ImportCategoryDto::Recognized,
            ImportCategoryDto::Ambiguous,
            ImportCategoryDto::Missing,
            ImportCategoryDto::Blocking,
        ] {
            let shared = finding_message(ImportAspectDto::MediaSize, category);
            assert!(
                !shared.chars().any(|c| c.is_ascii_digit()),
                "no figure in the defensive copy: {shared}"
            );
            assert_eq!(
                rss_finding_message(ImportAspectDto::MediaSize, category),
                shared
            );
        }
        // The dead blocking pair never promises a creation.
        assert!(
            !finding_message(ImportAspectDto::MediaSize, ImportCategoryDto::Blocking)
                .contains("sera créée")
        );
    }

    #[test]
    fn the_media_count_copies_name_the_number_and_the_gesture() {
        use ImportAspectDto::MediaCount;
        use ImportCategoryDto::Blocking;
        // A structured folder: 64 distinct referenced files. The story the
        // user wanted is not lost — the editor has no such bound.
        assert_eq!(
            structured_folder_finding_message(MediaCount, Blocking),
            "Les fichiers audio et image référencés dépassent le nombre autorisé (64 fichiers différents). Réduis le nombre de médias référencés par le manifest puis relance l'analyse ; tu pourras ajouter les autres dans l'éditeur."
        );
        // A structured archive: 8192. The story would be sent from its
        // archive, so the gesture is on the pack — never in the editor.
        assert_eq!(
            structured_archive_finding_message(MediaCount, Blocking),
            "Les fichiers audio et image référencés dépassent le nombre autorisé (8192 fichiers différents). Réduis le nombre de médias de l'archive (par exemple en répartissant le pack sur plusieurs archives) puis relance l'analyse."
        );
        assert!(!structured_archive_finding_message(MediaCount, Blocking).contains("éditeur"));
        // A count reason is never worded as a structure one, nor as a size.
        for copy in [
            structured_folder_finding_message(MediaCount, Blocking),
            structured_archive_finding_message(MediaCount, Blocking),
        ] {
            assert!(!copy.contains("structure"), "{copy}");
            assert!(!copy.contains("taille"), "{copy}");
            assert!(!copy.contains("sera créée"), "nothing is created: {copy}");
        }
    }

    #[test]
    fn the_media_count_copies_follow_the_bounds_the_analysis_applies() {
        // Each number is spelled from the constant the analysis applies —
        // never typed twice: a bound that moves takes its copy with it.
        use ImportAspectDto::MediaCount;
        use ImportCategoryDto::Blocking;
        for (copy, bound) in [
            (
                structured_folder_finding_message(MediaCount, Blocking),
                MAX_FOLDER_MEDIA_FILES,
            ),
            (
                structured_archive_finding_message(MediaCount, Blocking),
                MAX_ARCHIVE_MEDIA_FILES,
            ),
        ] {
            let figure = format!("({bound} fichiers différents)");
            assert!(copy.contains(&figure), "{copy} must name {figure}");
        }
    }

    #[test]
    fn a_flow_without_a_bound_to_name_words_the_media_count_without_a_figure() {
        // Only `(mediaCount, blocking)` is ever emitted, and only by the
        // folder and the archive flows; every other pair — and every pair
        // re-rendered through a flow with no bound of its own — names none.
        for category in [
            ImportCategoryDto::Recognized,
            ImportCategoryDto::Ambiguous,
            ImportCategoryDto::Missing,
            ImportCategoryDto::Blocking,
        ] {
            let shared = finding_message(ImportAspectDto::MediaCount, category);
            assert!(
                !shared.chars().any(|c| c.is_ascii_digit()),
                "no figure in the defensive copy: {shared}"
            );
            assert_eq!(
                rss_finding_message(ImportAspectDto::MediaCount, category),
                shared
            );
            if category != ImportCategoryDto::Blocking {
                assert_eq!(
                    structured_folder_finding_message(ImportAspectDto::MediaCount, category),
                    shared
                );
                assert_eq!(
                    structured_archive_finding_message(ImportAspectDto::MediaCount, category),
                    shared
                );
            }
        }
        // The defensive blocking pair never promises a creation.
        assert!(
            !finding_message(ImportAspectDto::MediaCount, ImportCategoryDto::Blocking)
                .contains("sera créée")
        );
    }

    #[test]
    fn the_dead_media_blocking_pair_never_promises_a_creation() {
        // No flow emits `(media, blocking)`, but a persisted/forged summary
        // can re-render it: the defensive copy must stay coherent with the
        // `blocage réel` chip — never "the story will be created anyway".
        // The archive words its own, like its other `media` pairs.
        for copy in [
            finding_message(ImportAspectDto::Media, ImportCategoryDto::Blocking),
            structured_archive_finding_message(ImportAspectDto::Media, ImportCategoryDto::Blocking),
        ] {
            assert!(!copy.contains("sera créée"), "no creation promise: {copy}");
            assert!(!copy.is_empty());
        }
    }

    #[test]
    fn every_folder_blocking_copy_names_the_corrective_gesture() {
        // Cause + impact + GESTURE: a blocked report tells the user what to
        // do next (fix the folder, re-run the analysis) — the blocked
        // surface only offers `Abandonner`.
        for aspect in [
            ImportAspectDto::Envelope,
            ImportAspectDto::FormatVersion,
            ImportAspectDto::Title,
            ImportAspectDto::Structure,
            ImportAspectDto::MediaSize,
            ImportAspectDto::MediaCount,
        ] {
            let copy = structured_folder_finding_message(aspect, ImportCategoryDto::Blocking);
            assert!(
                copy.contains("relance l'analyse"),
                "{aspect:?} blocking copy must name the gesture: {copy}"
            );
        }
    }

    #[test]
    fn every_archive_blocking_copy_names_the_corrective_gesture() {
        // Same rule for the archive matrix (it analyzes no format version).
        for aspect in [
            ImportAspectDto::Envelope,
            ImportAspectDto::Title,
            ImportAspectDto::Structure,
            ImportAspectDto::MediaSize,
            ImportAspectDto::MediaCount,
        ] {
            let copy = structured_archive_finding_message(aspect, ImportCategoryDto::Blocking);
            assert!(
                copy.contains("relance l'analyse"),
                "{aspect:?} blocking copy must name the gesture: {copy}"
            );
        }
    }

    #[test]
    fn archive_copy_words_the_media_presence_for_a_pack_in_its_archive() {
        use ImportAspectDto::Media;
        use ImportCategoryDto::{Blocking, Missing, Recognized};
        // An archive is not a folder: its pack references files that are,
        // or are not, in the archive — the review-time words of the send
        // refusal (`un média du pack est introuvable dans l'archive`).
        assert_eq!(
            structured_archive_finding_message(Media, Recognized),
            "Tous les fichiers audio et image référencés par le pack sont présents dans l'archive et reconnus."
        );
        assert_eq!(
            structured_archive_finding_message(Media, Missing),
            "Certains fichiers audio ou image référencés par le pack sont introuvables dans l'archive. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
        );
        // The dead pair, in the archive's words too.
        assert_eq!(
            structured_archive_finding_message(Media, Blocking),
            "Un média référencé par le pack bloque la création."
        );
        // The folder flow keeps its own copies, verbatim.
        assert_eq!(
            structured_folder_finding_message(Media, Recognized),
            "Tous les fichiers audio et image référencés par le dossier sont présents et reconnus."
        );
        assert_eq!(
            structured_folder_finding_message(Media, Missing),
            "Certains fichiers audio ou image référencés par le dossier sont introuvables. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
        );
    }

    #[test]
    fn no_archive_copy_speaks_of_a_folder_or_a_manifest() {
        // Whatever pair an archive report renders — emitted by the analysis,
        // or carried by a persisted/forged summary — it never borrows the
        // folder's words.
        use ImportAspectDto::*;
        use ImportCategoryDto::*;
        for aspect in [
            Envelope,
            FormatVersion,
            SchemaVersion,
            Structure,
            Integrity,
            Title,
            Timestamps,
            Media,
            MediaSize,
            MediaCount,
            Source,
        ] {
            for category in [Recognized, Ambiguous, Missing, Blocking] {
                let copy = structured_archive_finding_message(aspect, category);
                assert!(
                    !copy.contains("dossier") && !copy.contains("manifest"),
                    "archive {aspect:?}/{category:?} speaks of a folder: {copy}"
                );
            }
        }
    }

    #[test]
    fn an_archive_summary_words_a_missing_media_with_the_archive_copy() {
        // Stored as bare codes, worded at read time: the durable card report
        // of an archive story speaks the archive's words — whether its
        // summary judged the size (today) or was persisted before it did.
        for summary in [
            r#"[{"aspect":"media","category":"missing"},{"aspect":"mediaSize","category":"recognized"}]"#,
            r#"[{"aspect":"media","category":"missing"}]"#,
        ] {
            assert_eq!(
                archive_import_findings_from_summary(summary)[0].message,
                "Certains fichiers audio ou image référencés par le pack sont introuvables dans l'archive. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
            );
            // The same pair of a folder story keeps the folder copy.
            assert_eq!(
                folder_import_findings_from_summary(summary)[0].message,
                "Certains fichiers audio ou image référencés par le dossier sont introuvables. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
            );
        }
    }

    #[test]
    fn findings_summary_round_trips_the_full_report_when_there_is_attention() {
        let findings = [
            RecognitionFinding::recognized(RecognitionAspect::Envelope),
            RecognitionFinding::ambiguous(RecognitionAspect::Title),
            RecognitionFinding::recognized(RecognitionAspect::Integrity),
        ];
        let summary = serialize_findings_summary(&findings).expect("an attention finding exists");
        let report = import_findings_from_summary(&summary);
        // The FULL report is stored (recognized AND attention), so the durable
        // on-demand report shows both groups after a restart (§5).
        assert_eq!(
            report.len(),
            3,
            "every aspect is stored, not only attention"
        );
        assert!(report
            .iter()
            .any(|f| f.aspect == ImportAspectDto::Title
                && f.category == ImportCategoryDto::Ambiguous));
        assert_eq!(
            report
                .iter()
                .filter(|f| f.category == ImportCategoryDto::Recognized)
                .count(),
            2
        );
        assert!(report.iter().all(|f| !f.message.is_empty()));
    }

    #[test]
    fn a_clean_analysis_serializes_no_findings_summary_and_empty_report() {
        let findings = [
            RecognitionFinding::recognized(RecognitionAspect::Envelope),
            RecognitionFinding::recognized(RecognitionAspect::Title),
        ];
        assert!(serialize_findings_summary(&findings).is_none());
        assert!(import_report_dto(&findings).is_empty());
    }

    #[test]
    fn import_report_dto_carries_the_full_report_when_there_is_attention() {
        let findings = [
            RecognitionFinding::recognized(RecognitionAspect::Envelope),
            RecognitionFinding::ambiguous(RecognitionAspect::Timestamps),
        ];
        let report = import_report_dto(&findings);
        assert_eq!(report.len(), 2);
        assert!(report
            .iter()
            .any(|f| f.category == ImportCategoryDto::Recognized));
        assert!(report
            .iter()
            .any(|f| f.category == ImportCategoryDto::Ambiguous));
    }

    #[test]
    fn a_malformed_summary_degrades_to_an_empty_report() {
        assert!(import_findings_from_summary("not json").is_empty());
        assert!(import_findings_from_summary("[]").is_empty());
    }

    #[test]
    fn a_media_size_finding_round_trips_through_its_flow_renderer() {
        // What a creation stores today: `media` AND `mediaSize`, as bare
        // `(aspect, category)` codes — the bound is re-spelled at read time.
        let findings = [
            RecognitionFinding::recognized(RecognitionAspect::Envelope),
            RecognitionFinding::recognized(RecognitionAspect::Media),
            RecognitionFinding::ambiguous(RecognitionAspect::MediaSize),
        ];
        let summary = serialize_findings_summary(&findings).expect("an attention finding exists");
        assert_eq!(
            summary,
            r#"[{"aspect":"envelope","category":"recognized"},{"aspect":"media","category":"recognized"},{"aspect":"mediaSize","category":"ambiguous"}]"#
        );

        let size_of = |report: Vec<ImportFindingDto>| {
            report
                .into_iter()
                .find(|f| f.aspect == ImportAspectDto::MediaSize)
                .expect("the size finding")
                .message
        };
        assert!(size_of(archive_import_findings_from_summary(&summary))
            .contains("(134 Mo par fichier)"));
        assert!(
            size_of(folder_import_findings_from_summary(&summary)).contains("(34 Mo par fichier)")
        );
        // The same wording as the report of the freshly created card.
        assert_eq!(
            archive_import_findings_from_summary(&summary),
            archive_import_report_dto(&findings)
        );
        assert_eq!(
            folder_import_findings_from_summary(&summary),
            folder_import_report_dto(&findings)
        );
    }

    /// A summary as the folder flow stored it BEFORE the size had an aspect:
    /// five pairs, no `mediaSize`.
    const LEGACY_FOLDER_SUMMARY: &str = r#"[{"aspect":"envelope","category":"recognized"},{"aspect":"formatVersion","category":"recognized"},{"aspect":"title","category":"recognized"},{"aspect":"structure","category":"recognized"},{"aspect":"media","category":"ambiguous"}]"#;

    /// Same, as the archive flow stored it: four pairs.
    const LEGACY_ARCHIVE_SUMMARY: &str = r#"[{"aspect":"envelope","category":"recognized"},{"aspect":"title","category":"ambiguous"},{"aspect":"structure","category":"recognized"},{"aspect":"media","category":"ambiguous"}]"#;

    #[test]
    fn a_summary_persisted_before_the_size_aspect_stays_readable_and_keeps_its_copy() {
        // Back then `(media, ambiguous)` could mean a media left out for its
        // size, and nobody recorded which cause applied: the report keeps
        // the copy that says so — never the newer one, which would deny it.
        for (report, expected_len) in [
            (
                folder_import_findings_from_summary(LEGACY_FOLDER_SUMMARY),
                5,
            ),
            (
                archive_import_findings_from_summary(LEGACY_ARCHIVE_SUMMARY),
                4,
            ),
        ] {
            assert_eq!(report.len(), expected_len, "every stored pair renders");
            assert!(report.iter().all(|f| !f.message.is_empty()));
            let media = report
                .iter()
                .find(|f| f.aspect == ImportAspectDto::Media)
                .expect("the media finding");
            assert_eq!(media.category, ImportCategoryDto::Ambiguous);
            assert_eq!(
                media.message,
                "Certains fichiers audio ou image référencés ne sont pas utilisables (format non reconnu, fichier trop volumineux ou nom invalide). L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur."
            );
            assert!(
                !report
                    .iter()
                    .any(|f| f.aspect == ImportAspectDto::MediaSize),
                "nothing is invented for a summary that never judged the size"
            );
        }
        // The other pairs speak their flow's own wording, as before.
        assert!(
            folder_import_findings_from_summary(LEGACY_FOLDER_SUMMARY)[0]
                .message
                .contains("manifest")
        );
        assert!(
            archive_import_findings_from_summary(LEGACY_ARCHIVE_SUMMARY)[0]
                .message
                .contains("pack de l'archive")
        );
    }

    #[test]
    fn a_summary_that_judged_the_size_words_the_media_ambiguity_without_it() {
        // `mediaSize` is stored alongside `media` by a size-aware analysis:
        // the media ambiguity of such a summary is never a size reason.
        let summary = r#"[{"aspect":"media","category":"ambiguous"},{"aspect":"mediaSize","category":"recognized"}]"#;
        for report in [
            folder_import_findings_from_summary(summary),
            archive_import_findings_from_summary(summary),
        ] {
            assert_eq!(report[0].message, MEDIA_UNUSABLE_COPY);
            assert_eq!(
                report[1].message,
                "Aucun fichier audio ou image référencé ne dépasse la taille autorisée."
            );
        }
    }

    #[test]
    fn a_media_count_pair_stays_renderable_should_a_summary_ever_carry_it() {
        // Rustory never stores the pair — it only ever blocks, and a blocked
        // verdict is never persisted. A summary carrying it (a forged one, or
        // one written by a later version) still renders: each flow names its
        // own bound, a flow without one names none, nothing panics.
        let summary = r#"[{"aspect":"structure","category":"recognized"},{"aspect":"mediaCount","category":"blocking"}]"#;
        let count_of = |report: Vec<ImportFindingDto>| {
            assert_eq!(report.len(), 2, "every stored pair renders");
            report
                .into_iter()
                .find(|f| f.aspect == ImportAspectDto::MediaCount)
                .expect("the count finding")
                .message
        };
        assert!(count_of(folder_import_findings_from_summary(summary))
            .contains("(64 fichiers différents)"));
        assert!(count_of(archive_import_findings_from_summary(summary))
            .contains("(8192 fichiers différents)"));
        for foreign in [
            import_findings_from_summary(summary),
            rss_import_findings_from_summary(summary),
        ] {
            assert_eq!(
                count_of(foreign),
                "Les fichiers audio et image référencés dépassent le nombre autorisé."
            );
        }
    }

    // ===== RSS external-source DTOs =====

    #[test]
    fn rss_item_ref_round_trips_both_variants_with_the_fingerprint() {
        for reference in [
            RssItemRef::Guid("g-1".into()),
            RssItemRef::TitleLink {
                title: "Episode".into(),
                link: Some("https://exemple.fr/ep".into()),
            },
            RssItemRef::TitleLink {
                title: "Episode".into(),
                link: None,
            },
        ] {
            let dto = RssItemRefDto::from_domain(&reference, "a".repeat(64));
            let json = serde_json::to_value(&dto).expect("ser");
            let back: RssItemRefDto = serde_json::from_value(json).expect("deser");
            assert_eq!(back.to_domain(), reference);
            assert_eq!(back.fingerprint(), "a".repeat(64));
        }
    }

    #[test]
    fn rss_item_ref_wire_shape_is_tagged_camel_case() {
        let guid = serde_json::to_value(RssItemRefDto::Guid {
            guid: "g".into(),
            fingerprint: "f".repeat(64),
        })
        .expect("ser");
        assert_eq!(
            guid,
            serde_json::json!({ "kind": "guid", "guid": "g", "fingerprint": "f".repeat(64) })
        );
        let title_link = serde_json::to_value(RssItemRefDto::TitleLink {
            title: "T".into(),
            link: None,
            fingerprint: "f".repeat(64),
        })
        .expect("ser");
        assert_eq!(title_link["kind"], "titleLink");
        assert_eq!(title_link["link"], serde_json::Value::Null);
        assert_eq!(title_link["fingerprint"], "f".repeat(64));
    }

    #[test]
    fn rss_item_ref_rejects_unknown_fields_kinds_and_a_missing_fingerprint() {
        assert!(serde_json::from_value::<RssItemRefDto>(serde_json::json!({
            "kind": "guid", "guid": "g", "fingerprint": "f", "extra": 1
        }))
        .is_err());
        assert!(serde_json::from_value::<RssItemRefDto>(serde_json::json!({
            "kind": "byIndex", "index": 0
        }))
        .is_err());
        // The previewed-content proof is REQUIRED on the way in.
        assert!(serde_json::from_value::<RssItemRefDto>(serde_json::json!({
            "kind": "guid", "guid": "g"
        }))
        .is_err());
    }

    fn exploitable_rss_analysis() -> crate::domain::import::RssAnalysis {
        crate::domain::import::parse_rss(
            "<rss version=\"2.0\"><channel><title>Flux</title>\
             <item><title>Episode</title><description>Texte.</description><guid>g-1</guid></item>\
             <item><description>Sans titre, avec enclosure.</description>\
             <enclosure url=\"https://exemple.fr/e.mp3\" length=\"1\" type=\"audio/mpeg\"/></item>\
             </channel></rss>"
                .as_bytes(),
        )
    }

    #[test]
    fn rss_preview_dto_wire_shape_is_camel_case_and_coherent() {
        let analysis = exploitable_rss_analysis();
        let dto = RssPreviewDto::from_analysis("exemple.fr".into(), &analysis);
        let v = serde_json::to_value(&dto).expect("ser");
        assert_eq!(v["sourceHost"], "exemple.fr");
        assert_eq!(v["state"], "needsReview");
        assert_eq!(v["blocked"], false);
        assert_eq!(v["items"][0]["title"], "Episode");
        assert_eq!(v["items"][0]["hasEnclosure"], false);
        assert_eq!(v["items"][0]["itemRef"]["kind"], "guid");
        assert_eq!(v["items"][1]["hasEnclosure"], true);
        assert_eq!(v["items"][1]["itemRef"]["kind"], "titleLink");
        // The flow findings carry the RSS copy with the nominal source pair.
        assert_eq!(v["findings"][2]["aspect"], "source");
        assert_eq!(v["findings"][2]["category"], "ambiguous");
        for snake in ["source_host", "has_enclosure", "item_ref"] {
            assert!(v.get(snake).is_none(), "{snake} must be camelCase");
        }
    }

    #[test]
    fn rss_preview_dto_marks_a_blocked_verdict() {
        let analysis = crate::domain::import::parse_rss(b"pas du xml");
        let dto = RssPreviewDto::from_analysis("exemple.fr".into(), &analysis);
        assert!(dto.blocked);
        assert!(dto.items.is_empty());
        assert_eq!(dto.state, ImportStateDto::Blocked);
        assert_eq!(
            dto.findings[0].message,
            "Ce contenu n'est pas un flux RSS lisible. Relance la récupération du flux."
        );
    }

    #[test]
    fn rss_preview_summary_is_bounded_with_an_ellipsis() {
        assert_eq!(truncate_rss_summary("court"), "court");
        let long = "a".repeat(MAX_RSS_SUMMARY_CHARS + 50);
        let truncated = truncate_rss_summary(&long);
        assert_eq!(truncated.chars().count(), MAX_RSS_SUMMARY_CHARS + 1);
        assert!(truncated.ends_with('…'));
    }

    #[test]
    fn rss_creation_outcome_wire_shapes_are_tagged_camel_case() {
        let created = RssCreationOutcomeDto::Created {
            story: crate::ipc::dto::StoryCardDto {
                id: "id-1".into(),
                title: "Episode".into(),
                import_state: Some(ImportStateDto::NeedsReview),
                import_report: None,
                transferable: false,
                sendable: false,
                send_blocker: None,
                cover_asset_id: None,
            },
            report: vec![ImportFindingDto {
                aspect: ImportAspectDto::Source,
                category: ImportCategoryDto::Ambiguous,
                message: "msg".into(),
            }],
        };
        let v = serde_json::to_value(&created).expect("ser");
        assert_eq!(v["kind"], "created");
        assert_eq!(v["story"]["id"], "id-1");
        assert_eq!(v["report"][0]["aspect"], "source");

        let changed = serde_json::to_value(RssCreationOutcomeDto::SourceChanged).expect("ser");
        assert_eq!(changed, serde_json::json!({ "kind": "sourceChanged" }));
    }

    #[test]
    fn rss_copy_speaks_of_the_feed_and_owns_its_media_pair() {
        // The RSS flow owns the wording of the pairs it emits…
        assert_eq!(
            rss_finding_message(ImportAspectDto::Envelope, ImportCategoryDto::Blocking),
            "Ce contenu n'est pas un flux RSS lisible. Relance la récupération du flux."
        );
        assert_ne!(
            rss_finding_message(ImportAspectDto::Envelope, ImportCategoryDto::Blocking),
            finding_message(ImportAspectDto::Envelope, ImportCategoryDto::Blocking),
        );
        // …including its own `media` missing copy (the folder one speaks
        // of folder files, the RSS one of a remote enclosure).
        assert_eq!(
            rss_finding_message(ImportAspectDto::Media, ImportCategoryDto::Missing),
            "Le média distant référencé par la source n'a pas été récupéré. Ajoute le média manuellement dans l'éditeur."
        );
        assert_ne!(
            rss_finding_message(ImportAspectDto::Media, ImportCategoryDto::Missing),
            finding_message(ImportAspectDto::Media, ImportCategoryDto::Missing),
        );
        // The nominal source pair is the shared copy (defensive table and
        // living table agree byte-for-byte).
        assert_eq!(
            rss_finding_message(ImportAspectDto::Source, ImportCategoryDto::Ambiguous),
            finding_message(ImportAspectDto::Source, ImportCategoryDto::Ambiguous),
        );
    }

    #[test]
    fn rss_summary_round_trips_through_the_rss_renderer() {
        let findings = [
            RecognitionFinding::recognized(RecognitionAspect::Envelope),
            RecognitionFinding::ambiguous(RecognitionAspect::Source),
            RecognitionFinding {
                aspect: RecognitionAspect::Media,
                category: RecognitionCategory::Missing,
                message: None,
            },
        ];
        let summary = serialize_findings_summary(&findings).expect("summary");
        let report = rss_import_findings_from_summary(&summary);
        assert_eq!(report.len(), 3);
        assert!(report.iter().any(|f| f.aspect == ImportAspectDto::Source
            && f.message
                .starts_with("Contenu ingéré depuis une source externe (RSS).")));
        assert!(report.iter().any(|f| f.aspect == ImportAspectDto::Media
            && f.message.starts_with("Le média distant référencé")));
    }

    #[test]
    fn db_tag_round_trips_the_persistable_states() {
        for (state, tag, dto) in [
            (
                crate::domain::import::ImportState::Recognized,
                "recognized",
                ImportStateDto::Recognized,
            ),
            (
                crate::domain::import::ImportState::Partial,
                "partial",
                ImportStateDto::Partial,
            ),
            (
                crate::domain::import::ImportState::NeedsReview,
                "needs_review",
                ImportStateDto::NeedsReview,
            ),
            (
                crate::domain::import::ImportState::Resolved,
                "resolved",
                ImportStateDto::Resolved,
            ),
        ] {
            assert_eq!(state_db_tag(state), tag);
            assert_eq!(import_state_dto_from_tag(tag), Some(dto));
        }
        assert_eq!(import_state_dto_from_tag("garbage"), None);
        // `Blocked` is never persisted: the defensive fallback keeps it
        // inside the CHECK set rather than corrupting the row.
        assert_eq!(
            state_db_tag(crate::domain::import::ImportState::Blocked),
            "needs_review"
        );
    }
}

// ===== Web podcast preview DTOs =====

/// One extracted episode from a web podcast page.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebPreviewItemDto {
    pub title: String,
    pub summary: String,
    pub audio_url: Option<String>,
    pub image_url: Option<String>,
}

/// The typed outcome of `fetch_web_podcast_preview`: the source HOST (the
/// only address fragment that ever crosses), the page checksum the accept
/// phase re-proves against, and the selectable items.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebPreviewDto {
    pub source_host: String,
    pub page_checksum: String,
    pub items: Vec<WebPreviewItemDto>,
}

impl WebPreviewDto {
    /// Map the domain outcome to the wire preview.
    pub fn from_outcome(
        source_host: String,
        page_checksum: String,
        items: Vec<WebEpisode>,
    ) -> Self {
        Self {
            source_host,
            page_checksum,
            items: items
                .iter()
                .map(|item| WebPreviewItemDto {
                    title: item.title.clone(),
                    summary: item.summary.clone(),
                    audio_url: item.audio_url.clone(),
                    image_url: item.image_url.clone(),
                })
                .collect(),
        }
    }
}
