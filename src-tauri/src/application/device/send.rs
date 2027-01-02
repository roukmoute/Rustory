//! Send a pack TO a connected device — the write flow behind the single
//! "Envoyer vers la Lunii" gesture, fed by one of TWO sources:
//!
//! - [`send_archive_to_device`] — a STUdio-format pack archive (`.zip`, the
//!   story's retained source): `story.json` + assets read from the archive;
//! - [`send_story_pack_to_device`] — a LIBRARY story with no archive (created
//!   from a web page, an RSS feed, a folder or the editor): the pack is
//!   SYNTHESIZED from the story's structure (`domain::device::story_pack`)
//!   and its assets read from the node-media store.
//!
//! Both compose the proven engine, per FAMILY: authoritative re-scan +
//! `send_archive` gate → [`transcode_pack`] → per-asset DEVICE NORMALIZATION
//! ([`to_device_image`] / [`to_device_audio`]: verbatim when already
//! device-ready, converted/transcoded otherwise, refused when unprovable) →
//! assembly for the device (with its marker — the V3 [`V3PackAssembler`],
//! AES under the device's own content key, the V1/V2
//! [`V1V2PackAssembler`], XXTEA under the key every V1/V2 shares, the
//! per-device key forging the `bt`, or the FLAM [`FlamPackAssembler`], the
//! V3 512-region AES under the `.mdf`'s own word-swapped key/IV plus the
//! FLAM-only `info` / `img/thumbnail.lif` files, no `bt`) →
//! [`DeviceV3PackWriter`]. The flow re-keys the ciphering for the TARGET
//! device (its own marker), so a pack made for one device plays on
//! another. Synchronous by design (the command hands it to `spawn_blocking`).
//!
//! A story the device ALREADY holds as it is now is not written again, and
//! a send finds that out in one of two ways ([`HeldProof`]):
//!
//! - at once, when the library REMEMBERS it: what a send is built from is
//!   summed up in a fingerprint BEFORE any conversion
//!   ([`source_fingerprint`]) and compared with the one remembered for this
//!   very device ([`KnownSend`]); equal fingerprints and a device that still
//!   lists the files that send wrote mean there is nothing to do;
//! - otherwise by LOOKING AT THE DEVICE once the pack is prepared
//!   ([`DeviceCopy`]): its files are compared, byte for byte, with the ones
//!   about to be written, and when none differs nothing is written. A story
//!   that went to the device before sends were remembered, or from another
//!   computer, is recognized this way — and remembered from then on.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use crate::domain::device::pack_transcode::ni_entry_image_index;
use crate::domain::device::{
    check_device_space, format_device_bytes, transcode_pack, DeviceFamily, DeviceProfile,
    DeviceSpaceVerdict, FirmwareCohort, FlamFirmwareCohort, LuniiFirmwareCohort, StudioStoryPack,
    SupportedOperation, TranscodedPack, FLAM_PRIMARY_MARKER, LUNII_PRIMARY_MARKER,
};
use crate::domain::import::MAX_ARCHIVE_MEDIA_BYTES;
use crate::domain::shared::AppError;
use crate::domain::transfer::short_id_from_pack_uuid;
use crate::infrastructure::device::{
    audio_is_device_ready, compute_device_key, pack_manifest, to_device_audio, to_device_image,
    v3_media_rel_path, AssembledFile, AssetConvertError, DeviceScanner, DeviceV3PackWriter,
    FlamPackAssembler, PackIdentity, V1V2PackAssembler, V3MediaKind, V3PackAssembler,
    WriteProgress,
};
use crate::infrastructure::filesystem::{read_media, NodeMediaError, WEB_MAX_MEDIA_BYTES};

use super::device_copy::{CopyDifference, DeviceCopy};
use super::{
    check_operation_allowed, identifier_after_write, resolve_connected_lunii, ConnectedLuniiOutcome,
};

/// Entry name of the pack descriptor inside a structured archive.
const STORY_JSON_NAME: &str = "story.json";
/// The source's cover picture, when it offers one: the FLAM writes it
/// (resized, LIF-encoded) as the story's `img/thumbnail.lif`.
const THUMBNAIL_PNG_NAME: &str = "thumbnail.png";
/// Assets live under this prefix (bare basename is a hand-made-zip fallback).
const ASSETS_PREFIX: &str = "assets/";
/// Byte bound on the descriptor (defensive, generous). A single ASSET is
/// bounded by [`MAX_ARCHIVE_MEDIA_BYTES`] — the very bound the creation flow
/// applied when it admitted the archive, so every media it retained can be
/// read back here.
const MAX_STORY_JSON_BYTES: u64 = 64 * 1024 * 1024;
/// Bound on the archive's entry count.
const MAX_ARCHIVE_ENTRIES: usize = 200_000;
/// Bytes peeked from an audio asset to decide whether it needs transcoding
/// (enough for an ID3v2 tag with cover art plus the first frame header).
const AUDIO_PEEK_BYTES: usize = 4 * 1024 * 1024;

/// The send reports progress over ONE work scale shared by its two measurable
/// phases, weighted by what each actually costs so a big pack never looks
/// frozen and the bar tracks the felt time: reading + normalizing every
/// asset first, then the device write. Per byte of source asset, relative to
/// writing one byte to the device (1.0): reading and normalizing an
/// already-device-ready asset is cheap ([`READ_COST`], the small head the
/// hardware-tuned split used to give assets), TRANSCODING an audio is not
/// ([`TRANSCODE_COST`], measured: a 24 MB AAC episode takes ~7 s to decode,
/// resample and encode, against ~3 s to write its 16 MB result). Images get a
/// fixed decode/quantize allowance ([`IMAGE_COST_BYTES`]). 100 % is reserved
/// for the settled terminal, never the in-flight bar.
const READ_COST: f64 = 0.15;
const TRANSCODE_COST: f64 = 1.75;
/// Reading one byte of a media BACK from the device to compare it, relative
/// to writing one there: the same bus, without the flash write.
const COMPARE_COST: f64 = 0.5;
const IMAGE_COST_BYTES: f64 = 256.0 * 1024.0;
const PROGRESS_END: u8 = 99;

/// The phases a send reports its progress in, in the order it goes through
/// them. NOTHING is written to the device before [`SendPhase::Writing`] — and
/// a send that finds the story there never reaches it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendPhase {
    /// The pack is read from the library and converted to the device format.
    Preparing,
    /// The device seems to hold the very pack: its media are read back and
    /// compared, byte for byte, with the ones about to be written. Skipped
    /// when the device does not hold the pack or is already known to differ.
    Comparing,
    /// The pack is being written to the device.
    Writing,
}

/// One tick of a send's progress: the integer percent (0..=99) of the whole
/// work — the preparation, the comparison with the device, the write, on one
/// scale — and the phase the send is in, so the screen never calls "sending"
/// what writes nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SendProgress {
    pub percent: u8,
    pub phase: SendPhase,
}

/// Input of [`send_archive_to_device`]. `device_identifier` is validated at the
/// IPC boundary; `archive_path` is the story's retained source `.zip`.
#[derive(Debug, Clone)]
pub struct SendArchiveRequest {
    pub device_identifier: String,
    pub archive_path: PathBuf,
    /// The story's title as the LIBRARY names it, when the archive belongs
    /// to a library story that has one: the FLAM `info` line rides it
    /// instead of the archive's own (an import without a title ships none,
    /// and the library's name is the one the device must show). `None` for
    /// a bare archive file with no library story behind it — its
    /// `story.json` title stands as is.
    pub story_title: Option<String>,
}

/// Input of [`send_story_pack_to_device`]: the pack SYNTHESIZED from a library
/// story (its asset references are node-media store file names) and the
/// store directory to read them from.
#[derive(Debug, Clone)]
pub struct SendStoryPackRequest {
    pub device_identifier: String,
    pub pack: StudioStoryPack,
    pub media_dir: PathBuf,
}

/// A past send of the story being sent, as the library remembers it: the
/// device it went to, the pack it was written as, what it was built from and
/// the files it left there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownSend {
    /// The device's stable key ([`compute_device_key`]).
    pub device_key: String,
    pub pack_uuid: String,
    /// See [`source_fingerprint`].
    pub source_fingerprint: String,
    /// See [`pack_manifest`].
    pub content_manifest: String,
}

/// What a send leaves to remember once the device is KNOWN to hold the
/// story — it wrote the pack, or found it there file for file — so the same
/// story is not sent to the same device twice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendRecord {
    pub device_key: String,
    pub source_fingerprint: String,
    pub content_manifest: String,
}

/// How a send found the device to hold the story already.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeldProof {
    /// The library remembered a send of the same source to this very
    /// device, and the device still lists the files it wrote. Nothing was
    /// read or converted.
    RememberedSend,
    /// The device's own files, compared with the pack the send prepared
    /// ([`DeviceCopy`]).
    DeviceFiles,
}

impl HeldProof {
    /// Stable tag for the diagnostic stream.
    pub const fn diagnostic_tag(self) -> &'static str {
        match self {
            Self::RememberedSend => "remembered_send",
            Self::DeviceFiles => "device_files",
        }
    }
}

/// What a settled send did to the device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendEffect {
    /// The pack was written, in place of what the device held of it.
    Written { instead_of: CopyDifference },
    /// NOTHING was written: the device already held this exact story.
    AlreadyThere(HeldProof),
}

/// Result of a settled send, echoed to the UI. Family/cohort feed the
/// diagnostic event only (never the wire — family-neutral outcome).
#[derive(Debug, Clone)]
pub struct SentToDevice {
    pub pack_uuid: String,
    pub short_id: String,
    pub image_count: usize,
    pub audio_count: usize,
    pub family: DeviceFamily,
    pub firmware_cohort: FirmwareCohort,
    /// Whether the pack was written or found there already. The pack facts
    /// above describe it either way.
    pub effect: SendEffect,
    /// What to remember of the send. `None` when the library already
    /// remembers it ([`HeldProof::RememberedSend`]), or when the source has
    /// no fingerprint (the next send of that story then looks at the device
    /// again).
    pub record: Option<SendRecord>,
    /// The identifier the device answers to ONCE the pack is written. A
    /// device's identifier follows its pack index, so a pack ADDED to it
    /// changes it (a pack replaced leaves it as it was). Read back from the
    /// very volume the pack was written to; `None` when the device can no
    /// longer be read as that volume (unplugged right after the write,
    /// another device in its place). It is what lets the next send of a
    /// batch name the SAME device without guessing.
    pub device_identifier_after: Option<String>,
}

impl SentToDevice {
    /// `true` when NOTHING was written: the device already held this exact
    /// story.
    pub fn already_up_to_date(&self) -> bool {
        matches!(self.effect, SendEffect::AlreadyThere(_))
    }
}

/// Send the archive with nothing remembered of an earlier send: the device
/// is looked at, and written unless it holds the very pack.
pub fn send_archive_to_device(
    scanner: &dyn DeviceScanner,
    writer: &dyn DeviceV3PackWriter,
    request: &SendArchiveRequest,
    budget: Duration,
    on_progress: &dyn Fn(SendProgress),
) -> Result<SentToDevice, AppError> {
    send_archive_unless_held(scanner, writer, request, &[], budget, on_progress)
}

/// Send the archive UNLESS the device already holds it as it is. One of the
/// story's `known_sends` went to this very device, from the same source, and
/// the device still lists the files it wrote: nothing is read, converted or
/// written. Failing that, the device's files are compared with the pack as
/// it is prepared, and nothing is written when none differs. Either way the
/// result says so ([`SentToDevice::already_up_to_date`]).
pub fn send_archive_unless_held(
    scanner: &dyn DeviceScanner,
    writer: &dyn DeviceV3PackWriter,
    request: &SendArchiveRequest,
    known_sends: &[KnownSend],
    budget: Duration,
    on_progress: &dyn Fn(SendProgress),
) -> Result<SentToDevice, AppError> {
    let started = Instant::now();
    let (profile, mount_path) =
        resolve_send_target(scanner, &request.device_identifier, budget, started)?;

    // Read + parse the archive descriptor.
    let mut source = ArchiveSource::open(&request.archive_path)
        .map_err(|failure| archive_error(failure.cause()))?;
    let story_json = source
        .read_descriptor()
        .ok_or_else(|| archive_error("descriptor_missing"))?;
    let mut pack: StudioStoryPack =
        serde_json::from_slice(&story_json).map_err(|_| archive_error("descriptor_invalid"))?;
    apply_story_title(&mut pack, request.story_title.as_deref());

    let mut sent = send_pack(
        writer,
        &profile,
        &mount_path,
        &pack,
        &mut source,
        known_sends,
        on_progress,
    )?;
    sent.device_identifier_after =
        identifier_once_settled(scanner, &mount_path, &request.device_identifier, &sent);
    Ok(sent)
}

/// Send the story's pack with nothing remembered of an earlier send — see
/// [`send_archive_to_device`].
pub fn send_story_pack_to_device(
    scanner: &dyn DeviceScanner,
    writer: &dyn DeviceV3PackWriter,
    request: &SendStoryPackRequest,
    budget: Duration,
    on_progress: &dyn Fn(SendProgress),
) -> Result<SentToDevice, AppError> {
    send_story_pack_unless_held(scanner, writer, request, &[], budget, on_progress)
}

/// Send the story's pack UNLESS the device already holds it as it is — see
/// [`send_archive_unless_held`].
pub fn send_story_pack_unless_held(
    scanner: &dyn DeviceScanner,
    writer: &dyn DeviceV3PackWriter,
    request: &SendStoryPackRequest,
    known_sends: &[KnownSend],
    budget: Duration,
    on_progress: &dyn Fn(SendProgress),
) -> Result<SentToDevice, AppError> {
    let started = Instant::now();
    let (profile, mount_path) =
        resolve_send_target(scanner, &request.device_identifier, budget, started)?;
    let mut source = MediaStoreSource::new(request.media_dir.clone());
    let mut sent = send_pack(
        writer,
        &profile,
        &mount_path,
        &request.pack,
        &mut source,
        known_sends,
        on_progress,
    )?;
    sent.device_identifier_after =
        identifier_once_settled(scanner, &mount_path, &request.device_identifier, &sent);
    Ok(sent)
}

/// The identifier the device answers to once the send settled: read back
/// after a write (a pack added changes it), and the one the send was engaged
/// with when nothing was written (the index did not move).
fn identifier_once_settled(
    scanner: &dyn DeviceScanner,
    mount_path: &Path,
    engaged_identifier: &str,
    sent: &SentToDevice,
) -> Option<String> {
    if sent.already_up_to_date() {
        Some(engaged_identifier.to_string())
    } else {
        identifier_after_write(scanner, mount_path)
    }
}

/// The fingerprint of the pack archive at `archive_path` as a send would
/// build it — what [`send_archive_unless_held`] compares. `story_title`
/// rides the fingerprint exactly as the send rides it onto the pack (the
/// FLAM `info` line — see [`SendArchiveRequest::story_title`]): the same
/// source with a different library title is a different send. `None` when
/// the archive cannot be read as a pack (its send would be refused anyway).
pub fn archive_send_fingerprint(archive_path: &Path, story_title: Option<&str>) -> Option<String> {
    let mut source = ArchiveSource::open(archive_path).ok()?;
    let story_json = source.read_descriptor()?;
    let mut pack: StudioStoryPack = serde_json::from_slice(&story_json).ok()?;
    apply_story_title(&mut pack, story_title);
    pack_send_fingerprint(&pack, &mut source)
}

/// The fingerprint of a pack synthesized from a library story as a send
/// would build it — what [`send_story_pack_unless_held`] compares. The media
/// store names its files by content, so no file is opened.
pub fn story_pack_send_fingerprint(pack: &StudioStoryPack) -> Option<String> {
    pack_send_fingerprint(pack, &mut MediaStoreSource::new(PathBuf::new()))
}

fn pack_send_fingerprint(
    pack: &StudioStoryPack,
    source: &mut dyn PackAssetSource,
) -> Option<String> {
    let transcoded = transcode_pack(pack).ok()?;
    source_fingerprint(pack, &transcoded, source)
}

/// The FLAM `info` line of a library send: the title as the LIBRARY names
/// the story, when it has one. The archive's own `story.json` title is
/// what the source shipped — an import without a title ships none, and a
/// renamed story ships the old one — so the library's name is the one the
/// device must show. A blank title is no title: the pack keeps its own.
/// Ridden onto the pack AND its fingerprint, in both directions of the
/// comparison (see [`archive_send_fingerprint`]).
fn apply_story_title(pack: &mut StudioStoryPack, story_title: Option<&str>) {
    let Some(title) = story_title.map(str::trim).filter(|t| !t.is_empty()) else {
        return;
    };
    pack.title = Some(title.to_string());
}

/// Bumped whenever the SAME source would be WRITTEN DIFFERENTLY — a change
/// to the graph transcoding, to the image or audio normalization, to the
/// pack assembly, to the fields the fingerprint sums up (the `rustory-send-2`
/// bump added the pack's title, author and cover identity: they are written
/// on the FLAM, so a change to them is a change to the write). Every
/// fingerprint then differs from the ones remembered, and each story is
/// compared once more instead of being wrongly skipped.
const SEND_PIPELINE_VERSION: &[u8] = b"rustory-send-2";

/// What a send is built FROM, summed up in one SHA-256 (lowercase hex): the
/// pack's identity, its transcoded graph (the four index files, the night
/// mode), the pack's title, author and cover identity (the FLAM `info`
/// file and `img/thumbnail.lif` are written from them — a change to any of
/// them is a change to the write), and for each media the name it takes on
/// the device and the IDENTITY of its source bytes
/// ([`PackAssetSource::asset_identity`]). Computed before any media is
/// read or converted, so it is cheap however big the pack is. `None` when a
/// media has no identity (it is missing, or its source cannot tell): such a
/// send is never skipped.
fn source_fingerprint(
    pack: &StudioStoryPack,
    transcoded: &TranscodedPack,
    source: &mut dyn PackAssetSource,
) -> Option<String> {
    fn field(hasher: &mut Sha256, bytes: &[u8]) {
        // Length-prefixed, so two fields can never be read as one.
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(bytes);
    }
    let pack_uuid = pack_entry_uuid(pack)?;
    let mut hasher = Sha256::new();
    field(&mut hasher, SEND_PIPELINE_VERSION);
    field(&mut hasher, pack_uuid.as_bytes());
    field(&mut hasher, &transcoded.ni);
    field(&mut hasher, &transcoded.li);
    field(&mut hasher, &transcoded.ri);
    field(&mut hasher, &transcoded.si);
    field(&mut hasher, &[u8::from(transcoded.night_mode)]);
    // The FLAM `info` file (title + author) and its cover: written on the
    // device, so their absence and their change must both show.
    if let Some(title) = &pack.title {
        field(&mut hasher, title.as_bytes());
    }
    if let Some(author) = &pack.author {
        field(&mut hasher, author.as_bytes());
    }
    if let Some(identity) = source.asset_identity(THUMBNAIL_PNG_NAME) {
        field(&mut hasher, identity.as_bytes());
    }
    for (kind, assets) in [
        (b"images".as_slice(), &transcoded.images),
        (b"audios".as_slice(), &transcoded.audios),
    ] {
        field(&mut hasher, kind);
        for asset in assets {
            field(&mut hasher, asset.device_name.as_bytes());
            field(
                &mut hasher,
                source.asset_identity(&asset.source_ref)?.as_bytes(),
            );
        }
    }
    Some(
        hasher
            .finalize()
            .iter()
            .fold(String::with_capacity(64), |mut acc, b| {
                acc.push_str(&format!("{b:02x}"));
                acc
            }),
    )
}

/// Whether the connected device is the one `device_identifier` names AND
/// receives packs — the checks every send runs before it reads its pack,
/// for a caller that has long work to do before the send proper (an archive
/// to convert): a device that is gone is known before that work, not after.
/// The send still runs its own, authoritative, check.
pub fn check_send_target(
    scanner: &dyn DeviceScanner,
    device_identifier: &str,
    budget: Duration,
) -> Result<(), AppError> {
    resolve_send_target(scanner, device_identifier, budget, Instant::now()).map(|_| ())
}

/// Steps shared by both sends BEFORE any pack is read: the authoritative
/// re-scan (identity + capability re-proven live) and the fail-closed gate.
fn resolve_send_target(
    scanner: &dyn DeviceScanner,
    device_identifier: &str,
    budget: Duration,
    started: Instant,
) -> Result<(DeviceProfile, PathBuf), AppError> {
    let remaining = budget.saturating_sub(started.elapsed());
    let resolved = resolve_connected_lunii(scanner, remaining)?;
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

    // Fail-closed gate BEFORE any device mutation. The DEDICATED archive-send
    // capability (the pack engine) — never `write_story` (the round-trip of
    // an imported pack), so opening one can never open the other.
    check_operation_allowed(&profile, SupportedOperation::SendArchive)?;
    Ok((profile, mount_path))
}

/// Why a source cannot hand out one of the pack's assets. Closed set — the
/// two reasons are never folded together: a media that is THERE but too
/// large is not "missing", and the user's next gesture differs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AssetUnavailable {
    /// Not there, or there but unreadable.
    Missing,
    /// There, but over the byte bound of a single media — never loaded.
    Oversize,
}

/// Where a pack's assets come from. Each source owns the copy of its
/// "unavailable asset" SEND refusals (an archive is a file the user holds, a
/// media store is the library's own). Shared with the story archive export,
/// which reads the very same assets and words its own refusals.
pub(crate) trait PackAssetSource {
    /// Byte size of the asset, without reading it. An asset over the
    /// source's per-media bound is refused HERE already — before any work —
    /// exactly as its read would be.
    fn asset_size(&mut self, name: &str) -> Result<u64, AssetUnavailable>;
    /// Up to `max_bytes` leading bytes of the asset. `None` = absent.
    fn peek_asset(&mut self, name: &str, max_bytes: usize) -> Option<Vec<u8>>;
    /// The whole asset, bounded on the bytes actually read.
    fn read_asset(&mut self, name: &str) -> Result<Vec<u8>, AssetUnavailable>;
    /// The SEND refusal for an asset this source cannot provide.
    fn unavailable_asset_error(&self, name: &str, reason: AssetUnavailable) -> AppError;
    /// A short text that changes whenever the asset's BYTES do, obtained
    /// without reading them — what lets a send be recognized as the one
    /// already on the device. `None` when the asset is absent or the source
    /// has no such identity: the send is then never skipped. The default
    /// answers `None`.
    fn asset_identity(&mut self, name: &str) -> Option<String> {
        let _ = name;
        None
    }
}

/// The pack's files AS THE RECEIVING FAMILY HOLDS THEM: V3 (AES `.md` key +
/// IV, the SNU-forged 32-byte `bt`), V1/V2 (the shared XXTEA key, no
/// padding, the per-device-key `bt` forged from the ciphered `ri`) and FLAM
/// (the V3 512-region AES under the `.mdf`'s own word-swapped key/IV, the
/// RAW 32-byte `key`, the `info` title/author file, the LIF thumbnail — no
/// `bt`) all answer the same two questions — the index files of a pack, and
/// the file of one media — so the send engine branches on the family
/// exactly once, at the device marker.
enum PackAssembler {
    V3(V3PackAssembler),
    V1V2(V1V2PackAssembler),
    Flam(FlamPackAssembler),
}

impl PackAssembler {
    fn index_files(
        &self,
        transcoded: &TranscodedPack,
        identity: &PackIdentity,
    ) -> Vec<AssembledFile> {
        match self {
            Self::V3(assembler) => assembler.index_files(transcoded),
            Self::V1V2(assembler) => assembler.index_files(transcoded),
            // The FLAM is the only family whose index files carry the
            // pack's identity (title, author, thumbnail).
            Self::Flam(assembler) => assembler.index_files(transcoded, identity),
        }
    }

    fn media_file(&self, kind: V3MediaKind, device_name: &str, bytes: Vec<u8>) -> AssembledFile {
        match self {
            Self::V3(assembler) => assembler.media_file(kind, device_name, bytes),
            Self::V1V2(assembler) => assembler.media_file(kind, device_name, bytes),
            Self::Flam(assembler) => assembler.media_file(kind, device_name, bytes),
        }
    }
}

/// The FLAM cover bytes of a pack's source: the declared `thumbnail.png`
/// when the source offers one, else the entry stage's own picture — an
/// import without a `thumbnail.png` still ships a story the FLAM can show
/// a face for. `Ok(None)` when the source offers neither (a story without
/// a picture still plays); the OVERSIZE refusal is the source's own, like
/// for any other asset.
fn flam_cover_asset(
    source: &mut dyn PackAssetSource,
    transcoded: &TranscodedPack,
) -> Result<Option<Vec<u8>>, AppError> {
    match source.read_asset(THUMBNAIL_PNG_NAME) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(AssetUnavailable::Missing) => {
            let Some(entry_ref) = entry_image_source_ref(transcoded) else {
                return Ok(None);
            };
            match source.read_asset(entry_ref) {
                Ok(bytes) => Ok(Some(bytes)),
                Err(AssetUnavailable::Missing) => Ok(None),
                Err(AssetUnavailable::Oversize) => {
                    Err(source.unavailable_asset_error(entry_ref, AssetUnavailable::Oversize))
                }
            }
        }
        Err(AssetUnavailable::Oversize) => {
            Err(source.unavailable_asset_error(THUMBNAIL_PNG_NAME, AssetUnavailable::Oversize))
        }
    }
}

/// The source reference of the entry stage's picture, when it has one:
/// the first field of the first `ni` stage record is its image index into
/// `ri` (`-1` = no picture), and `images[i]` is the asset at index `i`.
fn entry_image_source_ref(transcoded: &TranscodedPack) -> Option<&str> {
    let index = ni_entry_image_index(&transcoded.ni)?;
    transcoded
        .images
        .get(index)
        .map(|asset| asset.source_ref.as_str())
}

/// The engine proper, from a parsed pack + its asset source to the device.
fn send_pack(
    writer: &dyn DeviceV3PackWriter,
    profile: &DeviceProfile,
    mount_path: &Path,
    pack: &StudioStoryPack,
    source: &mut dyn PackAssetSource,
    known_sends: &[KnownSend],
    on_progress: &dyn Fn(SendProgress),
) -> Result<SentToDevice, AppError> {
    let pack_uuid = pack_entry_uuid(pack).ok_or_else(|| pack_error("no_entry_node"))?;
    let short_id = short_id_from_pack_uuid(&pack_uuid).ok_or_else(|| pack_error("bad_uuid"))?;

    // Transcode the graph → binary index files + ordered asset lists.
    let transcoded = transcode_pack(pack).map_err(|_| pack_error("transcode"))?;

    // The TARGET device's marker: it re-keys the pack for THIS device — a
    // V3 `.md` carries the content key + IV (+ the SNU the forged `bt`
    // takes), a V1/V2 one the per-device key the forged `bt` is wrapped
    // with, a FLAM `.mdf` the story key/IV (+ the 32-byte `key` file) —
    // and it is what names the device from one send to the next (its
    // identifier follows its pack index, its metadata does not).
    let marker_name = if profile.family == DeviceFamily::Flam {
        FLAM_PRIMARY_MARKER
    } else {
        LUNII_PRIMARY_MARKER
    };
    let md = std::fs::read(mount_path.join(marker_name))
        .map_err(|_| device_write_error("md_unreadable"))?;
    let device_key = compute_device_key(&md);

    // What this send is built from, BEFORE any media is read or converted.
    let fingerprint = source_fingerprint(pack, &transcoded, source);

    // Nothing to do: this very device was sent this very story, from the
    // same source, and still lists every file that send wrote.
    if let Some(fingerprint) = &fingerprint {
        let held = known_sends.iter().any(|known| {
            known.device_key == device_key
                && known.pack_uuid == pack_uuid
                && &known.source_fingerprint == fingerprint
                && writer.holds_pack(mount_path, &pack_uuid, &known.content_manifest)
        });
        if held {
            return Ok(SentToDevice {
                pack_uuid,
                short_id,
                image_count: transcoded.images.len(),
                audio_count: transcoded.audios.len(),
                family: profile.family,
                firmware_cohort: profile.firmware_cohort,
                effect: SendEffect::AlreadyThere(HeldProof::RememberedSend),
                record: None,
                // Set by the entry points: the index did not move.
                device_identifier_after: None,
            });
        }
    }

    // The files that need no media (cleartext + ciphered index files, the
    // forged `bt`), then a first look at the device: nothing remembers this
    // send, but the device may hold the very pack all the same — sent before
    // sends were remembered, or from another computer. Nothing is written
    // from here on unless the device turns out to hold something else. The
    // assembler follows the device's GENERATION: V3 re-ciphers under the
    // device's own content key (the SNU forges its `bt`); V1/V2 under the
    // key every V1 and V2 shares (the per-device key from the `.md` forges
    // the `bt` from the already-ciphered `ri` — no padding, the file lengths
    // never change).
    let assembler = match profile.firmware_cohort {
        FirmwareCohort::Lunii(LuniiFirmwareCohort::V3) => PackAssembler::V3(
            V3PackAssembler::for_device(&md).map_err(|_| device_write_error("md_unreadable"))?,
        ),
        FirmwareCohort::Lunii(LuniiFirmwareCohort::OrigineV1 | LuniiFirmwareCohort::MidGenV2) => {
            PackAssembler::V1V2(
                V1V2PackAssembler::for_device(&md)
                    .map_err(|_| device_write_error("md_unreadable"))?,
            )
        }
        FirmwareCohort::Flam(FlamFirmwareCohort::Gen1) => PackAssembler::Flam(
            FlamPackAssembler::for_device(&md).map_err(|_| device_write_error("md_unreadable"))?,
        ),
    };
    // The identity the FLAM writes onto the device (its `info` file and
    // `img/thumbnail.lif`): the pack's declared title/author — the planner
    // rides the library title onto synthesized packs — and the cover: the
    // source's `thumbnail.png` when it has one, else the entry stage's own
    // picture (the picture the library shows for the story — an import
    // without a `thumbnail.png` would otherwise ship a story the FLAM
    // cannot name: "No data"). The other families ignore it. An absent
    // cover is skipped (a story without a picture still plays); an OVERSIZE
    // one is refused like any other asset of the source.
    let identity = match &assembler {
        PackAssembler::Flam(_) => PackIdentity {
            title: pack.title.clone(),
            author: pack.author.clone(),
            thumbnail: flam_cover_asset(source, &transcoded)?,
        },
        _ => PackIdentity::default(),
    };
    let mut files = assembler.index_files(&transcoded, &identity);
    let index_file_count = files.len();
    let media = [
        (V3MediaKind::Image, &transcoded.images),
        (V3MediaKind::Audio, &transcoded.audios),
    ];
    let media_paths: Vec<String> = media
        .iter()
        .flat_map(|(kind, assets)| {
            assets
                .iter()
                .map(|asset| v3_media_rel_path(*kind, &asset.device_name))
        })
        .collect();
    let mut device_copy = DeviceCopy::look(writer, mount_path, &pack_uuid, &files, &media_paths);

    // Plan the progress: the cost of every asset (a transcode is what it
    // is BEFORE the work starts — a cheap header peek decides), the reading
    // back of the device's media when it may hold the pack, then the write,
    // on one shared scale.
    let plan = ProgressPlan::new(&transcoded, source, device_copy.may_be_same())?;

    // The device's free bytes, read ONCE before any work: every room check
    // below compares against this single snapshot. `None` = the platform
    // cannot answer, and the checks stand down rather than refuse a send
    // they cannot justify (the write itself stays the last word).
    let free_space = writer.free_space(mount_path);
    // Running total of the DEVICE-READY asset bytes normalized so far. The
    // assembled pack carries every one of them plus its index files, so this
    // is a genuine LOWER BOUND of what the write will need: the moment it
    // alone exceeds the free space, the send is certainly too big and stops
    // there, instead of transcoding to the end for nothing.
    let mut device_ready_bytes: u64 = 0;

    let mut done_cost = 0.0f64;
    let report = |done: f64, phase: SendPhase| {
        let pct = (done / plan.total * f64::from(PROGRESS_END)).round() as u8;
        on_progress(SendProgress {
            percent: pct.min(PROGRESS_END),
            phase,
        });
    };

    // A source file that a picture AND a sound both name is one asset: it
    // is read and normalized once, as the picture it is met as first, and
    // both files of the pack carry those bytes.
    let named_by_both: std::collections::HashSet<&str> = {
        let pictures: std::collections::HashSet<&str> = transcoded
            .images
            .iter()
            .map(|asset| asset.source_ref.as_str())
            .collect();
        transcoded
            .audios
            .iter()
            .map(|asset| asset.source_ref.as_str())
            .filter(|reference| pictures.contains(reference))
            .collect()
    };
    let mut ready_for_both: std::collections::HashMap<&str, Vec<u8>> =
        std::collections::HashMap::new();

    // Read every referenced asset and NORMALIZE it to the device format:
    // images → BMP 320×240 4-bit RLE4 (PNG/JPEG sources are converted;
    // already-device-ready BMPs pass verbatim), audio → bare mono 44100 Hz
    // MP3 (ID3 stripped verbatim; m4a / stereo / 48 kHz TRANSCODED;
    // undecodable audio refused BEFORE any device byte). A raw export would
    // otherwise reach the device as files it cannot decode — a blank menu
    // image, then "Error SD Card". Each asset is then assembled into its
    // file (ciphered for the device, under its device name — one file per
    // asset, no two assets of a kind share a name), and its size is held
    // against the size of the file the device lists under that name.
    for (kind, assets) in media {
        for asset in assets {
            let filename = asset.source_ref.as_str();
            let device_ready = match ready_for_both.get(filename) {
                Some(ready) => ready.clone(),
                None => {
                    let bytes = source
                        .read_asset(filename)
                        .map_err(|reason| source.unavailable_asset_error(filename, reason))?;
                    let ready = match kind {
                        V3MediaKind::Image => to_device_image(&bytes),
                        V3MediaKind::Audio => to_device_audio(&bytes),
                    }
                    .map_err(|e| asset_convert_error(filename, e))?;
                    if named_by_both.contains(filename) {
                        ready_for_both.insert(filename, ready.clone());
                    }
                    ready
                }
            };
            device_ready_bytes += device_ready.len() as u64;
            let file = assembler.media_file(kind, &asset.device_name, device_ready);
            device_copy.note_media(&file);
            // A pack the device may already hold needs no room there: the
            // room is only asked for once a file is known to differ — and
            // then for everything normalized so far, since all of it will
            // be written.
            if !device_copy.may_be_same() {
                ensure_device_room(free_space, device_ready_bytes, SpaceProof::AtLeast)?;
            }
            files.push(file);
            done_cost += plan.cost_of(filename);
            report(done_cost, SendPhase::Preparing);
        }
    }
    let assets_done = plan.asset_cost;

    // Index files, names and sizes all say "the same pack": read the
    // device's media back and compare them, byte for byte, with the ones
    // about to be written. A media edited in its middle keeps its name and
    // may keep its size — nothing short of its bytes tells.
    if device_copy.may_be_same() {
        report(assets_done, SendPhase::Comparing);
        let media_files = &files[index_file_count..];
        let media_bytes: u64 = media_files.iter().map(|file| file.bytes.len() as u64).sum();
        device_copy.compare_media(media_files, &|compared| {
            let frac = if media_bytes == 0 {
                1.0
            } else {
                (compared as f64 / media_bytes as f64).min(1.0)
            };
            report(assets_done + frac * plan.compare_cost, SendPhase::Comparing);
        });
    }

    let instead_of = match device_copy.settle() {
        // Nothing to write: the device holds every file of the pack, byte
        // for byte, as it was about to be written. Remembered, so the next
        // send of this story to this device settles at once — with the
        // manifest of the folder as it stands, which is what the device
        // will be asked for.
        Ok(content_manifest) => {
            return Ok(SentToDevice {
                pack_uuid,
                short_id,
                image_count: transcoded.images.len(),
                audio_count: transcoded.audios.len(),
                family: profile.family,
                firmware_cohort: profile.firmware_cohort,
                effect: SendEffect::AlreadyThere(HeldProof::DeviceFiles),
                record: fingerprint.map(|source_fingerprint| SendRecord {
                    device_key,
                    source_fingerprint,
                    content_manifest,
                }),
                // Set by the entry points: the index did not move.
                device_identifier_after: None,
            });
        }
        Err(difference) => difference,
    };

    // The EXACT room check, on the bytes actually about to be written and
    // BEFORE the first of them. Every assembled file has a path of its own
    // (an asset referenced by several stages is ONE asset, and no two assets
    // share a device name), so the need is the plain sum. The writer stages
    // the whole pack on the volume before promoting it and only then drops
    // the pack it replaces, so a replacement discounts nothing. This models
    // no filesystem slack (cluster rounding, directory entries), so a pack
    // that fits by a hair can still be refused by the device itself — with
    // its own reason, after this check passed.
    let required_bytes: u64 = files.iter().map(|file| file.bytes.len() as u64).sum();
    ensure_device_room(free_space, required_bytes, SpaceProof::Exact)?;

    // Write to the device (atomic staging + promotion + `.pi`). The phase
    // is named before the first byte, so the screen says "sending" from the
    // moment — and only from the moment — the device is written to. The
    // writer's per-file byte progress then fills the write share of the
    // scale so the bar keeps moving through the (I/O-bound) device write.
    // The share of the comparison is behind either way: run, or skipped.
    let write_start = assets_done + plan.compare_cost;
    report(write_start, SendPhase::Writing);
    let write_report = |p: WriteProgress| {
        if p.bytes_total == 0 {
            return;
        }
        let frac = (p.bytes_done as f64 / p.bytes_total as f64).min(1.0);
        report(write_start + frac * plan.write_cost, SendPhase::Writing);
    };
    writer
        .write_pack(mount_path, &pack_uuid, &files, &write_report)
        .map_err(|_| device_write_error("write_rejected"))?;

    // What to remember so this story is not sent to this device again as
    // long as neither changes: where it went, what it was built from, and
    // the files it left there.
    let record = fingerprint.map(|source_fingerprint| SendRecord {
        device_key,
        source_fingerprint,
        content_manifest: pack_manifest(
            files
                .iter()
                .map(|file| (file.rel_path.as_str(), file.bytes.len() as u64)),
        ),
    });

    Ok(SentToDevice {
        pack_uuid,
        short_id,
        image_count: transcoded.images.len(),
        audio_count: transcoded.audios.len(),
        family: profile.family,
        firmware_cohort: profile.firmware_cohort,
        effect: SendEffect::Written { instead_of },
        record,
        // Read back by the entry points, which hold the scanner.
        device_identifier_after: None,
    })
}

/// The send's work plan (see the cost constants): per-asset costs summed
/// into the asset share, the share of reading the device's media back when
/// the device may hold the pack, plus the write share, on one scale.
struct ProgressPlan {
    costs: std::collections::HashMap<String, f64>,
    asset_cost: f64,
    /// `0` when the device is known not to hold the pack: nothing is read
    /// back.
    compare_cost: f64,
    write_cost: f64,
    total: f64,
}

impl ProgressPlan {
    fn new(
        transcoded: &crate::domain::device::TranscodedPack,
        source: &mut dyn PackAssetSource,
        device_may_hold_the_pack: bool,
    ) -> Result<Self, AppError> {
        let mut costs = std::collections::HashMap::new();
        let mut asset_cost = 0.0f64;
        let mut write_cost = 0.0f64;
        for filename in transcoded.images.iter().map(|asset| &asset.source_ref) {
            if costs.contains_key(filename) {
                continue;
            }
            let size = source
                .asset_size(filename)
                .map_err(|reason| source.unavailable_asset_error(filename, reason))?
                as f64;
            let cost = size * READ_COST + IMAGE_COST_BYTES;
            costs.insert(filename.clone(), cost);
            asset_cost += cost;
            write_cost += size;
        }
        for filename in transcoded.audios.iter().map(|asset| &asset.source_ref) {
            if costs.contains_key(filename) {
                continue;
            }
            let size = source
                .asset_size(filename)
                .map_err(|reason| source.unavailable_asset_error(filename, reason))?
                as f64;
            let device_ready = source
                .peek_asset(filename, AUDIO_PEEK_BYTES)
                .is_some_and(|head| audio_is_device_ready(&head));
            let cost = size
                * if device_ready {
                    READ_COST
                } else {
                    TRANSCODE_COST
                };
            costs.insert(filename.clone(), cost);
            asset_cost += cost;
            write_cost += size;
        }
        let compare_cost = if device_may_hold_the_pack {
            write_cost * COMPARE_COST
        } else {
            0.0
        };
        // A pack of index files only still has a (tiny) write.
        let total = (asset_cost + compare_cost + write_cost).max(1.0);
        Ok(Self {
            costs,
            asset_cost,
            compare_cost,
            write_cost,
            total,
        })
    }

    fn cost_of(&self, filename: &str) -> f64 {
        self.costs.get(filename).copied().unwrap_or(0.0)
    }
}

/// The pack UUID = the entry ("squareOne") stage node's uuid, falling back to
/// the first stage node. `None` for an empty pack. Lowercased: some community
/// archives carry uppercase hex, but every downstream consumer (`short_id`,
/// `.pi` bytes, the wire) requires the canonical lowercase form.
fn pack_entry_uuid(pack: &StudioStoryPack) -> Option<String> {
    pack.stage_nodes
        .iter()
        .find(|n| n.square_one)
        .or_else(|| pack.stage_nodes.first())
        .map(|n| n.uuid.to_ascii_lowercase())
}

// ===== Archive source =====

/// The assets (and the descriptor) of a STUdio-format pack archive.
pub(crate) struct ArchiveSource {
    archive: zip::ZipArchive<std::fs::File>,
}

/// Why a pack archive could not be opened. Closed set — the caller words
/// the refusal for its own gesture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ArchiveOpenFailure {
    /// Not a regular readable file.
    Open,
    /// Not a zip archive.
    NotAZip,
    /// More entries than a pack may carry.
    TooManyEntries,
}

impl ArchiveOpenFailure {
    /// Stable diagnostic tag. Closed set.
    pub(crate) const fn cause(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::NotAZip => "not_a_zip",
            Self::TooManyEntries => "too_many_entries",
        }
    }
}

impl ArchiveSource {
    /// Open the pack archive at `path` (a regular file, a zip, within the
    /// entry-count bound).
    pub(crate) fn open(path: &Path) -> Result<Self, ArchiveOpenFailure> {
        let meta = std::fs::symlink_metadata(path).map_err(|_| ArchiveOpenFailure::Open)?;
        if !meta.is_file() {
            return Err(ArchiveOpenFailure::Open);
        }
        let file = std::fs::File::open(path).map_err(|_| ArchiveOpenFailure::Open)?;
        let archive = zip::ZipArchive::new(file).map_err(|_| ArchiveOpenFailure::NotAZip)?;
        if archive.len() > MAX_ARCHIVE_ENTRIES {
            return Err(ArchiveOpenFailure::TooManyEntries);
        }
        Ok(Self { archive })
    }

    /// The pack descriptor (`story.json`), bounded. `None` = absent or
    /// oversize.
    pub(crate) fn read_descriptor(&mut self) -> Option<Vec<u8>> {
        read_entry(&mut self.archive, STORY_JSON_NAME, MAX_STORY_JSON_BYTES).ok()
    }
}

impl PackAssetSource for ArchiveSource {
    /// The entry's CRC-32 and size, as the archive's own directory records
    /// them: the entry is not decompressed.
    fn asset_identity(&mut self, name: &str) -> Option<String> {
        for candidate in entry_candidates(name) {
            if let Ok(entry) = self.archive.by_name(&candidate) {
                if !entry.is_file() {
                    return None;
                }
                return Some(format!("zip:{:08x}:{}", entry.crc32(), entry.size()));
            }
        }
        None
    }

    fn asset_size(&mut self, name: &str) -> Result<u64, AssetUnavailable> {
        for candidate in entry_candidates(name) {
            if let Ok(entry) = self.archive.by_name(&candidate) {
                if !entry.is_file() {
                    return Err(AssetUnavailable::Missing);
                }
                let size = entry.size();
                return if size > MAX_ARCHIVE_MEDIA_BYTES {
                    Err(AssetUnavailable::Oversize)
                } else {
                    Ok(size)
                };
            }
        }
        Err(AssetUnavailable::Missing)
    }

    fn peek_asset(&mut self, name: &str, max_bytes: usize) -> Option<Vec<u8>> {
        for candidate in entry_candidates(name) {
            if let Ok(mut entry) = self.archive.by_name(&candidate) {
                if !entry.is_file() {
                    return None;
                }
                let mut buf = Vec::new();
                entry
                    .by_ref()
                    .take(max_bytes as u64)
                    .read_to_end(&mut buf)
                    .ok()?;
                return Some(buf);
            }
        }
        None
    }

    fn read_asset(&mut self, name: &str) -> Result<Vec<u8>, AssetUnavailable> {
        read_entry(&mut self.archive, name, MAX_ARCHIVE_MEDIA_BYTES)
    }

    fn unavailable_asset_error(&self, name: &str, reason: AssetUnavailable) -> AppError {
        match reason {
            AssetUnavailable::Missing => archive_asset_error(name),
            AssetUnavailable::Oversize => archive_asset_oversize_error(name),
        }
    }
}

/// `story.json` lives at the root; assets under `assets/`. The plain name is
/// tried first (the descriptor), then the prefixed form.
fn entry_candidates(name: &str) -> [String; 2] {
    [name.to_string(), format!("{ASSETS_PREFIX}{name}")]
}

/// Read one entry (bare `<name>` first, then `assets/<name>`), bounded by
/// `max_bytes` (inclusive). The DECLARED size refuses an honest oversize
/// entry before a single byte of it is inflated; the bound is then
/// re-applied to the bytes actually read, so a lying header gains nothing.
fn read_entry(
    archive: &mut zip::ZipArchive<std::fs::File>,
    name: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, AssetUnavailable> {
    for candidate in entry_candidates(name) {
        let Ok(mut entry) = archive.by_name(&candidate) else {
            continue;
        };
        if !entry.is_file() {
            return Err(AssetUnavailable::Missing);
        }
        if entry.size() > max_bytes {
            return Err(AssetUnavailable::Oversize);
        }
        let mut buf = Vec::new();
        entry
            .by_ref()
            .take(max_bytes.saturating_add(1))
            .read_to_end(&mut buf)
            .map_err(|_| AssetUnavailable::Missing)?;
        if buf.len() as u64 > max_bytes {
            return Err(AssetUnavailable::Oversize);
        }
        return Ok(buf);
    }
    Err(AssetUnavailable::Missing)
}

// ===== Media-store source =====

/// Assets of a synthesized story pack: the node-media store's `<hash>.<ext>`
/// files, read through the store's own guarded reader (bare-name check,
/// re-sniff) — a crafted reference can never escape the store directory.
pub(crate) struct MediaStoreSource {
    media_dir: PathBuf,
}

impl MediaStoreSource {
    /// The assets of the node-media store at `media_dir`.
    pub(crate) fn new(media_dir: PathBuf) -> Self {
        Self { media_dir }
    }
}

impl PackAssetSource for MediaStoreSource {
    /// The store names each file by its content (`<hash>.<ext>`): the name
    /// IS the identity, and no file is opened.
    fn asset_identity(&mut self, name: &str) -> Option<String> {
        is_bare_file_name(name).then(|| format!("store:{name}"))
    }

    fn asset_size(&mut self, name: &str) -> Result<u64, AssetUnavailable> {
        if !is_bare_file_name(name) {
            return Err(AssetUnavailable::Missing);
        }
        let size = std::fs::metadata(self.media_dir.join(name))
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .ok_or(AssetUnavailable::Missing)?;
        // The store's own read-back ceiling: nothing it admitted is larger,
        // so only a file altered behind its back lands here.
        if size > WEB_MAX_MEDIA_BYTES as u64 {
            return Err(AssetUnavailable::Oversize);
        }
        Ok(size)
    }

    fn peek_asset(&mut self, name: &str, max_bytes: usize) -> Option<Vec<u8>> {
        if !is_bare_file_name(name) {
            return None;
        }
        let file = std::fs::File::open(self.media_dir.join(name)).ok()?;
        let mut buf = Vec::new();
        file.take(max_bytes as u64).read_to_end(&mut buf).ok()?;
        Some(buf)
    }

    fn read_asset(&mut self, name: &str) -> Result<Vec<u8>, AssetUnavailable> {
        match read_media(&self.media_dir, name) {
            Ok((bytes, _)) => Ok(bytes),
            Err(NodeMediaError::Oversize) => Err(AssetUnavailable::Oversize),
            Err(_) => Err(AssetUnavailable::Missing),
        }
    }

    fn unavailable_asset_error(&self, name: &str, reason: AssetUnavailable) -> AppError {
        match reason {
            AssetUnavailable::Missing => media_asset_error(name),
            AssetUnavailable::Oversize => media_asset_oversize_error(name),
        }
    }
}

/// A bare file name: no path separators, no parent reference.
fn is_bare_file_name(name: &str) -> bool {
    !name.is_empty() && !name.contains('/') && !name.contains('\\') && !name.contains("..")
}

// ===== Errors =====

fn device_changed_error(cause: &'static str) -> AppError {
    AppError::device_write_failed(
        "Envoi impossible: l'appareil connecté a changé.",
        "Rebranche l'appareil souhaité puis relance l'envoi.",
    )
    .with_details(serde_json::json!({ "source": "device_changed", "cause": cause }))
}

fn archive_error(cause: &'static str) -> AppError {
    AppError::device_write_failed(
        "Envoi impossible: le pack source est illisible.",
        "Vérifie que le fichier est bien une archive de pack (.zip) valide.",
    )
    .with_details(serde_json::json!({ "source": "archive", "cause": cause }))
}

/// The pack's graph cannot become a device pack (no entry node, a dangling
/// reference, a non-canonical uuid). For an archive that is a malformed
/// descriptor; for a synthesized story pack it cannot happen by
/// construction — kept fail-closed under the archive copy.
fn pack_error(cause: &'static str) -> AppError {
    archive_error(cause)
}

fn archive_asset_error(filename: &str) -> AppError {
    AppError::device_write_failed(
        "Envoi impossible: un média du pack est introuvable dans l'archive.",
        "Vérifie l'intégrité de l'archive de pack puis réessaie.",
    )
    .with_details(serde_json::json!({
        "source": "archive",
        "cause": "asset_missing",
        // Only the device basename (8 hex), never a path.
        "asset": crate::domain::device::pack_transcode::device_asset_basename(filename),
    }))
}

/// A media of the pack IS in the archive but weighs more than a single
/// media may ([`MAX_ARCHIVE_MEDIA_BYTES`]) — never loaded, and never worded
/// as an absence: the archive is intact, one of its files is too large.
fn archive_asset_oversize_error(filename: &str) -> AppError {
    AppError::device_write_failed(
        format!(
            "Envoi impossible: un média du pack dépasse la taille autorisée ({}).",
            format_device_bytes(MAX_ARCHIVE_MEDIA_BYTES)
        ),
        "Dans l'archive d'origine, remplace ce média par un fichier plus léger, réimporte l'archive dans Rustory, puis réessaie l'envoi.",
    )
    .with_details(serde_json::json!({
        "source": "archive",
        "cause": "asset_oversize",
        "max_bytes": MAX_ARCHIVE_MEDIA_BYTES,
        // Only the device basename (8 hex), never a path.
        "asset": crate::domain::device::pack_transcode::device_asset_basename(filename),
    }))
}

/// A media the story's structure references is not in the library's store
/// (removed, or the store is damaged) — the send never reaches the device.
fn media_asset_error(filename: &str) -> AppError {
    AppError::device_write_failed(
        "Envoi impossible: un média de l'histoire est introuvable dans la bibliothèque.",
        "Rouvre l'histoire pour vérifier ses épisodes (audio et image), puis réessaie l'envoi.",
    )
    .with_details(serde_json::json!({
        "source": "media_store",
        "cause": "asset_missing",
        // Only the device basename (8 hex), never a path.
        "asset": crate::domain::device::pack_transcode::device_asset_basename(filename),
    }))
}

/// A media of the library's store weighs more than the store itself admits
/// (a file altered behind its back) — never loaded, and named for what it
/// is rather than as a missing media.
fn media_asset_oversize_error(filename: &str) -> AppError {
    AppError::device_write_failed(
        format!(
            "Envoi impossible: un média de l'histoire dépasse la taille autorisée ({}).",
            format_device_bytes(WEB_MAX_MEDIA_BYTES as u64)
        ),
        "Rouvre l'histoire pour remplacer ce média par un fichier plus léger, puis réessaie l'envoi.",
    )
    .with_details(serde_json::json!({
        "source": "media_store",
        "cause": "asset_oversize",
        "max_bytes": WEB_MAX_MEDIA_BYTES as u64,
        // Only the device basename (8 hex), never a path.
        "asset": crate::domain::device::pack_transcode::device_asset_basename(filename),
    }))
}

/// A media exists but cannot be made device-playable (an undecodable image,
/// or audio no decoder recognizes). Refused BEFORE any device byte: sent
/// as-is it would fail ON the device as an opaque "Error SD Card".
fn asset_convert_error(filename: &str, err: AssetConvertError) -> AppError {
    AppError::device_write_failed(
        "Envoi impossible: un média n'est pas dans un format lisible par l'appareil.",
        "Vérifie que les images sont des PNG/JPEG/BMP valides et les audios des fichiers MP3, M4A, WAV ou OGG lisibles, puis réessaie.",
    )
    .with_details(serde_json::json!({
        "source": "asset_convert",
        "cause": err.diagnostic_tag(),
        // Only the device basename (8 hex), never a path.
        "asset": crate::domain::device::pack_transcode::device_asset_basename(filename),
    }))
}

/// How well the caller knows the byte need it is checking: the running
/// lower bound during asset normalization, or the assembled pack's exact
/// size. Only the wording differs — both refuse before any device byte.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SpaceProof {
    AtLeast,
    Exact,
}

/// Refuse the send when the device cannot hold `required` bytes. An unknown
/// free space (`None`) never refuses.
fn ensure_device_room(
    free_space: Option<u64>,
    required: u64,
    proof: SpaceProof,
) -> Result<(), AppError> {
    let Some(available) = free_space else {
        return Ok(());
    };
    match check_device_space(required, available) {
        DeviceSpaceVerdict::Fits => Ok(()),
        DeviceSpaceVerdict::Short { missing } => {
            Err(not_enough_space_error(required, available, missing, proof))
        }
    }
}

/// The device has less free space than the pack needs — refused with the
/// missing amount named, BEFORE any device byte. `details` carries the raw
/// figures for support; the message carries the one the user acts on.
fn not_enough_space_error(
    required: u64,
    available: u64,
    missing: u64,
    proof: SpaceProof,
) -> AppError {
    let missing_text = format_device_bytes(missing);
    let message = match proof {
        SpaceProof::Exact => {
            format!("Envoi impossible: il manque {missing_text} d'espace libre sur l'appareil.")
        }
        SpaceProof::AtLeast => {
            format!(
                "Envoi impossible: il manque au moins {missing_text} d'espace libre sur l'appareil."
            )
        }
    };
    AppError::device_write_failed(
        message,
        "Supprime une histoire de l'appareil puis relance l'envoi.",
    )
    .with_details(serde_json::json!({
        "source": "device_space",
        "cause": "not_enough_space",
        "exact": proof == SpaceProof::Exact,
        "required_bytes": required,
        "available_bytes": available,
        "missing_bytes": missing,
    }))
}

fn device_write_error(cause: &'static str) -> AppError {
    AppError::device_write_failed(
        "Envoi impossible: l'appareil a refusé l'écriture.",
        "Vérifie que l'appareil est bien connecté puis réessaie.",
    )
    .with_details(serde_json::json!({ "source": "device_write", "cause": cause }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::device::{
        compute_device_identifier, v1_v2_cipher_in_place, v1_v2_decipher_in_place,
        MockDeviceScanner, LUNII_V1_V2_GENERIC_KEY,
    };

    const V1_METADATA_VERSION: u8 = 3;
    const V3_METADATA_VERSION: u8 = 7;

    /// The identifier `enqueue_supported_lunii` synthesizes (`.pi` = MOCK_PI,
    /// serial = MOCK_SERIAL) — the value a matching request must carry.
    fn mock_identifier() -> String {
        compute_device_identifier(b"MOCK_PI", Some("MOCK_SERIAL"))
    }

    /// A `DeviceV3PackWriter` that records the pack UUID + file count it was
    /// asked to write, the byte total it would land on the volume, and
    /// answers a programmable free space (`None` by default — unknown, so
    /// the room checks stand down).
    #[derive(Default)]
    struct RecordingWriter {
        calls: std::sync::Mutex<Vec<(String, usize)>>,
        written_bytes: std::sync::Mutex<u64>,
        free_space: Option<u64>,
        /// The files of the LAST `write_pack` call, verbatim — the regime
        /// assertions read them (ciphering, padding, the forged `bt`).
        last_files: std::sync::Mutex<Vec<crate::infrastructure::device::AssembledFile>>,
    }
    impl RecordingWriter {
        fn with_free_space(bytes: u64) -> Self {
            Self {
                free_space: Some(bytes),
                ..Self::default()
            }
        }
    }
    impl DeviceV3PackWriter for RecordingWriter {
        fn free_space(&self, _mount: &Path) -> Option<u64> {
            self.free_space
        }

        fn write_pack(
            &self,
            _mount: &Path,
            pack_uuid: &str,
            files: &[crate::infrastructure::device::AssembledFile],
            progress: &dyn Fn(WriteProgress),
        ) -> Result<(), crate::domain::transfer::TransferFailureCause> {
            self.calls
                .lock()
                .unwrap()
                .push((pack_uuid.to_string(), files.len()));
            *self.last_files.lock().unwrap() = files.to_vec();
            // What the volume gains: every file of the pack, each on a path
            // of its own.
            let total: u64 = files.iter().map(|f| f.bytes.len() as u64).sum();
            *self.written_bytes.lock().unwrap() = total;
            // Report a complete write, like the real writer's last tick.
            progress(WriteProgress {
                bytes_done: total,
                bytes_total: total,
            });
            Ok(())
        }
    }

    #[test]
    fn refuses_before_any_write_when_the_device_is_absent() {
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_no_device();
        let writer = RecordingWriter::default();
        let req = SendArchiveRequest {
            device_identifier: "0123456789abcdef0123456789abcdef".into(),
            archive_path: PathBuf::from("/nonexistent.zip"),
            story_title: None,
        };
        let err =
            send_archive_to_device(&scanner, &writer, &req, Duration::from_millis(200), &|_| {})
                .expect_err("absent device refuses");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["code"],
            "DEVICE_WRITE_FAILED"
        );
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "no write attempted"
        );
    }

    #[test]
    fn passes_the_v1_gate_then_fails_honestly_on_an_unreadable_archive() {
        // V1's matrix line OPENS `send_archive` alongside the round-trip
        // `write_story` — the flow must get PAST the capability gate (no
        // DEVICE_UNSUPPORTED) and only then refuse the unreadable source
        // archive. (V3's twin covers the other direction: a device whose
        // `write_story` is closed still passes this gate.)
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V1_METADATA_VERSION);
        let writer = RecordingWriter::default();
        let req = SendArchiveRequest {
            device_identifier: mock_identifier(),
            archive_path: PathBuf::from("/nonexistent.zip"),
            story_title: None,
        };
        let err =
            send_archive_to_device(&scanner, &writer, &req, Duration::from_millis(200), &|_| {})
                .expect_err("missing archive refuses");
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "archive");
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "no write attempted"
        );
    }

    #[test]
    fn passes_the_v3_gate_then_fails_honestly_on_an_unreadable_archive() {
        // V3's matrix line CLOSES `write_story` but OPENS `send_archive` —
        // the flow must get PAST the capability gate (no DEVICE_UNSUPPORTED)
        // and only then refuse the unreadable source archive.
        let scanner = MockDeviceScanner::new();
        scanner.enqueue_supported_lunii(V3_METADATA_VERSION);
        let writer = RecordingWriter::default();
        let req = SendArchiveRequest {
            device_identifier: mock_identifier(),
            archive_path: PathBuf::from("/nonexistent.zip"),
            story_title: None,
        };
        let err =
            send_archive_to_device(&scanner, &writer, &req, Duration::from_millis(200), &|_| {})
                .expect_err("missing archive refuses");
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "archive");
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "no write attempted"
        );
    }

    #[test]
    fn pack_entry_uuid_prefers_the_square_one_node() {
        let json = r#"{"version":1,"nightModeAvailable":false,"actionNodes":[],
            "stageNodes":[
              {"uuid":"aaa","squareOne":false,"controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}},
              {"uuid":"bbb","squareOne":true,"controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}
            ]}"#;
        let pack: StudioStoryPack = serde_json::from_str(json).unwrap();
        assert_eq!(pack_entry_uuid(&pack).as_deref(), Some("bbb"));
    }

    #[test]
    fn pack_entry_uuid_lowercases_an_uppercase_community_uuid() {
        // Some community archives carry uppercase hex; every downstream
        // consumer (short id, `.pi` bytes, the wire) needs canonical
        // lowercase.
        let json = r#"{"version":1,"nightModeAvailable":false,"actionNodes":[],
            "stageNodes":[
              {"uuid":"ABABABAB-ABAB-ABAB-ABAB-ABABFAC5562D","squareOne":true,"controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}
            ]}"#;
        let pack: StudioStoryPack = serde_json::from_str(json).unwrap();
        assert_eq!(
            pack_entry_uuid(&pack).as_deref(),
            Some("abababab-abab-abab-abab-ababfac5562d")
        );
    }

    /// Ground-truth harness of the WHOLE wired service against a scratch V3
    /// mount seeded with a real device's markers — the strongest
    /// pre-hardware validation of the app path (real scanner → gate →
    /// archive read → transcode → cipher → atomic write), byte-compared
    /// against a folder captured from the real device. Env-gated like every
    /// V3 ground-truth test:
    ///
    /// - `RUSTORY_DEVICE_MOUNT_ROOTS` — points the system scanner at the
    ///   scratch mount (set it to the mount path itself);
    /// - `RUSTORY_TEST_SEND_MOUNT` — the scratch mount dir, pre-seeded with
    ///   a REAL `.md` + `.pi` (never a live device!);
    /// - `RUSTORY_TEST_SEND_ZIP` — the source pack archive;
    /// - `RUSTORY_TEST_SEND_UUID` — the expected pack uuid;
    /// - `RUSTORY_TEST_SEND_CONTENT_REF` — the device-truth
    ///   `.content/<SHORTID>` capture to byte-compare against.
    #[test]
    #[ignore]
    fn sends_a_real_archive_to_a_scratch_v3_mount_and_matches_the_device_truth() {
        use crate::infrastructure::device::{SystemDeviceScanner, SystemDeviceV3PackWriter};

        let mount = PathBuf::from(env_or_skip("RUSTORY_TEST_SEND_MOUNT"));
        let zip = PathBuf::from(env_or_skip("RUSTORY_TEST_SEND_ZIP"));
        let expected_uuid = env_or_skip("RUSTORY_TEST_SEND_UUID");
        let content_ref = PathBuf::from(env_or_skip("RUSTORY_TEST_SEND_CONTENT_REF"));
        assert!(
            std::env::var(crate::infrastructure::device::EXTRA_MOUNT_ROOTS_ENV).is_ok(),
            "point RUSTORY_DEVICE_MOUNT_ROOTS at the scratch mount"
        );

        // 1. The REAL scanner resolves the scratch mount as a supported V3.
        let scanner = SystemDeviceScanner::default();
        let resolved =
            resolve_connected_lunii(&scanner, Duration::from_secs(10)).expect("scan the mount");
        let profile = match resolved.outcome {
            ConnectedLuniiOutcome::Supported(p) => p,
            other => panic!("expected a supported V3 scratch mount, got {other:?}"),
        };

        // 2. The WHOLE service, with the production writer.
        let out = send_archive_to_device(
            &scanner,
            &SystemDeviceV3PackWriter,
            &SendArchiveRequest {
                device_identifier: profile.device_identifier,
                archive_path: zip,
                story_title: None,
            },
            Duration::from_secs(300),
            &|_| {},
        )
        .expect("send the archive");
        assert_eq!(out.pack_uuid, expected_uuid);

        // 3. Byte-compare the written pack against the device-truth capture:
        //    same file set, identical bytes, file by file.
        let written = mount.join(".content").join(&out.short_id);
        let reference = collect_files(&content_ref);
        assert!(!reference.is_empty(), "empty reference capture");
        let produced = collect_files(&written);
        assert_eq!(
            produced.keys().collect::<Vec<_>>(),
            reference.keys().collect::<Vec<_>>(),
            "file sets differ"
        );
        for (rel, ref_bytes) in &reference {
            assert_eq!(
                produced.get(rel).expect("present"),
                ref_bytes,
                "bytes differ for {rel}"
            );
        }

        // 4. The pack is indexed exactly once (idempotent `.pi` append).
        let pi = std::fs::read(mount.join(".pi")).expect("read .pi");
        let uuid_bytes =
            crate::domain::transfer::pack_uuid_bytes(&out.pack_uuid).expect("uuid bytes");
        let listed = pi
            .chunks_exact(16)
            .filter(|c| *c == uuid_bytes.as_slice())
            .count();
        assert_eq!(listed, 1, "the pack must be listed exactly once in .pi");
    }

    /// Ground-truth harness of the WHOLE REWORKED path (single entry point):
    /// import a `.zip` via `accept_structured_archive_creation` (which RETAINS
    /// the source archive), then RESOLVE that retained archive by story id (as
    /// the `send_pack_to_device` command does) and send it to the real device.
    /// Proves retention → resolution → transcode → cipher → write end-to-end.
    /// Same env gating, plus the import happens into a fresh temp DB +
    /// app_data_dir (no picker, no library dependency).
    ///
    /// - `RUSTORY_DEVICE_MOUNT_ROOTS` — points the scanner at the real mount;
    /// - `RUSTORY_TEST_SEND_MOUNT` — the mount dir (byte-compare target);
    /// - `RUSTORY_TEST_SEND_ZIP` — the source pack archive to import + send;
    /// - `RUSTORY_TEST_SEND_UUID` — the expected pack uuid;
    /// - `RUSTORY_TEST_SEND_CONTENT_REF` — the device-truth `.content/<SHORTID>`.
    #[test]
    #[ignore]
    fn imports_with_retention_then_sends_the_retained_archive_matching_device_truth() {
        use crate::application::import_export::archive_creation::accept_structured_archive_creation;
        use crate::infrastructure::db::{open_in_memory, run_migrations};
        use crate::infrastructure::device::{SystemDeviceScanner, SystemDeviceV3PackWriter};
        use crate::infrastructure::filesystem::resolve_source_archive_path;

        let mount = PathBuf::from(env_or_skip("RUSTORY_TEST_SEND_MOUNT"));
        let zip = PathBuf::from(env_or_skip("RUSTORY_TEST_SEND_ZIP"));
        let expected_uuid = env_or_skip("RUSTORY_TEST_SEND_UUID");
        let content_ref = PathBuf::from(env_or_skip("RUSTORY_TEST_SEND_CONTENT_REF"));
        assert!(
            std::env::var(crate::infrastructure::device::EXTRA_MOUNT_ROOTS_ENV).is_ok(),
            "point RUSTORY_DEVICE_MOUNT_ROOTS at the mount"
        );

        // 1. Import the archive → the story is committed AND its source `.zip`
        //    is retained (the rework). A fresh temp app_data_dir + DB.
        let app_data = tempfile::tempdir().expect("app_data");
        let mut db = open_in_memory().expect("open db");
        run_migrations(&mut db).expect("migrate");
        let card = accept_structured_archive_creation(&mut db, app_data.path(), &zip)
            .expect("import the archive");
        assert!(card.sendable, "an imported archive must be sendable");

        // 2. Resolve the retained archive by story id — EXACTLY what the
        //    `send_pack_to_device` command does (no path from the UI).
        let retained = resolve_source_archive_path(app_data.path(), &card.id);
        assert!(retained.is_file(), "the source archive must be retained");

        // 3. Send the RETAINED archive to the real device via the whole service.
        let scanner = SystemDeviceScanner::default();
        let profile = match resolve_connected_lunii(&scanner, Duration::from_secs(10))
            .expect("scan")
            .outcome
        {
            ConnectedLuniiOutcome::Supported(p) => p,
            other => panic!("expected a supported V3, got {other:?}"),
        };
        let out = send_archive_to_device(
            &scanner,
            &SystemDeviceV3PackWriter,
            &SendArchiveRequest {
                device_identifier: profile.device_identifier,
                archive_path: retained,
                story_title: None,
            },
            Duration::from_secs(300),
            &|_| {},
        )
        .expect("send the retained archive");
        assert_eq!(out.pack_uuid, expected_uuid);

        // 4. Byte-compare the written pack against the device-truth capture.
        let written = mount.join(".content").join(&out.short_id);
        let reference = collect_files(&content_ref);
        assert!(!reference.is_empty(), "empty reference capture");
        let produced = collect_files(&written);
        assert_eq!(
            produced.keys().collect::<Vec<_>>(),
            reference.keys().collect::<Vec<_>>(),
            "file sets differ"
        );
        for (rel, ref_bytes) in &reference {
            assert_eq!(
                produced.get(rel).expect("present"),
                ref_bytes,
                "bytes differ for {rel}"
            );
        }

        // 5. The pack is listed exactly once in `.pi` (repairs the orphan).
        let pi = std::fs::read(mount.join(".pi")).expect("read .pi");
        let uuid_bytes =
            crate::domain::transfer::pack_uuid_bytes(&out.pack_uuid).expect("uuid bytes");
        let listed = pi
            .chunks_exact(16)
            .filter(|c| *c == uuid_bytes.as_slice())
            .count();
        assert_eq!(listed, 1, "the pack must be listed exactly once in .pi");
    }

    // ===== Synthesized story pack (no archive) =====

    /// A scratch V3 mount: a 256-byte v7 `.md` (version byte 7, a
    /// deterministic key/IV/SNU region) + `.pi` + `.bt`, and a mock scanner
    /// report pointing at it — enough for the whole engine (gate → assemble
    /// with the mount's `.md` → writer) without hardware.
    fn scratch_v3_mount() -> (tempfile::TempDir, MockDeviceScanner, String) {
        let dir = tempfile::tempdir().expect("mount dir");
        let (scanner, identifier) = scratch_mount_at(dir.path(), scratch_v3_md());
        (dir, scanner, identifier)
    }

    /// A scratch V1/V2 mount: the 512-byte `.md` of
    /// [`scratch_v1v2_md`] for the given metadata version (3 = V1, 6 = V2),
    /// plus `.pi` + `.bt` and a mock scanner report pointing at it — the
    /// whole engine on a V1/V2 cohort, without hardware.
    fn scratch_v1v2_mount(metadata_version: u8) -> (tempfile::TempDir, MockDeviceScanner, String) {
        let dir = tempfile::tempdir().expect("mount dir");
        let (scanner, identifier) = scratch_mount_at(dir.path(), scratch_v1v2_md(metadata_version));
        (dir, scanner, identifier)
    }

    /// Seed (or re-seed the markers of) a V3 scratch mount at `root` and a
    /// mock scanner report pointing at it.
    fn scratch_v3_mount_at(root: &Path) -> (MockDeviceScanner, String) {
        scratch_mount_at(root, scratch_v3_md())
    }

    /// A deterministic 256-byte v7 `.md`: version byte 7, the SNU hex at
    /// 0x1A, the key/IV region at 0x40.
    fn scratch_v3_md() -> Vec<u8> {
        let mut md = vec![0u8; 256];
        md[0] = V3_METADATA_VERSION;
        for (i, b) in md.iter_mut().enumerate().skip(0x1A).take(14) {
            *b = b"0123456789abcd"[i - 0x1A];
        }
        for (i, b) in md.iter_mut().enumerate().skip(0x40).take(32) {
            *b = i as u8;
        }
        md
    }

    /// The 16-byte device key the scratch V1/V2 `.md`s carry.
    const SCRATCH_V1V2_DEVICE_KEY: [u8; 16] = [
        0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF,
        0x0F,
    ];

    /// A deterministic 512-byte V1/V2 `.md` for the given metadata version:
    /// the version byte + the 256-byte block at 0x100 carrying
    /// [`SCRATCH_V1V2_DEVICE_KEY`] the way the devices carry it (the two
    /// 8-byte halves swapped, ciphered under the key every V1 and V2
    /// shares).
    fn scratch_v1v2_md(metadata_version: u8) -> Vec<u8> {
        let mut block = [0u8; 256];
        block[0..8].copy_from_slice(&SCRATCH_V1V2_DEVICE_KEY[8..16]);
        block[8..16].copy_from_slice(&SCRATCH_V1V2_DEVICE_KEY[0..8]);
        for (i, byte) in block[16..].iter_mut().enumerate() {
            *byte = (i as u8).wrapping_mul(7).wrapping_add(1);
        }
        v1_v2_cipher_in_place(&mut block, &LUNII_V1_V2_GENERIC_KEY);
        let mut md = vec![0u8; 512];
        md[0] = metadata_version;
        md[0x100..0x200].copy_from_slice(&block);
        md
    }

    /// Seed (or re-seed the markers of) a scratch mount at `root` with the
    /// given `.md` bytes + `.pi` + `.bt`, and a mock scanner report pointing
    /// at it. The mock identity is derived from the report's `.pi` bytes +
    /// serial, like the production scanner's.
    fn scratch_mount_at(root: &Path, md: Vec<u8>) -> (MockDeviceScanner, String) {
        use crate::domain::device::{LUNII_BINARY_TOKEN_MARKER, LUNII_DEVICE_ID_MARKER};
        use crate::infrastructure::device::{CandidateFacts, DeviceCandidate, DeviceScanReport};

        std::fs::write(root.join(LUNII_PRIMARY_MARKER), &md).expect(".md");
        // An EMPTY `.pi` on first seeding (a whole number of 16-byte entries —
        // the real writer refuses a fragment); the scanner report carries the
        // identity bytes. A re-seed keeps the `.pi` the writer appended to.
        if !root.join(LUNII_DEVICE_ID_MARKER).exists() {
            std::fs::write(root.join(LUNII_DEVICE_ID_MARKER), b"").expect(".pi");
        }
        std::fs::write(root.join(LUNII_BINARY_TOKEN_MARKER), b"bt").expect(".bt");
        let scanner = MockDeviceScanner::new();
        scanner.enqueue(Ok(DeviceScanReport {
            candidates: vec![DeviceCandidate {
                mount_path: root.to_path_buf(),
                volume_serial: Some("MOCK_SERIAL".into()),
                facts: CandidateFacts::Lunii {
                    metadata_payload: md,
                    pi_payload: b"MOCK_PI".to_vec(),
                    has_bt: true,
                },
            }],
            elapsed: Duration::from_millis(2),
            truncated_due_to_timeout: false,
        }));
        (scanner, mock_identifier())
    }

    /// A media store with one 48 kHz stereo WAV (needs transcoding) and one
    /// PNG, named the way the store names them (`<hash>.<ext>`).
    fn scratch_media_store() -> (tempfile::TempDir, String, String) {
        use crate::infrastructure::device::audio_transcode::test_support::wav_sine;
        let dir = tempfile::tempdir().expect("media dir");
        let wav = wav_sine(48_000, 2, 440.0, 1.0, 0.5);
        let audio_name = format!("{}.wav", "a".repeat(56) + "1234abcd");
        std::fs::write(dir.path().join(&audio_name), wav).expect("wav");
        let img = image::RgbaImage::from_fn(64, 48, |x, _| image::Rgba([x as u8 * 4, 0, 0, 255]));
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut png, image::ImageFormat::Png)
            .expect("png");
        let image_name = format!("{}.png", "b".repeat(56) + "5678ef01");
        std::fs::write(dir.path().join(&image_name), png.into_inner()).expect("png");
        (dir, audio_name, image_name)
    }

    const STORY_ID: &str = "01a06ed9-2040-77c1-9e03-b8f429f4e954";

    #[test]
    fn sends_a_synthesized_story_pack_transcoding_its_audio_and_reporting_progress() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};

        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let (media, audio_name, image_name) = scratch_media_store();
        let pack = synthesize_sequential_pack(
            STORY_ID,
            &[
                EpisodeAssets {
                    audio_ref: audio_name.clone(),
                    image_ref: Some(image_name.clone()),
                },
                EpisodeAssets {
                    audio_ref: audio_name.clone(),
                    image_ref: None,
                },
            ],
        );
        let writer = RecordingWriter::default();
        let progress = std::sync::Mutex::new(Vec::<u8>::new());
        let out = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|tick| progress.lock().unwrap().push(tick.percent),
        )
        .expect("send the story pack");

        // The pack is the story: its uuid, short id, deduplicated assets.
        assert_eq!(out.pack_uuid, STORY_ID);
        assert_eq!(out.short_id, "29F4E954");
        assert_eq!((out.image_count, out.audio_count), (1, 1));
        // One write of the full file set: ni + bt + li/ri/si + 1 image + 1 audio.
        let calls = writer.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0], (STORY_ID.to_string(), 7));
        // Progress is monotonic, never claims 100 %, and reaches the write.
        let progress = progress.lock().unwrap();
        assert!(!progress.is_empty());
        assert!(progress.windows(2).all(|w| w[0] <= w[1]), "{progress:?}");
        assert!(progress.iter().all(|p| *p <= 99));
        assert_eq!(
            *progress.last().unwrap(),
            99,
            "the recorded write completes"
        );
    }

    #[test]
    fn sends_a_story_pack_to_a_v1_cohort_under_the_v1v2_regime() {
        // V1's matrix line OPENS `send_archive`: the whole engine (gate →
        // V1/V2 assembly → writer) runs on a mock V1 mount, and the written
        // files follow the V1/V2 regime — the shared XXTEA key on every
        // content head, NO padding (a file's length never changes), the
        // per-device key from the `.md` on the forged `bt`.
        let (_mount, scanner, device_identifier) = scratch_v1v2_mount(V1_METADATA_VERSION);
        let (media, audio_name, image_name) = scratch_media_store();
        let pack = scratch_story_pack(&audio_name, &image_name);
        let writer = RecordingWriter::default();
        let out = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the V1 gate opens and the send completes");
        assert_eq!(out.pack_uuid, STORY_ID);
        assert_eq!((out.image_count, out.audio_count), (1, 1));

        let files = writer.last_files.lock().unwrap().clone();
        let file = |path: &str| files.iter().find(|f| f.rel_path == path).expect(path);

        // No padding at all: the ri of one image stays 12 bytes (the V3
        // regime would have zero-padded it to 16), and deciphered under the
        // shared key it names the image, entry for entry.
        assert_eq!(file("ri").bytes.len(), 12, "V1/V2 does not pad the ri");
        let mut ri = file("ri").bytes.clone();
        v1_v2_decipher_in_place(&mut ri, &LUNII_V1_V2_GENERIC_KEY);
        assert_eq!(ri, b"000\\5678EF01");

        // The forged bt: the WHOLE (ciphered) ri re-ciphered under the
        // per-device key — the device's own invariant (decipher(bt,
        // device_key) == ri[0..64], the whole ri when it is under 64).
        assert_eq!(
            file("bt").bytes.len(),
            12,
            "a 12-byte ri carries a 12-byte bt"
        );
        let mut bt = file("bt").bytes.clone();
        v1_v2_decipher_in_place(&mut bt, &SCRATCH_V1V2_DEVICE_KEY);
        assert_eq!(bt, file("ri").bytes, "decipher(bt, device_key) == ri");

        // The media: the device-format conversion ran (a BMP, a bare MP3),
        // then the V1/V2 head region ciphered under the shared key. Recompute
        // each expected file and compare byte-for-byte — the length is the
        // encoder's length, nothing padded.
        let png = std::fs::read(media.path().join(&image_name)).expect("png");
        let mut expected_bmp = to_device_image(&png).expect("device image");
        v1_v2_cipher_in_place(&mut expected_bmp, &LUNII_V1_V2_GENERIC_KEY);
        assert_eq!(
            file("rf/000/5678EF01").bytes.as_slice(),
            expected_bmp.as_slice(),
            "the image is device-format, head ciphered, length unchanged"
        );
        let wav = std::fs::read(media.path().join(&audio_name)).expect("wav");
        let mut expected_mp3 = to_device_audio(&wav).expect("device audio");
        v1_v2_cipher_in_place(&mut expected_mp3, &LUNII_V1_V2_GENERIC_KEY);
        assert_eq!(
            file("sf/000/1234ABCD").bytes.as_slice(),
            expected_mp3.as_slice(),
            "the audio is device-format, head ciphered, length unchanged"
        );
    }

    // ===== FLAM: the `info` title + the `img/thumbnail.lif` cover =====

    /// A parseable fw2 FLAM `.mdf` (the layout the parser reads: firmware
    /// block, 7-byte SNU hex, VID/PID, story key/IV).
    fn scratch_flam_mdf() -> Vec<u8> {
        let mut mdf = vec![0u8; 126];
        mdf[0..2].copy_from_slice(&[1, 0]);
        mdf[2..16].copy_from_slice(b"2.4.2-bc9881da");
        mdf[0x32..0x40].copy_from_slice(b"30526040005530");
        mdf[0x4A..0x4C].copy_from_slice(&[0x3a, 0x30]);
        mdf[0x4C..0x4E].copy_from_slice(&[0x9e, 0x81]);
        mdf[0x4E..0x5E].copy_from_slice((0..16u8).collect::<Vec<u8>>().as_slice());
        mdf[0x5E..0x6E].copy_from_slice((16..32u8).collect::<Vec<u8>>().as_slice());
        mdf
    }

    /// A scratch FLAM mount: the `.mdf` + `str/` + `etc/` on a temp dir and
    /// a mock scanner report pointing at it — the whole send engine (gate →
    /// FLAM assembly → writer) without hardware.
    fn scratch_flam_mount() -> (tempfile::TempDir, MockDeviceScanner, String) {
        use crate::infrastructure::device::{CandidateFacts, DeviceCandidate, DeviceScanReport};

        let dir = tempfile::tempdir().expect("mount dir");
        let mdf = scratch_flam_mdf();
        std::fs::write(dir.path().join(FLAM_PRIMARY_MARKER), &mdf).expect(".mdf");
        std::fs::create_dir(dir.path().join("str")).expect("mkdir str");
        std::fs::create_dir(dir.path().join("etc")).expect("mkdir etc");
        let scanner = MockDeviceScanner::new();
        scanner.enqueue(Ok(DeviceScanReport {
            candidates: vec![DeviceCandidate {
                mount_path: dir.path().to_path_buf(),
                volume_serial: Some("FLAM_SERIAL".into()),
                facts: CandidateFacts::Flam {
                    mdf_payload: mdf.clone(),
                    has_str_dir: true,
                    has_etc_dir: true,
                },
            }],
            elapsed: Duration::from_millis(2),
            truncated_due_to_timeout: false,
        }));
        (
            dir,
            scanner,
            compute_device_identifier(&mdf, Some("FLAM_SERIAL")),
        )
    }

    /// One stage, one picture, one sound — no `title` in the descriptor and
    /// no `thumbnail.png` entry: the shape of an import that shipped neither
    /// (the Brigade case).
    fn coverless_descriptor(image: &str, audio: &str) -> String {
        format!(
            r#"{{"version":1,"nightModeAvailable":false,"actionNodes":[],"stageNodes":[
              {{"uuid":"{STORY_ID}","squareOne":true,"image":"{image}","audio":"{audio}",
                "okTransition":null,"homeTransition":null,
                "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}]}}"#
        )
    }

    #[test]
    fn flam_archive_send_rides_the_library_title_and_the_entry_image_cover() {
        use crate::infrastructure::device::lif::decode_flam_thumbnail_lif;
        use crate::infrastructure::device::pack_assembly::FLAM_INFO_NO_AUTHOR;

        let (_mount, scanner, device_identifier) = scratch_flam_mount();
        let (media, audio_name, image_name) = scratch_media_store();
        let png = std::fs::read(media.path().join(&image_name)).expect("png");
        let wav = std::fs::read(media.path().join(&audio_name)).expect("wav");
        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("coverless.zip");
        write_zip(
            &zip,
            &[
                (
                    "story.json",
                    coverless_descriptor(&image_name, &audio_name).as_bytes(),
                ),
                (&format!("assets/{image_name}"), png.as_slice()),
                (&format!("assets/{audio_name}"), wav.as_slice()),
            ],
        );

        // No `title` in the archive, no `thumbnail.png`: the library's name
        // rides the `info` file, and the entry stage's picture becomes the
        // cover.
        let writer = RecordingWriter::default();
        let out = send_archive_unless_held(
            &scanner,
            &writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: zip,
                story_title: Some("7+ Brigade Anti-Monstres".into()),
            },
            &[],
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the FLAM send completes");
        assert_eq!(out.pack_uuid, STORY_ID);

        let files = writer.last_files.lock().unwrap().clone();
        let file = |path: &str| files.iter().find(|f| f.rel_path == path).expect(path);

        // The `info` line: the library title, unidecoded, Lunii.QT's layout.
        let title = "7+ Brigade Anti-Monstres";
        assert_eq!(
            file("info").bytes,
            format!("{title}\n{title}\n0\n{title}\n{FLAM_INFO_NO_AUTHOR}").into_bytes()
        );

        // The cover: the entry picture, LIF-encoded, RAW on the device.
        let lif = file("img/thumbnail.lif").bytes.clone();
        let cover =
            image::load_from_memory(&decode_flam_thumbnail_lif(&lif).expect("the cover decodes"))
                .expect("png");
        assert_eq!(
            (cover.width(), cover.height()),
            (64, 48),
            "the entry picture, unresized"
        );
    }

    #[test]
    fn flam_archive_send_without_a_library_title_keeps_the_unknown_story_line() {
        use crate::infrastructure::device::pack_assembly::{
            FLAM_INFO_NO_AUTHOR, FLAM_INFO_UNKNOWN_TITLE,
        };

        let (_mount, scanner, device_identifier) = scratch_flam_mount();
        let (media, audio_name, image_name) = scratch_media_store();
        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("coverless.zip");
        write_zip(
            &zip,
            &[
                (
                    "story.json",
                    coverless_descriptor(&image_name, &audio_name).as_bytes(),
                ),
                (
                    &format!("assets/{image_name}"),
                    std::fs::read(media.path().join(&image_name))
                        .expect("png")
                        .as_slice(),
                ),
                (
                    &format!("assets/{audio_name}"),
                    std::fs::read(media.path().join(&audio_name))
                        .expect("wav")
                        .as_slice(),
                ),
            ],
        );

        let writer = RecordingWriter::default();
        let out = send_archive_unless_held(
            &scanner,
            &writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: zip,
                story_title: None,
            },
            &[],
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the FLAM send completes");
        assert_eq!(out.pack_uuid, STORY_ID);

        let files = writer.last_files.lock().unwrap().clone();
        let file = |path: &str| files.iter().find(|f| f.rel_path == path).expect(path);
        // The archive declares no title and the library gives none: the
        // exact Lunii.QT unknown-story text, and the cover still rides the
        // entry picture.
        assert_eq!(
            file("info").bytes,
            format!(
                "{FLAM_INFO_UNKNOWN_TITLE}\n{FLAM_INFO_UNKNOWN_TITLE}\n0\n{FLAM_INFO_UNKNOWN_TITLE}\n{FLAM_INFO_NO_AUTHOR}"
            )
            .into_bytes()
        );
        assert!(file("img/thumbnail.lif").bytes.len() > 13);
    }

    #[test]
    fn flam_archive_send_prefers_the_declared_thumbnail_over_the_entry_image() {
        use crate::infrastructure::device::lif::decode_flam_thumbnail_lif;

        let (_mount, scanner, device_identifier) = scratch_flam_mount();
        let (media, audio_name, image_name) = scratch_media_store();
        // A 2×1 red thumbnail: unmistakably not the 64×48 entry picture.
        let mut thumb = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(2, 1, image::Rgb([255, 0, 0]))
            .write_to(&mut thumb, image::ImageFormat::Png)
            .expect("png");
        let thumb = thumb.into_inner();

        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("thumbed.zip");
        write_zip(
            &zip,
            &[
                (
                    "story.json",
                    coverless_descriptor(&image_name, &audio_name).as_bytes(),
                ),
                ("thumbnail.png", thumb.as_slice()),
                (
                    &format!("assets/{image_name}"),
                    std::fs::read(media.path().join(&image_name))
                        .expect("png")
                        .as_slice(),
                ),
                (
                    &format!("assets/{audio_name}"),
                    std::fs::read(media.path().join(&audio_name))
                        .expect("wav")
                        .as_slice(),
                ),
            ],
        );

        let writer = RecordingWriter::default();
        let out = send_archive_unless_held(
            &scanner,
            &writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: zip,
                story_title: Some("un titre".into()),
            },
            &[],
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the FLAM send completes");
        assert_eq!(out.pack_uuid, STORY_ID);

        let files = writer.last_files.lock().unwrap().clone();
        let file = |path: &str| files.iter().find(|f| f.rel_path == path).expect(path);
        let cover = image::load_from_memory(
            &decode_flam_thumbnail_lif(&file("img/thumbnail.lif").bytes).expect("decodes"),
        )
        .expect("png");
        assert_eq!(
            (cover.width(), cover.height()),
            (2, 1),
            "the declared thumbnail wins, unresized"
        );
    }

    /// The two-episode synthesized pack the room-check tests send.
    fn scratch_story_pack(
        audio_name: &str,
        image_name: &str,
    ) -> crate::domain::device::StudioStoryPack {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};
        synthesize_sequential_pack(
            STORY_ID,
            &[
                EpisodeAssets {
                    audio_ref: audio_name.to_string(),
                    image_ref: Some(image_name.to_string()),
                },
                EpisodeAssets {
                    audio_ref: audio_name.to_string(),
                    image_ref: None,
                },
            ],
        )
    }

    #[test]
    fn a_device_one_byte_short_refuses_the_send_before_any_device_byte() {
        let (media, audio_name, image_name) = scratch_media_store();

        // A first send with an UNKNOWN free space: no room check runs (the
        // send succeeds exactly as before), and the writer tells us what the
        // assembled pack weighs on the volume. Each send gets its own mock
        // scan (the scanner answers one re-scan per send).
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let writer = RecordingWriter::default();
        send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("an unknown free space never refuses");
        let needed = *writer.written_bytes.lock().unwrap();
        assert!(needed > 0, "the pack weighs something");

        // The SAME send onto a device one byte short: refused, with the exact
        // figures, and not a single byte written.
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let writer = RecordingWriter::with_free_space(needed - 1);
        let err = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("a device without room refuses");
        let v = serde_json::to_value(&err).expect("ser");
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(
            v["message"],
            "Envoi impossible: il manque moins de 1 Mo d'espace libre sur l'appareil."
        );
        assert_eq!(
            v["userAction"],
            "Supprime une histoire de l'appareil puis relance l'envoi."
        );
        assert_eq!(v["details"]["source"], "device_space");
        assert_eq!(v["details"]["cause"], "not_enough_space");
        assert_eq!(v["details"]["exact"], true);
        assert_eq!(v["details"]["required_bytes"], needed);
        assert_eq!(v["details"]["available_bytes"], needed - 1);
        assert_eq!(v["details"]["missing_bytes"], 1);
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "zero device write on a refusal"
        );
    }

    #[test]
    fn a_device_far_too_small_stops_during_the_asset_work_instead_of_transcoding_to_the_end() {
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let (media, audio_name, image_name) = scratch_media_store();

        // 32 free bytes: the FIRST normalized asset alone already exceeds
        // them. The lower-bound check fires inside the asset loop, so the
        // remaining assets are never read nor transcoded, and the pack is
        // never assembled — `exact: false` is that proof.
        let writer = RecordingWriter::with_free_space(32);
        let err = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("a device far too small refuses");
        let v = serde_json::to_value(&err).expect("ser");
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "device_space");
        assert_eq!(v["details"]["exact"], false);
        assert_eq!(v["details"]["available_bytes"], 32);
        let message = v["message"].as_str().expect("message");
        assert!(
            message.starts_with("Envoi impossible: il manque au moins "),
            "the early refusal never overstates what it knows: {message}"
        );
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "zero device write on a refusal"
        );
    }

    #[test]
    fn a_device_with_room_to_spare_sends_normally() {
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = RecordingWriter::with_free_space(8_000_000_000);
        send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("a device with room sends");
        assert_eq!(writer.calls.lock().unwrap().len(), 1);
    }

    /// One more mock scan of the V3 scratch mount at `root`, as the device
    /// reads once its pack index is `pi_payload`.
    fn enqueue_v3_scan(scanner: &MockDeviceScanner, root: &Path, pi_payload: &[u8]) {
        use crate::infrastructure::device::{CandidateFacts, DeviceCandidate, DeviceScanReport};
        scanner.enqueue(Ok(DeviceScanReport {
            candidates: vec![DeviceCandidate {
                mount_path: root.to_path_buf(),
                volume_serial: Some("MOCK_SERIAL".into()),
                facts: CandidateFacts::Lunii {
                    metadata_payload: std::fs::read(root.join(LUNII_PRIMARY_MARKER)).expect(".md"),
                    pi_payload: pi_payload.to_vec(),
                    has_bt: true,
                },
            }],
            elapsed: Duration::from_millis(2),
            truncated_due_to_timeout: false,
        }));
    }

    /// Send the scratch story pack to `scanner`'s device.
    fn send_scratch_pack(
        scanner: &MockDeviceScanner,
        device_identifier: String,
    ) -> Result<SentToDevice, AppError> {
        let (media, audio_name, image_name) = scratch_media_store();
        send_story_pack_to_device(
            scanner,
            &RecordingWriter::default(),
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
    }

    #[test]
    fn a_send_returns_the_identifier_the_device_answers_to_once_written() {
        let (mount, scanner, device_identifier) = scratch_v3_mount();
        // The device re-read after the write: its pack index gained the pack,
        // so its identifier is no longer the one the send was given.
        enqueue_v3_scan(&scanner, mount.path(), b"MOCK_PI_WITH_ONE_MORE_PACK");
        let sent = send_scratch_pack(&scanner, device_identifier.clone()).expect("send");
        let after = sent.device_identifier_after.expect("read back");
        assert_eq!(
            after,
            compute_device_identifier(b"MOCK_PI_WITH_ONE_MORE_PACK", Some("MOCK_SERIAL"))
        );
        assert_ne!(after, device_identifier);
    }

    #[test]
    fn a_device_that_cannot_be_read_back_leaves_the_send_a_success_without_an_identifier() {
        // Unplugged right after the write: the re-scan finds nothing.
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        scanner.enqueue_no_device();
        let sent = send_scratch_pack(&scanner, device_identifier).expect("the send succeeded");
        assert_eq!(sent.device_identifier_after, None);

        // Another device found in its place, at another mount: not the
        // volume that was written to — no identifier is vouched for.
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let elsewhere = tempfile::tempdir().expect("another mount");
        scratch_v3_mount_at(elsewhere.path());
        enqueue_v3_scan(&scanner, elsewhere.path(), b"MOCK_PI");
        let sent = send_scratch_pack(&scanner, device_identifier).expect("the send succeeded");
        assert_eq!(sent.device_identifier_after, None);
    }

    // ===== A story the device already holds is not sent again =====

    /// The real writer, counting the packs it was asked to write, on a
    /// volume whose free space is unknown unless told (`None` — the room
    /// checks then stand down).
    #[derive(Default)]
    struct CountingWriter {
        writes: std::sync::Mutex<u32>,
        /// The files of the device it was asked to read back and compare.
        files_read_back: std::sync::Mutex<u32>,
        /// The files of the last pack it was asked to write.
        last_written: std::sync::Mutex<Vec<crate::infrastructure::device::AssembledFile>>,
        free_space: Option<u64>,
    }
    impl CountingWriter {
        fn writes(&self) -> u32 {
            *self.writes.lock().unwrap()
        }
        fn files_read_back(&self) -> u32 {
            *self.files_read_back.lock().unwrap()
        }
    }
    impl DeviceV3PackWriter for CountingWriter {
        fn free_space(&self, _mount: &Path) -> Option<u64> {
            self.free_space
        }

        fn write_pack(
            &self,
            mount: &Path,
            pack_uuid: &str,
            files: &[crate::infrastructure::device::AssembledFile],
            progress: &dyn Fn(WriteProgress),
        ) -> Result<(), crate::domain::transfer::TransferFailureCause> {
            *self.writes.lock().unwrap() += 1;
            *self.last_written.lock().unwrap() = files.to_vec();
            crate::infrastructure::device::SystemDeviceV3PackWriter
                .write_pack(mount, pack_uuid, files, progress)
        }

        fn holds_pack(&self, mount: &Path, pack_uuid: &str, manifest: &str) -> bool {
            crate::infrastructure::device::SystemDeviceV3PackWriter
                .holds_pack(mount, pack_uuid, manifest)
        }

        fn pack_files(&self, mount: &Path, pack_uuid: &str) -> Option<Vec<(String, u64)>> {
            crate::infrastructure::device::SystemDeviceV3PackWriter.pack_files(mount, pack_uuid)
        }

        fn pack_file_holds(
            &self,
            mount: &Path,
            pack_uuid: &str,
            rel_path: &str,
            expected: &[u8],
        ) -> bool {
            *self.files_read_back.lock().unwrap() += 1;
            crate::infrastructure::device::SystemDeviceV3PackWriter
                .pack_file_holds(mount, pack_uuid, rel_path, expected)
        }
    }

    /// What the library would remember of `sent`, a send that wrote a pack
    /// or found it on the device.
    fn remembered(sent: &SentToDevice) -> KnownSend {
        let record = sent
            .record
            .clone()
            .expect("a send that wrote or found the pack leaves a record");
        KnownSend {
            device_key: record.device_key,
            pack_uuid: sent.pack_uuid.clone(),
            source_fingerprint: record.source_fingerprint,
            content_manifest: record.content_manifest,
        }
    }

    /// Send the scratch story pack to the V3 scratch mount at `root`, with
    /// the sends the library remembers for it.
    fn send_scratch_pack_unless_held(
        root: &Path,
        writer: &CountingWriter,
        media: &Path,
        pack: crate::domain::device::StudioStoryPack,
        known: &[KnownSend],
        progress: &std::sync::Mutex<Vec<u8>>,
    ) -> SentToDevice {
        let (scanner, device_identifier) = scratch_v3_mount_at(root);
        send_story_pack_unless_held(
            &scanner,
            writer,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.to_path_buf(),
            },
            known,
            Duration::from_millis(500),
            &|tick| progress.lock().unwrap().push(tick.percent),
        )
        .expect("the send settles")
    }

    #[test]
    fn a_story_the_device_already_holds_is_not_written_again() {
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let progress = std::sync::Mutex::new(Vec::new());

        // A first send writes the pack and says what to remember of it.
        let first = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        assert_eq!(
            first.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Absent
            }
        );
        assert!(!first.already_up_to_date());
        assert_eq!(writer.writes(), 1);
        let known = remembered(&first);
        assert_eq!(known.device_key.len(), 64);
        assert_eq!(known.source_fingerprint.len(), 64);
        assert_eq!(known.content_manifest.len(), 64);

        // The same story, to the same device: nothing is read, converted
        // or written — the send settles at once and says so.
        progress.lock().unwrap().clear();
        let second = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            std::slice::from_ref(&known),
            &progress,
        );
        assert_eq!(
            second.effect,
            SendEffect::AlreadyThere(HeldProof::RememberedSend)
        );
        assert!(second.already_up_to_date());
        assert_eq!(writer.writes(), 1, "no second write");
        assert!(second.record.is_none(), "nothing new to remember");
        assert_eq!(second.pack_uuid, first.pack_uuid);
        assert_eq!(
            (second.image_count, second.audio_count),
            (first.image_count, first.audio_count)
        );
        assert!(progress.lock().unwrap().is_empty(), "no work, no progress");
        // The pack index did not move: the device still answers to the
        // identifier the send was engaged with, without a second scan.
        assert_eq!(second.device_identifier_after, Some(mock_identifier()));
    }

    #[test]
    fn a_story_that_changed_since_its_send_is_written_again() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};

        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        let known = remembered(&first);

        // The story lost its second episode: same pack, another graph.
        let shorter = synthesize_sequential_pack(
            STORY_ID,
            &[EpisodeAssets {
                audio_ref: audio_name.clone(),
                image_ref: Some(image_name.clone()),
            }],
        );
        let second = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            shorter,
            std::slice::from_ref(&known),
            &progress,
        );
        // The device held the story as it was: another graph under the
        // same identifier, seen before any media was read.
        assert_eq!(
            second.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Index
            }
        );
        assert_eq!(writer.writes(), 2);
        let again = remembered(&second);
        assert_ne!(again.source_fingerprint, known.source_fingerprint);
        // Same device: the same key, whatever its pack index became.
        assert_eq!(again.device_key, known.device_key);
    }

    #[test]
    fn a_story_is_written_again_when_the_device_no_longer_holds_what_was_sent() {
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        let known = remembered(&first);

        // A sound of the pack was removed from the device behind our back.
        let content = mount.path().join(".content").join(&first.short_id);
        std::fs::remove_file(content.join("sf/000/1234ABCD")).expect("remove a sound");
        let second = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            std::slice::from_ref(&known),
            &progress,
        );
        assert_eq!(
            second.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Media
            }
        );
        assert_eq!(writer.writes(), 2);
        assert!(
            content.join("sf/000/1234ABCD").is_file(),
            "the pack is whole again"
        );
    }

    #[test]
    fn a_story_sent_to_one_device_is_still_written_to_another() {
        let first_device = tempfile::tempdir().expect("first device");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            first_device.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        let known = remembered(&first);

        // Another Lunii: its own metadata marker, hence its own key. It
        // even holds the very same files — copied from the first — and is
        // written all the same: what the library remembers is a send to
        // the FIRST device, and a pack is ciphered for the device it plays
        // on.
        let second_device = tempfile::tempdir().expect("second device");
        scratch_v3_mount_at(second_device.path());
        let mut md = std::fs::read(second_device.path().join(LUNII_PRIMARY_MARKER)).expect(".md");
        md[0x1A] ^= 0xFF;
        let writer_b = CountingWriter::default();
        let (scanner, device_identifier) = {
            use crate::infrastructure::device::{
                CandidateFacts, DeviceCandidate, DeviceScanReport,
            };
            std::fs::write(second_device.path().join(LUNII_PRIMARY_MARKER), &md).expect(".md");
            let scanner = MockDeviceScanner::new();
            scanner.enqueue(Ok(DeviceScanReport {
                candidates: vec![DeviceCandidate {
                    mount_path: second_device.path().to_path_buf(),
                    volume_serial: Some("MOCK_SERIAL".into()),
                    facts: CandidateFacts::Lunii {
                        metadata_payload: md.clone(),
                        pi_payload: b"MOCK_PI".to_vec(),
                        has_bt: true,
                    },
                }],
                elapsed: Duration::from_millis(2),
                truncated_due_to_timeout: false,
            }));
            (scanner, mock_identifier())
        };
        let second = send_story_pack_unless_held(
            &scanner,
            &writer_b,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            std::slice::from_ref(&known),
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the send settles");
        assert!(!second.already_up_to_date());
        assert_eq!(writer_b.writes(), 1);
        let on_second = remembered(&second);
        assert_ne!(on_second.device_key, known.device_key);
        // Built from the same source: the same fingerprint, on two devices.
        assert_eq!(on_second.source_fingerprint, known.source_fingerprint);
    }

    #[test]
    fn a_story_the_device_holds_is_not_written_again_although_nothing_remembers_its_send() {
        // The story went to the device before sends were remembered, or
        // from another computer: the library has no record of it.
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        assert_eq!(writer.writes(), 1);
        assert_eq!(
            writer.files_read_back(),
            0,
            "the device held nothing of the pack: nothing to read back"
        );
        let on_device = collect_files(mount.path());

        // The same story, with NOTHING remembered: the pack is prepared —
        // its sound is transcoded again — and every file is read back from
        // the device and found to be the one about to be written. Not a
        // byte of it moves.
        progress.lock().unwrap().clear();
        let second = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        assert_eq!(
            second.effect,
            SendEffect::AlreadyThere(HeldProof::DeviceFiles)
        );
        assert!(second.already_up_to_date());
        assert_eq!(writer.writes(), 1, "no second write");
        assert_eq!(
            writer.files_read_back(),
            7,
            "the five index files, the picture and the sound"
        );
        assert_eq!(collect_files(mount.path()), on_device);
        assert_eq!(second.pack_uuid, first.pack_uuid);
        // The preparation shows on the bar; the write share never does.
        let reported = progress.lock().unwrap().clone();
        assert!(!reported.is_empty(), "the preparation is reported");
        assert!(
            reported.iter().all(|pct| *pct < PROGRESS_END),
            "{reported:?}"
        );
        // The pack index did not move.
        assert_eq!(second.device_identifier_after, Some(mock_identifier()));

        // The send is remembered from then on, exactly as the one that
        // wrote the pack would have been…
        let known = remembered(&second);
        assert_eq!(known, remembered(&first));
        // …so the next one settles at once, without preparing anything.
        progress.lock().unwrap().clear();
        let third = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            std::slice::from_ref(&known),
            &progress,
        );
        assert_eq!(
            third.effect,
            SendEffect::AlreadyThere(HeldProof::RememberedSend)
        );
        assert!(progress.lock().unwrap().is_empty(), "no work, no progress");
        assert_eq!(writer.writes(), 1);
        assert_eq!(writer.files_read_back(), 7, "nothing read back either");
    }

    /// The phases a send went through, in order, each once.
    fn phases(ticks: &[SendProgress]) -> Vec<SendPhase> {
        let mut seen: Vec<SendPhase> = Vec::new();
        for tick in ticks {
            if seen.last() != Some(&tick.phase) {
                seen.push(tick.phase);
            }
        }
        seen
    }

    #[test]
    fn a_send_tells_what_it_is_doing_and_never_says_it_writes_before_it_does() {
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let send = || {
            let ticks = std::sync::Mutex::new(Vec::new());
            let (scanner, device_identifier) = scratch_v3_mount_at(mount.path());
            let sent = send_story_pack_to_device(
                &scanner,
                &writer,
                &SendStoryPackRequest {
                    device_identifier,
                    pack: scratch_story_pack(&audio_name, &image_name),
                    media_dir: media.path().to_path_buf(),
                },
                Duration::from_millis(500),
                &|tick| ticks.lock().unwrap().push(tick),
            )
            .expect("send");
            let ticks = ticks.into_inner().unwrap();
            // One scale: the percent never goes back, whatever the phase.
            assert!(
                ticks.windows(2).all(|w| w[0].percent <= w[1].percent),
                "{ticks:?}"
            );
            (sent, ticks)
        };

        // A story the device does not hold: prepared, then written. Nothing
        // is read back, and the write is named BEFORE the first device byte,
        // where the preparation ended.
        let (written, ticks) = send();
        assert!(!written.already_up_to_date());
        assert_eq!(
            phases(&ticks),
            vec![SendPhase::Preparing, SendPhase::Writing]
        );
        let first_write = ticks
            .iter()
            .position(|tick| tick.phase == SendPhase::Writing)
            .expect("the write is reported");
        assert_eq!(ticks[first_write].percent, ticks[first_write - 1].percent);
        assert_eq!(ticks.last().map(|tick| tick.percent), Some(PROGRESS_END));
        assert_eq!(writer.files_read_back(), 0);

        // The same story again, nothing remembered: prepared, compared with
        // the device — and never said to be written.
        let (found, ticks) = send();
        assert!(found.already_up_to_date());
        assert_eq!(
            phases(&ticks),
            vec![SendPhase::Preparing, SendPhase::Comparing]
        );
        assert!(
            ticks.iter().all(|tick| tick.percent < PROGRESS_END),
            "the share of the write is never reached: {ticks:?}"
        );

        // A media of the device differs by its bytes alone: prepared,
        // compared, THEN written — the three phases, on one scale.
        let sound = mount
            .path()
            .join(".content")
            .join(&written.short_id)
            .join("sf/000/1234ABCD");
        let mut bytes = std::fs::read(&sound).expect("read the sound");
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0x01;
        std::fs::write(&sound, bytes).expect("damage the sound");
        let (repaired, ticks) = send();
        assert!(!repaired.already_up_to_date());
        assert_eq!(
            phases(&ticks),
            vec![
                SendPhase::Preparing,
                SendPhase::Comparing,
                SendPhase::Writing
            ]
        );
        assert_eq!(ticks.last().map(|tick| tick.percent), Some(PROGRESS_END));
    }

    #[test]
    fn the_plain_entry_point_looks_at_the_device_too() {
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        for _ in 0..2 {
            let (scanner, device_identifier) = scratch_v3_mount_at(mount.path());
            send_story_pack_to_device(
                &scanner,
                &writer,
                &SendStoryPackRequest {
                    device_identifier,
                    pack: scratch_story_pack(&audio_name, &image_name),
                    media_dir: media.path().to_path_buf(),
                },
                Duration::from_millis(500),
                &|_| {},
            )
            .expect("send");
        }
        assert_eq!(writer.writes(), 1, "the second send found the pack there");
    }

    #[test]
    fn a_media_of_the_device_that_is_not_the_one_about_to_be_written_has_the_pack_written() {
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let writer = CountingWriter::default();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        let on_device = collect_files(mount.path());

        // The sound keeps its name, its size, its first and its last bytes:
        // one byte of its MIDDLE differs. The index files are the pack's,
        // the listing is the pack's — only the bytes of the media tell.
        let sound = mount
            .path()
            .join(".content")
            .join(&first.short_id)
            .join("sf/000/1234ABCD");
        let mut bytes = std::fs::read(&sound).expect("read the sound");
        assert!(bytes.len() > 4096, "a sound with a middle");
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0x01;
        std::fs::write(&sound, bytes).expect("damage the sound");

        let second = send_scratch_pack_unless_held(
            mount.path(),
            &writer,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        assert_eq!(
            second.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Media
            }
        );
        assert_eq!(writer.writes(), 2);
        assert_eq!(
            collect_files(mount.path()),
            on_device,
            "the pack is the story's again"
        );
    }

    #[test]
    fn a_pack_ciphered_for_another_device_is_not_this_devices_pack() {
        // The files of one Lunii copied onto another: same names, same
        // sizes — and a ciphering this device cannot read.
        let first_device = tempfile::tempdir().expect("first device");
        let (media, audio_name, image_name) = scratch_media_store();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            first_device.path(),
            &CountingWriter::default(),
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );

        let second_device = tempfile::tempdir().expect("second device");
        scratch_v3_mount_at(second_device.path());
        let mut md = std::fs::read(second_device.path().join(LUNII_PRIMARY_MARKER)).expect(".md");
        // Another content key.
        md[0x40] ^= 0xFF;
        for (rel, bytes) in collect_files(first_device.path()) {
            if rel == LUNII_PRIMARY_MARKER {
                continue;
            }
            let path = second_device.path().join(&rel);
            std::fs::create_dir_all(path.parent().expect("parent")).expect("folders");
            std::fs::write(path, bytes).expect("copy");
        }
        std::fs::write(second_device.path().join(LUNII_PRIMARY_MARKER), &md).expect(".md");

        let writer = CountingWriter::default();
        let (scanner, device_identifier) = {
            use crate::infrastructure::device::{
                CandidateFacts, DeviceCandidate, DeviceScanReport,
            };
            let scanner = MockDeviceScanner::new();
            scanner.enqueue(Ok(DeviceScanReport {
                candidates: vec![DeviceCandidate {
                    mount_path: second_device.path().to_path_buf(),
                    volume_serial: Some("MOCK_SERIAL".into()),
                    facts: CandidateFacts::Lunii {
                        metadata_payload: md.clone(),
                        pi_payload: b"MOCK_PI".to_vec(),
                        has_bt: true,
                    },
                }],
                elapsed: Duration::from_millis(2),
                truncated_due_to_timeout: false,
            }));
            (scanner, mock_identifier())
        };
        let second = send_story_pack_unless_held(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            &[],
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the send settles");
        // The ciphered index files are not the ones this device would get.
        assert_eq!(
            second.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Index
            }
        );
        assert_eq!(writer.writes(), 1);
        assert_eq!(second.pack_uuid, first.pack_uuid);
    }

    #[test]
    fn a_story_the_device_already_holds_needs_no_room_there() {
        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let progress = std::sync::Mutex::new(Vec::new());
        let first = send_scratch_pack_unless_held(
            mount.path(),
            &CountingWriter::default(),
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );

        // The device is full to the last byte: the story it already holds
        // is found there all the same — nothing has to be written.
        let full = CountingWriter {
            free_space: Some(0),
            ..CountingWriter::default()
        };
        let second = send_scratch_pack_unless_held(
            mount.path(),
            &full,
            media.path(),
            scratch_story_pack(&audio_name, &image_name),
            &[],
            &progress,
        );
        assert_eq!(
            second.effect,
            SendEffect::AlreadyThere(HeldProof::DeviceFiles)
        );
        assert_eq!(full.writes(), 0);

        // A media of the device differs: the pack has to be written, and
        // the room it needs is asked for — refused before any device byte.
        let sound = mount
            .path()
            .join(".content")
            .join(&first.short_id)
            .join("sf/000/1234ABCD");
        let mut bytes = std::fs::read(&sound).expect("read the sound");
        bytes[0] ^= 0x01;
        std::fs::write(&sound, &bytes).expect("damage the sound");
        let (scanner, device_identifier) = scratch_v3_mount_at(mount.path());
        let err = send_story_pack_unless_held(
            &scanner,
            &full,
            &SendStoryPackRequest {
                device_identifier,
                pack: scratch_story_pack(&audio_name, &image_name),
                media_dir: media.path().to_path_buf(),
            },
            &[],
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("a device without room refuses");
        let v = serde_json::to_value(&err).expect("ser");
        assert_eq!(v["details"]["source"], "device_space");
        assert_eq!(v["details"]["cause"], "not_enough_space");
        assert_eq!(full.writes(), 0, "zero device write on a refusal");
        assert_eq!(
            std::fs::read(&sound).expect("read the sound"),
            bytes,
            "the device keeps what it held"
        );
    }

    #[test]
    fn the_fingerprint_of_a_story_pack_is_the_one_its_send_remembers() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};

        let mount = tempfile::tempdir().expect("mount");
        let (media, audio_name, image_name) = scratch_media_store();
        let pack = scratch_story_pack(&audio_name, &image_name);
        // Computed from the pack alone — no media directory, no device.
        let fingerprint = story_pack_send_fingerprint(&pack).expect("a fingerprint");

        let sent = send_scratch_pack_unless_held(
            mount.path(),
            &CountingWriter::default(),
            media.path(),
            pack.clone(),
            &[],
            &std::sync::Mutex::new(Vec::new()),
        );
        assert_eq!(remembered(&sent).source_fingerprint, fingerprint);
        // Stable: the same pack, the same fingerprint.
        assert_eq!(
            story_pack_send_fingerprint(&pack),
            Some(fingerprint.clone())
        );

        // Another sound (the store names a file by its content, so another
        // name IS another content), another graph, another story: each
        // gives another fingerprint.
        let other_sound = format!("{}.wav", "c".repeat(56) + "1234abcd");
        assert_ne!(
            story_pack_send_fingerprint(&scratch_story_pack(&other_sound, &image_name)),
            Some(fingerprint.clone())
        );
        let one_episode = synthesize_sequential_pack(
            STORY_ID,
            &[EpisodeAssets {
                audio_ref: audio_name.clone(),
                image_ref: Some(image_name.clone()),
            }],
        );
        assert_ne!(
            story_pack_send_fingerprint(&one_episode),
            Some(fingerprint.clone())
        );
        let other_story = synthesize_sequential_pack(
            "01a06ed9-2040-77c1-9e03-b8f429f4e955",
            &[
                EpisodeAssets {
                    audio_ref: audio_name.clone(),
                    image_ref: Some(image_name.clone()),
                },
                EpisodeAssets {
                    audio_ref: audio_name,
                    image_ref: None,
                },
            ],
        );
        assert_ne!(story_pack_send_fingerprint(&other_story), Some(fingerprint));
    }

    #[test]
    fn the_fingerprint_follows_the_title_the_author_and_the_cover() {
        // The FLAM writes them on the device (its `info` file, its
        // `img/thumbnail.lif`): a change to any of them is a change to the
        // write, and must not settle as "already there".
        let (_media, audio_name, image_name) = scratch_media_store();
        let pack = scratch_story_pack(&audio_name, &image_name);
        let base = story_pack_send_fingerprint(&pack).expect("a fingerprint");

        let renamed = {
            let mut renamed = pack.clone();
            renamed.title = Some("Une autre histoire".into());
            renamed
        };
        assert_ne!(story_pack_send_fingerprint(&renamed), Some(base.clone()));
        let authored = {
            let mut authored = pack.clone();
            authored.author = Some("Quelqu'un".into());
            authored
        };
        assert_ne!(story_pack_send_fingerprint(&authored), Some(base));

        // Same for the archive, where the title is the story.json's and
        // the cover an entry of the zip.
        let dir = tempfile::tempdir().expect("dir");
        let descriptor = one_sound_descriptor("son.mp3");
        let titled = descriptor.replace("\"version\":1", "\"version\":1,\"title\":\"Alma\"");
        let archive = |name: &str, descriptor: &str, cover: Option<&[u8]>| {
            let path = dir.path().join(name);
            let mut entries = vec![
                ("story.json", descriptor.as_bytes()),
                ("assets/son.mp3", b"un premier son"),
            ];
            if let Some(cover) = cover {
                entries.push(("thumbnail.png", cover));
            }
            write_zip(&path, &entries);
            path
        };
        let original = archive("a.zip", &descriptor, None);
        let fingerprint = archive_send_fingerprint(&original, None).expect("a fingerprint");
        assert_ne!(
            archive_send_fingerprint(&archive("b.zip", &titled, None), None),
            Some(fingerprint.clone())
        );
        assert_ne!(
            archive_send_fingerprint(
                &archive("c.zip", &descriptor, Some(b"une couverture")),
                None
            ),
            Some(fingerprint.clone())
        );
        // A cover of the same name with other bytes: the archive's own
        // checksum of the entry tells them apart.
        assert_ne!(
            archive_send_fingerprint(
                &archive("d.zip", &descriptor, Some(b"une autre couverture")),
                None
            ),
            Some(fingerprint.clone())
        );
        // The library title of the story riding the archive: a different
        // line for the FLAM `info` file, a different fingerprint.
        assert_ne!(
            archive_send_fingerprint(&original, Some("un titre de bibliothèque")),
            Some(fingerprint)
        );
    }

    /// Write a zip holding `entries`, stored as they are.
    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).expect("create the zip"));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in entries {
            zip.start_file(*name, options).expect("start an entry");
            zip.write_all(bytes).expect("write an entry");
        }
        zip.finish().expect("finish the zip");
    }

    #[test]
    fn the_fingerprint_of_a_pack_archive_follows_the_bytes_of_its_media_without_reading_them() {
        let dir = tempfile::tempdir().expect("dir");
        let descriptor = one_sound_descriptor("son.mp3");
        let archive = |name: &str, sound: &[u8], descriptor: &str| {
            let path = dir.path().join(name);
            write_zip(
                &path,
                &[
                    ("story.json", descriptor.as_bytes()),
                    ("assets/son.mp3", sound),
                ],
            );
            path
        };
        let original = archive("a.zip", b"un premier son", &descriptor);
        let fingerprint = archive_send_fingerprint(&original, None).expect("a fingerprint");
        assert_eq!(fingerprint.len(), 64);
        // The same archive written again: the same fingerprint.
        assert_eq!(
            archive_send_fingerprint(&archive("b.zip", b"un premier son", &descriptor), None),
            Some(fingerprint.clone())
        );
        // A sound of the SAME size and name with other bytes: the archive's
        // own checksum of the entry tells them apart.
        assert_ne!(
            archive_send_fingerprint(&archive("c.zip", b"un deuxiEme son", &descriptor), None),
            Some(fingerprint.clone())
        );
        // Another story around the same sound.
        let other_story = descriptor.replace(STORY_ID, "01a06ed9-2040-77c1-9e03-b8f429f4e955");
        assert_ne!(
            archive_send_fingerprint(&archive("d.zip", b"un premier son", &other_story), None),
            Some(fingerprint)
        );

        // A media the descriptor names but the archive lacks: no
        // fingerprint — such a send is refused anyway, never skipped.
        let missing = dir.path().join("e.zip");
        write_zip(&missing, &[("story.json", descriptor.as_bytes())]);
        assert_eq!(archive_send_fingerprint(&missing, None), None);
        // Not an archive at all.
        assert_eq!(
            archive_send_fingerprint(&dir.path().join("absent.zip"), None),
            None
        );
    }

    #[test]
    fn a_source_that_cannot_identify_its_media_is_never_skipped() {
        // The default identity is "none": no fingerprint, hence no record
        // and no skip, whatever the library remembers.
        struct Anonymous(MediaStoreSource);
        impl PackAssetSource for Anonymous {
            fn asset_size(&mut self, name: &str) -> Result<u64, AssetUnavailable> {
                self.0.asset_size(name)
            }
            fn peek_asset(&mut self, name: &str, max_bytes: usize) -> Option<Vec<u8>> {
                self.0.peek_asset(name, max_bytes)
            }
            fn read_asset(&mut self, name: &str) -> Result<Vec<u8>, AssetUnavailable> {
                self.0.read_asset(name)
            }
            fn unavailable_asset_error(&self, name: &str, reason: AssetUnavailable) -> AppError {
                self.0.unavailable_asset_error(name, reason)
            }
        }
        let (media, audio_name, image_name) = scratch_media_store();
        let pack = scratch_story_pack(&audio_name, &image_name);
        let transcoded = transcode_pack(&pack).expect("transcode");
        let mut anonymous = Anonymous(MediaStoreSource::new(media.path().to_path_buf()));
        assert_eq!(source_fingerprint(&pack, &transcoded, &mut anonymous), None);
        // The store itself does identify them.
        assert!(source_fingerprint(
            &pack,
            &transcoded,
            &mut MediaStoreSource::new(media.path().to_path_buf())
        )
        .is_some());
    }

    #[test]
    fn writes_a_synthesized_story_pack_onto_a_scratch_mount_with_the_real_writer() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};
        use crate::infrastructure::device::SystemDeviceV3PackWriter;

        let (mount, scanner, device_identifier) = scratch_v3_mount();
        let (media, audio_name, image_name) = scratch_media_store();
        let pack = synthesize_sequential_pack(
            STORY_ID,
            &[EpisodeAssets {
                audio_ref: audio_name.clone(),
                image_ref: Some(image_name),
            }],
        );
        let out = send_story_pack_to_device(
            &scanner,
            &SystemDeviceV3PackWriter,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("send with the real writer");

        // The device layout: `.content/<SHORTID>/` with the index files, the
        // forged `bt`, and the assets under their 8-hex basenames.
        let content = mount.path().join(".content").join(&out.short_id);
        for rel in [
            "ni",
            "li",
            "ri",
            "si",
            "bt",
            "rf/000/5678EF01",
            "sf/000/1234ABCD",
        ] {
            assert!(content.join(rel).is_file(), "missing {rel}");
        }
        // The written audio is the transcoded device MP3 (1 s at 128 kbps ≈
        // 16 KB), far past the ciphered first 512 bytes.
        let audio = std::fs::read(content.join("sf/000/1234ABCD")).expect("audio");
        assert!(audio.len() > 12_000, "audio len {}", audio.len());
        // The pack is indexed exactly once in `.pi`.
        let pi = std::fs::read(mount.path().join(".pi")).expect(".pi");
        let uuid_bytes = crate::domain::transfer::pack_uuid_bytes(STORY_ID).expect("uuid");
        assert_eq!(pi.chunks_exact(16).filter(|c| *c == uuid_bytes).count(), 1);

        // Re-sending the same story REPLACES its pack (same uuid): still one
        // `.pi` entry, and the previous content (its image) is gone.
        let (scanner2, device_identifier2) = scratch_v3_mount_at(mount.path());
        send_story_pack_to_device(
            &scanner2,
            &SystemDeviceV3PackWriter,
            &SendStoryPackRequest {
                device_identifier: device_identifier2,
                pack: synthesize_sequential_pack(
                    STORY_ID,
                    &[EpisodeAssets {
                        audio_ref: audio_name,
                        image_ref: None,
                    }],
                ),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("re-send");
        let pi = std::fs::read(mount.path().join(".pi")).expect(".pi");
        assert_eq!(pi.chunks_exact(16).filter(|c| *c == uuid_bytes).count(), 1);
        assert!(
            !content.join("rf/000/5678EF01").exists(),
            "the replaced pack's image is gone"
        );
        assert!(content.join("sf/000/1234ABCD").is_file());
    }

    #[test]
    fn a_story_pack_whose_media_is_gone_is_refused_before_the_writer_is_touched() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};

        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let media = tempfile::tempdir().expect("empty store");
        let pack = synthesize_sequential_pack(
            STORY_ID,
            &[EpisodeAssets {
                audio_ref: format!("{}.mp3", "c".repeat(64)),
                image_ref: None,
            }],
        );
        let writer = RecordingWriter::default();
        let err = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("missing media refuses");
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "media_store");
        assert_eq!(v["details"]["cause"], "asset_missing");
        assert_eq!(v["details"]["asset"], "CCCCCCCC", "device basename only");
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "no write attempted"
        );
    }

    #[test]
    fn a_story_pack_asset_reference_can_never_escape_the_media_store() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};

        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let media = tempfile::tempdir().expect("store");
        // A file OUTSIDE the store that a crafted reference would point at.
        let outside = tempfile::tempdir().expect("outside");
        std::fs::write(outside.path().join("secret.mp3"), b"x").expect("outside file");
        let escaped = format!(
            "../{}/secret.mp3",
            outside.path().file_name().unwrap().to_string_lossy()
        );
        let pack = synthesize_sequential_pack(
            STORY_ID,
            &[EpisodeAssets {
                audio_ref: escaped,
                image_ref: None,
            }],
        );
        let writer = RecordingWriter::default();
        let err = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.path().join("node-media"),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("escaping reference refuses");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["details"]["cause"],
            "asset_missing"
        );
        assert!(writer.calls.lock().unwrap().is_empty());
    }

    // ===== Per-media bound: too large is never "missing" =====

    /// A one-stage pack descriptor whose only stage plays `audio`.
    fn one_sound_descriptor(audio: &str) -> String {
        format!(
            r#"{{"format":"v1","version":1,"nightModeAvailable":false,"actionNodes":[],
            "stageNodes":[{{"uuid":"{STORY_ID}","squareOne":true,"image":null,"audio":"{audio}",
              "okTransition":null,"homeTransition":null,
              "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}]}}"#
        )
    }

    #[test]
    fn an_archive_media_is_read_up_to_the_bound_included_and_refused_one_byte_over() {
        use crate::application::import_export::archive_creation::test_support::write_pack_archive;

        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("pack.zip");
        write_pack_archive(
            &zip,
            None,
            &[
                ("limite.mp3", MAX_ARCHIVE_MEDIA_BYTES),
                ("trop.mp3", MAX_ARCHIVE_MEDIA_BYTES + 1),
            ],
        );
        let mut source = ArchiveSource::open(&zip).expect("open the pack");

        // Exactly the bound: sized, then read whole.
        assert_eq!(source.asset_size("limite.mp3"), Ok(MAX_ARCHIVE_MEDIA_BYTES));
        let read = source.read_asset("limite.mp3").expect("read at the bound");
        assert_eq!(read.len() as u64, MAX_ARCHIVE_MEDIA_BYTES);
        drop(read);

        // One byte more: THERE, but too large — known when the asset is
        // sized (before any work), and again when it is read.
        assert_eq!(
            source.asset_size("trop.mp3"),
            Err(AssetUnavailable::Oversize)
        );
        assert_eq!(
            source.read_asset("trop.mp3"),
            Err(AssetUnavailable::Oversize)
        );

        // Not in the archive at all: missing — a different reason.
        assert_eq!(
            source.asset_size("absent.mp3"),
            Err(AssetUnavailable::Missing)
        );
        assert_eq!(
            source.read_asset("absent.mp3"),
            Err(AssetUnavailable::Missing)
        );
    }

    #[test]
    fn a_pack_archive_sound_of_exactly_the_bound_is_sent_whole() {
        use crate::application::import_export::archive_creation::test_support::write_pack_archive;

        // The largest sound the creation admits goes through the WHOLE
        // engine: sized, read, normalized (already a device sound — carried
        // as is), assembled and handed to the writer.
        let audio = format!("{}.mp3", "d".repeat(32) + "0badf00d");
        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("long-son.zip");
        write_pack_archive(
            &zip,
            Some(&one_sound_descriptor(&audio)),
            &[(audio.as_str(), MAX_ARCHIVE_MEDIA_BYTES)],
        );
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let writer = RecordingWriter::default();
        let sent = send_archive_to_device(
            &scanner,
            &writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: zip,
                story_title: None,
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("a sound of exactly the bound is sent");
        assert_eq!(sent.pack_uuid, STORY_ID);
        assert_eq!((sent.image_count, sent.audio_count), (0, 1));
        assert_eq!(writer.calls.lock().unwrap().len(), 1, "one device write");
        assert!(
            *writer.written_bytes.lock().unwrap() >= MAX_ARCHIVE_MEDIA_BYTES,
            "the whole sound reaches the device"
        );
    }

    #[test]
    fn a_pack_archive_the_device_already_holds_is_not_written_again_without_a_record() {
        use crate::application::import_export::archive_creation::test_support::write_pack_archive;

        // An imported pack, sent to the device by a library that remembers
        // nothing of it: an earlier version, or another computer.
        let audio = format!("{}.mp3", "d".repeat(32) + "0badf00d");
        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("histoire.zip");
        write_pack_archive(
            &zip,
            Some(&one_sound_descriptor(&audio)),
            &[(audio.as_str(), 200_000)],
        );
        let mount = tempfile::tempdir().expect("mount");
        let writer = CountingWriter::default();
        let send = |known: &[KnownSend]| {
            let (scanner, device_identifier) = scratch_v3_mount_at(mount.path());
            send_archive_unless_held(
                &scanner,
                &writer,
                &SendArchiveRequest {
                    device_identifier,
                    archive_path: zip.clone(),
                    story_title: None,
                },
                known,
                Duration::from_millis(500),
                &|_| {},
            )
            .expect("the send settles")
        };

        let first = send(&[]);
        assert_eq!(
            first.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Absent
            }
        );
        let on_device = collect_files(mount.path());

        let second = send(&[]);
        assert_eq!(
            second.effect,
            SendEffect::AlreadyThere(HeldProof::DeviceFiles)
        );
        assert_eq!(writer.writes(), 1, "no second write");
        assert_eq!(collect_files(mount.path()), on_device);
        assert_eq!((second.image_count, second.audio_count), (0, 1));

        // Remembered from then on.
        let third = send(&[remembered(&second)]);
        assert_eq!(
            third.effect,
            SendEffect::AlreadyThere(HeldProof::RememberedSend)
        );
        assert_eq!(writer.writes(), 1);
    }

    /// Send the pack archive at `zip` to the V3 scratch mount at `root`.
    fn send_archive_to(
        root: &Path,
        writer: &CountingWriter,
        zip: &Path,
        known: &[KnownSend],
    ) -> SentToDevice {
        let (scanner, device_identifier) = scratch_v3_mount_at(root);
        send_archive_unless_held(
            &scanner,
            writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: zip.to_path_buf(),
                story_title: None,
            },
            known,
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("the send settles")
    }

    /// A device sound of `len` bytes: the header a reader sniffs, then
    /// zeros — with `marked` set to another value when given.
    fn device_sound(len: usize, marked: Option<usize>) -> Vec<u8> {
        use crate::application::import_export::archive_creation::test_support::DEVICE_SOUND_HEADER;
        let mut bytes = vec![0u8; len];
        bytes[..DEVICE_SOUND_HEADER.len()].copy_from_slice(&DEVICE_SOUND_HEADER);
        if let Some(at) = marked {
            bytes[at] = 0x5A;
        }
        bytes
    }

    #[test]
    fn a_pack_archive_whose_sound_changed_in_its_middle_alone_is_written_again() {
        // A hand-named pack: its sound is `son.mp3` whatever it holds, so
        // nothing in the index files follows its bytes. The device holds
        // the first version; the library now holds a second one whose sound
        // has the same name, the same size, the same first and last bytes —
        // and another middle.
        let dir = tempfile::tempdir().expect("dir");
        let descriptor = one_sound_descriptor("son.mp3");
        let archive = |name: &str, sound: &[u8]| {
            let path = dir.path().join(name);
            write_zip(
                &path,
                &[
                    ("story.json", descriptor.as_bytes()),
                    ("assets/son.mp3", sound),
                ],
            );
            path
        };
        let len = 8_192;
        let first = archive("premiere.zip", &device_sound(len, None));
        let second = archive("seconde.zip", &device_sound(len, Some(len / 2)));

        let mount = tempfile::tempdir().expect("mount");
        let writer = CountingWriter::default();
        let sent = send_archive_to(mount.path(), &writer, &first, &[]);
        assert_eq!(writer.writes(), 1);
        let on_device = collect_files(mount.path());

        // Nothing is remembered of the first send. The device looks like it
        // holds the pack — same index files, same names, same sizes — until
        // the sound is read back.
        let again = send_archive_to(mount.path(), &writer, &second, &[]);
        assert_eq!(
            again.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Media
            },
            "a sound that changed is never called up to date"
        );
        assert_eq!(writer.writes(), 2);
        assert_eq!(again.pack_uuid, sent.pack_uuid);
        assert_ne!(collect_files(mount.path()), on_device);

        // The device now holds the second version: sent again, it is found.
        let found = send_archive_to(mount.path(), &writer, &second, &[]);
        assert_eq!(
            found.effect,
            SendEffect::AlreadyThere(HeldProof::DeviceFiles)
        );
        assert_eq!(writer.writes(), 2);
        // …and the first version is no longer the device's.
        let back = send_archive_to(mount.path(), &writer, &first, &[]);
        assert_eq!(
            back.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Media
            }
        );
    }

    #[test]
    fn a_pack_that_gains_or_loses_its_night_mode_is_written_again() {
        let dir = tempfile::tempdir().expect("dir");
        let sound = device_sound(4_096, None);
        let archive = |name: &str, night_mode: bool| {
            let descriptor = one_sound_descriptor("son.mp3").replace(
                r#""nightModeAvailable":false"#,
                &format!(r#""nightModeAvailable":{night_mode}"#),
            );
            assert!(descriptor.contains(&format!(r#""nightModeAvailable":{night_mode}"#)));
            let path = dir.path().join(name);
            write_zip(
                &path,
                &[
                    ("story.json", descriptor.as_bytes()),
                    ("assets/son.mp3", &sound),
                ],
            );
            path
        };
        let without = archive("sans.zip", false);
        let with = archive("avec.zip", true);

        let mount = tempfile::tempdir().expect("mount");
        let writer = CountingWriter::default();
        let marker = |sent: &SentToDevice| {
            mount
                .path()
                .join(".content")
                .join(&sent.short_id)
                .join("nm")
        };
        let sent = send_archive_to(mount.path(), &writer, &without, &[]);
        assert!(!marker(&sent).exists());
        // The same story with a night mode: every other file is the same,
        // the marker is missing.
        let gained = send_archive_to(mount.path(), &writer, &with, &[]);
        assert_eq!(
            gained.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Index
            }
        );
        assert!(marker(&gained).is_file());
        assert_eq!(
            send_archive_to(mount.path(), &writer, &with, &[]).effect,
            SendEffect::AlreadyThere(HeldProof::DeviceFiles)
        );
        // …and without it again: the marker the device holds is in the way.
        let lost = send_archive_to(mount.path(), &writer, &without, &[]);
        assert_eq!(
            lost.effect,
            SendEffect::Written {
                instead_of: CopyDifference::Index
            }
        );
        assert!(!marker(&lost).exists());
        assert_eq!(writer.writes(), 3);
    }

    #[test]
    fn a_media_shorter_than_the_ciphered_region_is_compared_as_it_is_written() {
        // Under 512 bytes a file is zero-padded to the cipher block and
        // ciphered whole: the device's file is longer than the sound. The
        // comparison is made on the file as written, not on the sound.
        let dir = tempfile::tempdir().expect("dir");
        let zip = dir.path().join("court.zip");
        write_zip(
            &zip,
            &[
                ("story.json", one_sound_descriptor("son.mp3").as_bytes()),
                ("assets/son.mp3", &device_sound(301, None)),
            ],
        );
        let mount = tempfile::tempdir().expect("mount");
        let writer = CountingWriter::default();
        let sent = send_archive_to(mount.path(), &writer, &zip, &[]);
        let on_device = std::fs::read_dir(
            mount
                .path()
                .join(".content")
                .join(&sent.short_id)
                .join("sf/000"),
        )
        .expect("the sounds")
        .next()
        .expect("one sound")
        .expect("entry")
        .metadata()
        .expect("metadata")
        .len();
        assert_eq!(on_device, 304, "301 bytes, padded to the cipher block");

        let found = send_archive_to(mount.path(), &writer, &zip, &[]);
        assert_eq!(
            found.effect,
            SendEffect::AlreadyThere(HeldProof::DeviceFiles)
        );
        assert_eq!(writer.writes(), 1);
    }

    #[test]
    fn the_files_handed_to_the_writer_are_the_ones_the_whole_pack_assembly_gives() {
        use crate::infrastructure::device::assemble_v3_pack;

        // The engine assembles a pack file by file as its media get ready.
        // The whole-pack assembly — the one proven against a real device —
        // must give the very same files, in the same order.
        let (media, audio_name, image_name) = scratch_media_store();
        let normalized = |reference: &str, as_picture: bool| {
            let bytes = std::fs::read(media.path().join(reference)).expect("read the media");
            if as_picture {
                to_device_image(&bytes).expect("a picture")
            } else {
                to_device_audio(&bytes).expect("a sound")
            }
        };
        let sent_files = |pack: crate::domain::device::StudioStoryPack| {
            let mount = tempfile::tempdir().expect("mount");
            let writer = CountingWriter::default();
            send_scratch_pack_unless_held(
                mount.path(),
                &writer,
                media.path(),
                pack,
                &[],
                &std::sync::Mutex::new(Vec::new()),
            );
            let md = std::fs::read(mount.path().join(LUNII_PRIMARY_MARKER)).expect(".md");
            let written = writer.last_written.lock().unwrap().clone();
            (md, written)
        };

        // A picture and a transcoded sound, each named once.
        let pack = scratch_story_pack(&audio_name, &image_name);
        let transcoded = transcode_pack(&pack).expect("transcode");
        let (md, written) = sent_files(pack);
        let expected = assemble_v3_pack(&transcoded, &md, &|reference| {
            Some(normalized(reference, reference == image_name))
        })
        .expect("assemble");
        assert_eq!(written.len(), expected.len());
        assert_eq!(written, expected);

        // One file named as a picture AND as a sound: it is one asset,
        // normalized once as the picture it is met as first, and both files
        // of the pack carry those bytes — as they always did.
        let descriptor = format!(
            r#"{{"format":"v1","version":1,"nightModeAvailable":false,"actionNodes":[],
            "stageNodes":[
              {{"uuid":"{STORY_ID}","squareOne":true,"image":"{image_name}","audio":"{audio_name}",
                "okTransition":null,"homeTransition":null,
                "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}},
              {{"uuid":"01a06ed9-2040-77c1-9e03-b8f429f4e955","image":null,"audio":"{image_name}",
                "okTransition":null,"homeTransition":null,
                "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}
            ]}}"#
        );
        let pack: crate::domain::device::StudioStoryPack =
            serde_json::from_str(&descriptor).expect("a pack");
        let transcoded = transcode_pack(&pack).expect("transcode");
        assert_eq!(transcoded.images.len(), 1);
        assert_eq!(transcoded.audios.len(), 2);
        let (md, written) = sent_files(pack);
        let expected = assemble_v3_pack(&transcoded, &md, &|reference| {
            Some(normalized(reference, reference == image_name))
        })
        .expect("assemble");
        assert_eq!(written, expected);
    }

    #[test]
    fn a_pack_archive_media_over_the_bound_is_refused_as_too_large_and_a_missing_one_as_missing() {
        use crate::application::import_export::archive_creation::test_support::write_pack_archive;

        let audio = format!("{}.mp3", "d".repeat(32) + "0badf00d");
        let dir = tempfile::tempdir().expect("dir");
        let send = |zip: PathBuf| {
            let (_mount, scanner, device_identifier) = scratch_v3_mount();
            let writer = RecordingWriter::default();
            let err = send_archive_to_device(
                &scanner,
                &writer,
                &SendArchiveRequest {
                    device_identifier,
                    archive_path: zip,
                    story_title: None,
                },
                Duration::from_millis(500),
                &|_| {},
            )
            .expect_err("the pack must be refused");
            assert!(
                writer.calls.lock().unwrap().is_empty(),
                "zero device write on a refusal"
            );
            serde_json::to_value(&err).expect("ser")
        };

        // The media is in the archive, one byte over the bound.
        let oversize = dir.path().join("trop-gros.zip");
        write_pack_archive(
            &oversize,
            Some(&one_sound_descriptor(&audio)),
            &[(audio.as_str(), MAX_ARCHIVE_MEDIA_BYTES + 1)],
        );
        let v = send(oversize);
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "archive");
        assert_eq!(v["details"]["cause"], "asset_oversize");
        assert_eq!(v["details"]["max_bytes"], MAX_ARCHIVE_MEDIA_BYTES);
        assert_eq!(v["details"]["asset"], "0BADF00D", "device basename only");
        assert_eq!(
            v["message"],
            "Envoi impossible: un média du pack dépasse la taille autorisée (134 Mo)."
        );
        assert!(v["userAction"]
            .as_str()
            .is_some_and(|action| action.contains("plus léger")));

        // The media is not in the archive: the absence keeps its own words.
        let missing = dir.path().join("incomplet.zip");
        write_pack_archive(&missing, Some(&one_sound_descriptor(&audio)), &[]);
        let v = send(missing);
        assert_eq!(v["details"]["source"], "archive");
        assert_eq!(v["details"]["cause"], "asset_missing");
        assert_eq!(
            v["message"],
            "Envoi impossible: un média du pack est introuvable dans l'archive."
        );
    }

    #[test]
    fn a_pack_archive_media_whose_name_is_not_ascii_is_sent_and_refused_by_name_when_missing() {
        use crate::application::import_export::archive_creation::test_support::write_pack_archive;

        // The 8th byte from the end of `écoutons` is the second half of its
        // `é`: cut there, the name of the media stopped the send on a panic.
        let audio = "écoutons.mp3";
        let dir = tempfile::tempdir().expect("dir");

        // The media is in the archive: the pack is sent.
        let present = dir.path().join("accent.zip");
        write_pack_archive(
            &present,
            Some(&one_sound_descriptor(audio)),
            &[(audio, 4096)],
        );
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let writer = RecordingWriter::default();
        let sent = send_archive_to_device(
            &scanner,
            &writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: present,
                story_title: None,
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect("a media whose name is not ASCII is sent");
        assert_eq!((sent.image_count, sent.audio_count), (0, 1));
        assert_eq!(writer.calls.lock().unwrap().len(), 1, "one device write");

        // The media is not in the archive: refused as missing, and named by
        // a tag made of whole characters.
        let missing = dir.path().join("accent-incomplet.zip");
        write_pack_archive(&missing, Some(&one_sound_descriptor(audio)), &[]);
        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let writer = RecordingWriter::default();
        let err = send_archive_to_device(
            &scanner,
            &writer,
            &SendArchiveRequest {
                device_identifier,
                archive_path: missing,
                story_title: None,
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("a missing media refuses the send");
        let v = serde_json::to_value(&err).expect("ser");
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "archive");
        assert_eq!(v["details"]["cause"], "asset_missing");
        assert_eq!(v["details"]["asset"], "COUTONS");
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "zero device write on a refusal"
        );
    }

    #[test]
    fn a_store_media_over_the_store_ceiling_is_refused_as_too_large_before_any_read() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};

        // Nothing the store admitted is larger than its ceiling: only a file
        // altered behind its back gets there. A sparse file (instant) that
        // carries a sound signature, one byte over.
        let media = tempfile::tempdir().expect("store");
        let name = format!("{}.mp3", "e".repeat(56) + "0badcafe");
        let path = media.path().join(&name);
        std::fs::write(&path, [0xFF, 0xFB, 0x90, 0xC0]).expect("sound header");
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("open")
            .set_len(WEB_MAX_MEDIA_BYTES as u64 + 1)
            .expect("set_len");

        let mut source = MediaStoreSource::new(media.path().to_path_buf());
        assert_eq!(source.asset_size(&name), Err(AssetUnavailable::Oversize));
        assert_eq!(source.read_asset(&name), Err(AssetUnavailable::Oversize));

        let (_mount, scanner, device_identifier) = scratch_v3_mount();
        let writer = RecordingWriter::default();
        let err = send_story_pack_to_device(
            &scanner,
            &writer,
            &SendStoryPackRequest {
                device_identifier,
                pack: synthesize_sequential_pack(
                    STORY_ID,
                    &[EpisodeAssets {
                        audio_ref: name,
                        image_ref: None,
                    }],
                ),
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_millis(500),
            &|_| {},
        )
        .expect_err("an oversize store media refuses");
        let v = serde_json::to_value(&err).expect("ser");
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(v["details"]["source"], "media_store");
        assert_eq!(v["details"]["cause"], "asset_oversize");
        assert_eq!(v["details"]["asset"], "0BADCAFE");
        assert_eq!(
            v["message"],
            "Envoi impossible: un média de l'histoire dépasse la taille autorisée (134 Mo)."
        );
        assert!(
            writer.calls.lock().unwrap().is_empty(),
            "no write attempted"
        );
    }

    /// Timing harness of the WHOLE story-pack path on a REAL episode file,
    /// without hardware: a scratch V3 mount + the production writer, a story
    /// of `RUSTORY_TEST_STORY_EPISODES` (default 3) episodes all backed by
    /// the audio at `RUSTORY_TEST_STORY_AUDIO` (an m4a / mp3 / wav / ogg as
    /// the media store holds it). Prints the elapsed time per phase — the
    /// figure behind the progress-plan cost constants. Env-gated, ignored.
    #[test]
    #[ignore]
    fn sends_a_real_episode_story_pack_to_a_scratch_mount_and_reports_timing() {
        use crate::domain::device::{synthesize_sequential_pack, EpisodeAssets};
        use crate::infrastructure::device::SystemDeviceV3PackWriter;

        let audio = PathBuf::from(env_or_skip("RUSTORY_TEST_STORY_AUDIO"));
        let episodes: usize = std::env::var("RUSTORY_TEST_STORY_EPISODES")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(3);
        let ext = audio.extension().and_then(|e| e.to_str()).unwrap_or("mp3");
        let (mount, scanner, device_identifier) = scratch_v3_mount();
        let media = tempfile::tempdir().expect("media dir");
        let name = format!("{}.{ext}", "d".repeat(56) + "0badf00d");
        std::fs::copy(&audio, media.path().join(&name)).expect("copy the episode");
        let pack = synthesize_sequential_pack(
            STORY_ID,
            &vec![
                EpisodeAssets {
                    audio_ref: name,
                    image_ref: None,
                };
                episodes
            ],
        );
        let started = Instant::now();
        let ticks = std::sync::Mutex::new(Vec::<(u8, Duration)>::new());
        let out = send_story_pack_to_device(
            &scanner,
            &SystemDeviceV3PackWriter,
            &SendStoryPackRequest {
                device_identifier,
                pack,
                media_dir: media.path().to_path_buf(),
            },
            Duration::from_secs(30),
            &|tick| {
                ticks
                    .lock()
                    .unwrap()
                    .push((tick.percent, started.elapsed()))
            },
        )
        .expect("send the real episode story pack");
        let elapsed = started.elapsed();
        let written = mount.path().join(".content").join(&out.short_id);
        let audio_out = std::fs::read(written.join("sf/000/0BADF00D")).expect("audio");
        let ticks = ticks.lock().unwrap();
        eprintln!(
            "story pack: {episodes} episode(s) of {} bytes → device audio {} bytes (deduplicated), total {:?}",
            std::fs::metadata(&audio).unwrap().len(),
            audio_out.len(),
            elapsed
        );
        for (pct, at) in ticks.iter() {
            eprintln!("  {pct:>3} % at {at:?}");
        }
        assert_eq!(out.audio_count, 1, "the same file dedups to one asset");
    }

    /// Read one required env var of the ground-truth harness (panics with
    /// the setup hint when absent — the test only runs explicitly).
    fn env_or_skip(name: &str) -> String {
        std::env::var(name).unwrap_or_else(|_| panic!("set {name} to run this ground-truth test"))
    }

    /// Recursively collect `rel-path → bytes` of every file under `root`.
    fn collect_files(root: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
        fn walk(root: &Path, dir: &Path, out: &mut std::collections::BTreeMap<String, Vec<u8>>) {
            for entry in std::fs::read_dir(dir).expect("readdir").flatten() {
                let p = entry.path();
                if p.is_dir() {
                    walk(root, &p, out);
                } else {
                    let rel = p
                        .strip_prefix(root)
                        .expect("under root")
                        .to_string_lossy()
                        .into_owned();
                    out.insert(rel, std::fs::read(&p).expect("read file"));
                }
            }
        }
        let mut out = std::collections::BTreeMap::new();
        walk(root, root, &mut out);
        out
    }
}
