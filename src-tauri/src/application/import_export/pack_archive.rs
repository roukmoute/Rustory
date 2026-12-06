//! A picked story archive, whatever its CONTAINER and its LAYOUT.
//!
//! The documented pack archive is a zip carrying a `story.json` descriptor
//! and its `assets/`. Two other shapes reach users just as often, and both
//! are read here so the creation flow sees ONE thing — the documented
//! archive:
//!
//! - another CONTAINER: the same pack packed as 7z;
//! - another LAYOUT: the files of a DEVICE pack in the clear — `ni`, `li`,
//!   `ri`, `si` and the `rf/` / `sf/` media, as the tools that export a
//!   pack "plain" write them (`li.plain`, `rf/000/NAME.bmp`… and an
//!   optional `uuid.bin`, `_metadata.json`), in a zip or a 7z, at the root
//!   of the archive or under the one folder it holds.
//!
//! A device pack whose tables are CIPHERED under the key every Lunii V1/V2
//! shares (`li`, `ri`, `si` and the first 512 bytes of every media — the
//! export of a pack as such a device stores it) is deciphered under that
//! shared key and read as the same pack in the clear: the tables at the
//! look, the head of every media as it is probed and written. The decipher
//! is a pure function of the bytes — NO DEVICE IS CONSULTED, no
//! authorization file is fabricated. A ciphered pack held under a key
//! Rustory does not hold is recognized and named for what it is
//! ([`PickedArchive::CipheredPack`]); it is never deciphered.
//!
//! A 7z archive is usually SOLID: its entries decompress in sequence, never
//! at random. So an archive is read in whole PASSES over its entries
//! ([`visit_entries`]): one pass to look at it (the control files whole and
//! bounded, the first bytes of every other entry — nothing is extracted),
//! and, when the story is created, one pass to write the documented archive
//! it converts to, which the rest of the flow then reads and retains.
//!
//! Nothing here trusts an entry NAME as a path: entries are matched by name
//! against what the pack references and written under names this module
//! chooses.

use std::collections::{BTreeMap, HashMap};
use std::io::{BufWriter, Read, Write};
use std::path::Path;

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::domain::device::{
    format_pack_uuid, is_canonical_pack_uuid, read_device_pack_index, DevicePackIndexIssue,
    LUNII_PACK_UUID_BYTES,
};
use crate::domain::export::{prepare_story_archive_descriptor, studio_pack_descriptor};
use crate::domain::import::{
    archive_referenced_media, MediaProbe, MAX_ARCHIVE_MEDIA_BYTES, MAX_ARCHIVE_TOTAL_MEDIA_BYTES,
    STRUCTURED_ARCHIVE_ASSETS_PREFIX, STRUCTURED_ARCHIVE_STORY_JSON_NAME,
};
use crate::infrastructure::device::{
    v1_v2_ciphered_prefix_len, v1_v2_decipher_in_place, LUNII_V1_V2_GENERIC_KEY,
    V1_V2_CIPHER_REGION,
};
use crate::infrastructure::filesystem::sniff_media;

use super::archive_creation::{MAX_ARCHIVE_ENTRIES, MAX_STORY_JSON_BYTES};
use super::structured_creation::folder_kind;

/// First bytes of a 7z archive.
const SEVENZ_MAGIC: [u8; 6] = [b'7', b'z', 0xBC, 0xAF, 0x27, 0x1C];
/// Memory a 7z decoder may claim for its dictionary, in KiB. The usual
/// presets ask for tens of mebibytes; an archive asking for more than this
/// is refused as unreadable rather than obeyed.
const SEVENZ_MEMORY_LIMIT_KB: usize = 512 * 1024;
/// Ceiling on what a 7z archive DECLARES to hold, all entries together. A
/// solid archive is decompressed through — an entry is reached through
/// every one before it —, so the declared content is the work of one pass:
/// it is bounded like the media of a pack (plus a margin for what else an
/// archive carries), and an archive declaring more is refused unread. A
/// few kilobytes of 7z can declare terabytes.
const MAX_SEVENZ_DECLARED_BYTES: u64 = MAX_ARCHIVE_TOTAL_MEDIA_BYTES + 1024 * 1024 * 1024;
/// Bytes kept from the head of every media entry: the V1/V2 decipher
/// region, whole — the head of an entry held under the shared V1/V2 key
/// must be decipherable in ONE XXTEA operation (a ciphered region is one
/// array of words: no sub-region deciphers to the region's real head). For
/// a file of at least 512 bytes that is the full region; the media
/// sniffer's magic-byte need is a prefix of it.
const MEDIA_HEAD_BYTES: usize = V1_V2_CIPHER_REGION;
/// Ceiling on one index file of a device pack (`ni`, `li`, `ri`, `si`):
/// the largest node index this reader walks is under 3 MiB.
const MAX_PACK_INDEX_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// Ceiling on the small metadata a plain pack archive may carry.
const MAX_PACK_METADATA_BYTES: u64 = 256 * 1024;
/// Ceiling on ALL the control files one look keeps in memory. One pack's
/// own (four index files at their bound, its metadata) fit in 17 MiB; an
/// archive may name a control file under each of thousands of folders, and
/// their sum is what this bounds.
const MAX_CONTROL_FILES_TOTAL_BYTES: u64 = 32 * 1024 * 1024;

/// The container of a picked archive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Container {
    Zip,
    SevenZ,
}

/// What a picked archive turned out to be.
pub(crate) enum PickedArchive {
    /// Not an archive Rustory reads, or one that holds no pack.
    Unreadable,
    /// A device pack whose tables are ciphered. Read no further.
    CipheredPack,
    /// A zip carrying `story.json` at its root: the documented archive,
    /// read and retained as it is by its own reader.
    Documented,
    /// Any other archive that holds a pack: what it contains, and what it
    /// takes to write the documented archive it converts to.
    Converted(ConvertedArchive),
}

/// One media of a converted archive.
struct MediaEntry {
    /// The entry of the picked archive that holds its bytes.
    entry_name: String,
    byte_size: u64,
    /// Its first [`MEDIA_HEAD_BYTES`] bytes.
    head: Vec<u8>,
}

/// An archive that is not the documented one, read as it.
pub(crate) struct ConvertedArchive {
    container: Container,
    /// The `story.json` of the documented archive: the picked archive's own
    /// descriptor, or the graph of its device pack written as one.
    pub(crate) story_json: Vec<u8>,
    /// Every referenced media that is in the archive, by the name the
    /// descriptor gives it.
    media: BTreeMap<String, MediaEntry>,
    /// The archive held a device pack ciphered under the key every Lunii
    /// V1/V2 shares: the head of every media is deciphered under that key
    /// before it is judged (the probe) or written (the documented archive)
    /// — the tables were already deciphered at the look.
    v1v2_decipher: bool,
}

impl ConvertedArchive {
    /// The probe of the media the descriptor names `basename` — the facts
    /// the documented archive's reader takes from an entry: presence, size
    /// against the per-media bound, and what the first bytes say. A media
    /// held under the shared V1/V2 key is judged as the device HOLDS it:
    /// the head deciphered, as it is probed here and as it is written in
    /// the documented archive.
    pub(crate) fn probe(&self, basename: &str) -> MediaProbe {
        let Some(entry) = self.media.get(basename) else {
            return MediaProbe::Absent;
        };
        let kind = {
            let mut head = entry.head.clone();
            if self.v1v2_decipher {
                v1_v2_decipher_in_place(&mut head, &LUNII_V1_V2_GENERIC_KEY);
            }
            sniff_media(&head).map(|sniffed| folder_kind(sniffed.kind))
        };
        if entry.byte_size > MAX_ARCHIVE_MEDIA_BYTES {
            return MediaProbe::Oversize { kind };
        }
        match kind {
            Some(kind) => MediaProbe::Usable {
                kind,
                byte_size: entry.byte_size,
            },
            None => MediaProbe::Unusable,
        }
    }

    /// The media [`write_documented_archive`](Self::write_documented_archive)
    /// copies, by the entry that holds each: its name in the documented
    /// archive and its declared size. Exactly the media the analysis
    /// RETAINS — present, within the per-media bound, sniffed as a picture
    /// or a sound —, so what is written is what the analysis weighed
    /// against the aggregate bound, and nothing else.
    fn copied_media(&self) -> HashMap<&str, (&str, u64)> {
        self.media
            .iter()
            .filter(|(basename, _)| matches!(self.probe(basename), MediaProbe::Usable { .. }))
            .map(|(basename, entry)| {
                (
                    entry.entry_name.as_str(),
                    (basename.as_str(), entry.byte_size),
                )
            })
            .collect()
    }

    /// Write the documented archive this one converts to at `destination`
    /// (a new file): `story.json` first, then every retained media under
    /// `assets/`, byte for byte, in one pass over `source` — the archive
    /// this value was read from. A media the analysis leaves out (over the
    /// per-media bound, or not a picture or a sound) is not written. Each
    /// media is copied to the size the look at the archive read for it —
    /// not one byte more, and a media that turns out shorter or longer
    /// fails the write: a header that lies writes nothing beyond what was
    /// judged. `on_progress` receives the bytes copied so far and their
    /// total.
    pub(crate) fn write_documented_archive(
        &self,
        source: &Path,
        destination: &Path,
        on_progress: &dyn Fn(u64, u64),
    ) -> std::io::Result<()> {
        let zip_error = |err: zip::result::ZipError| std::io::Error::other(err.to_string());
        let options = |method: zip::CompressionMethod| {
            zip::write::SimpleFileOptions::default()
                .compression_method(method)
                .last_modified_time(zip::DateTime::default())
                .unix_permissions(0o644)
        };
        let file = std::fs::File::create_new(destination)?;
        let mut archive = zip::ZipWriter::new(BufWriter::with_capacity(1 << 20, file));
        archive
            .start_file(
                STRUCTURED_ARCHIVE_STORY_JSON_NAME,
                options(zip::CompressionMethod::Deflated),
            )
            .map_err(zip_error)?;
        archive.write_all(&self.story_json)?;

        let wanted = self.copied_media();
        let total: u64 = wanted.values().map(|(_, byte_size)| byte_size).sum();
        let mut done = 0u64;
        let mut written: std::collections::HashSet<&str> = std::collections::HashSet::new();
        visit_entries(source, self.container, &mut |name, _size, data| {
            let Some(&(basename, byte_size)) = wanted.get(name) else {
                return Ok(());
            };
            // An archive may list one name twice: the first one is the
            // media, as the look at the archive read it.
            if !written.insert(basename) {
                return Ok(());
            }
            // A media is already compressed: stored, never deflated again.
            archive
                .start_file(
                    format!("{STRUCTURED_ARCHIVE_ASSETS_PREFIX}{basename}"),
                    options(zip::CompressionMethod::Stored),
                )
                .map_err(zip_error)?;
            // A media held under the shared V1/V2 key comes out as the
            // device holds it: its ciphered head read whole (one XXTEA
            // array, deciphered), the rest of the file streamed as it is.
            let region = if self.v1v2_decipher {
                v1_v2_ciphered_prefix_len(byte_size as usize)
            } else {
                0
            };
            let mut head = Vec::with_capacity(region);
            if data.take(region as u64).read_to_end(&mut head)? != region {
                return Err(std::io::Error::other("a media is not the size it declared"));
            }
            if !head.is_empty() {
                v1_v2_decipher_in_place(&mut head, &LUNII_V1_V2_GENERIC_KEY);
                archive.write_all(&head)?;
            }
            // Held to the size that was judged, on the bytes actually read.
            let tail = byte_size - region as u64;
            let copied = region as u64 + std::io::copy(&mut data.take(tail + 1), &mut archive)?;
            if copied != byte_size {
                return Err(std::io::Error::other("a media is not the size it declared"));
            }
            done += copied;
            on_progress(done, total);
            Ok(())
        })?;
        // Every retained media was met again: an archive that lost one
        // between the look and the write is not written as if whole.
        if written.len() != wanted.len() {
            return Err(std::io::Error::other("a media is gone from the archive"));
        }
        let mut writer = archive.finish().map_err(zip_error)?;
        writer.flush()
    }
}

/// Look at the archive at `path`: bounded reads only, nothing extracted.
pub(crate) fn open_picked_archive(path: &Path) -> PickedArchive {
    let Some(container) = sniff_container(path) else {
        return PickedArchive::Unreadable;
    };
    if container == Container::Zip {
        // The documented archive keeps its own reader, untouched.
        match zip_carries_root_descriptor(path) {
            Some(true) => return PickedArchive::Documented,
            Some(false) => {}
            None => return PickedArchive::Unreadable,
        }
    }
    let mut capture = Capture::default();
    if visit_entries(path, container, &mut |name, size, data| {
        capture.entry(name, size, data)
    })
    .is_err()
    {
        return PickedArchive::Unreadable;
    }
    capture.resolve(container)
}

/// What one pass over an archive keeps of it.
#[derive(Default)]
struct Capture {
    /// The control files, read whole: the descriptor, the index files of a
    /// device pack, its identity and metadata. By entry name.
    whole: BTreeMap<String, Vec<u8>>,
    /// Every other file entry: its size and its first bytes. By entry name.
    heads: BTreeMap<String, (u64, Vec<u8>)>,
    /// Bytes held in `whole`.
    whole_bytes: u64,
    /// A control file was over its bound, or all of them together over
    /// theirs: the archive is not read.
    control_file_oversize: bool,
}

impl Capture {
    fn entry(&mut self, name: &str, size: u64, data: &mut dyn Read) -> std::io::Result<()> {
        match control_file_bound(name) {
            // Once the archive is known not to be read, nothing more of it
            // is kept.
            Some(_) if self.control_file_oversize => {}
            Some(bound) => {
                // Bounded on the declared size AND on the bytes read — its
                // own bound, and what is left of the bound on all of them.
                let bound = bound.min(MAX_CONTROL_FILES_TOTAL_BYTES - self.whole_bytes);
                let mut bytes = Vec::new();
                if size <= bound {
                    data.take(bound + 1).read_to_end(&mut bytes)?;
                }
                if size > bound || bytes.len() as u64 > bound {
                    self.control_file_oversize = true;
                    self.whole.clear();
                } else if !self.whole.contains_key(name) {
                    self.whole_bytes += bytes.len() as u64;
                    self.whole.insert(name.to_string(), bytes);
                }
            }
            None => {
                let head_bytes = size.min(MEDIA_HEAD_BYTES as u64);
                let mut head = Vec::with_capacity(head_bytes as usize);
                data.take(head_bytes).read_to_end(&mut head)?;
                self.heads.entry(name.to_string()).or_insert((size, head));
            }
        }
        Ok(())
    }

    fn resolve(self, container: Container) -> PickedArchive {
        if self.control_file_oversize {
            return PickedArchive::Unreadable;
        }
        if let Some(story_json) = self.whole.get(STRUCTURED_ARCHIVE_STORY_JSON_NAME) {
            return PickedArchive::Converted(self.described_pack(container, story_json.clone()));
        }
        // A device pack: at the root of the archive, or under one folder.
        // Several packs in one archive are not one story.
        let mut roots = self
            .whole
            .keys()
            .filter_map(|name| name.strip_suffix("ni"))
            .filter(|root| root.is_empty() || root.ends_with('/'));
        match (roots.next(), roots.next()) {
            (Some(root), None) => {
                let root = root.to_string();
                self.device_pack(container, &root)
            }
            _ => PickedArchive::Unreadable,
        }
    }

    /// A pack with its descriptor, in a container other than the zip: the
    /// descriptor verbatim, each referenced media where the documented
    /// archive keeps it (`assets/<name>`, else the bare name).
    fn described_pack(&self, container: Container, story_json: Vec<u8>) -> ConvertedArchive {
        let mut media = BTreeMap::new();
        for (basename, _kind) in archive_referenced_media(&story_json) {
            let prefixed = format!("{STRUCTURED_ARCHIVE_ASSETS_PREFIX}{basename}");
            let entry_name = if self.heads.contains_key(&prefixed) {
                prefixed
            } else if self.heads.contains_key(&basename) {
                basename.clone()
            } else {
                continue;
            };
            let (byte_size, head) = self.heads[&entry_name].clone();
            media.insert(
                basename,
                MediaEntry {
                    entry_name,
                    byte_size,
                    head,
                },
            );
        }
        ConvertedArchive {
            container,
            story_json,
            media,
            // A pack with its descriptor is not a device pack: its media is
            // the media the descriptor names, as the archive holds it.
            v1v2_decipher: false,
        }
    }

    /// The files of a device pack under `root` (`""` or `folder/`): read in
    /// the clear — or deciphered under the key every Lunii V1/V2 shares —,
    /// and written as the descriptor of the same pack.
    fn device_pack(&self, container: Container, root: &str) -> PickedArchive {
        let file = |names: &[&str]| {
            names
                .iter()
                .find_map(|name| self.whole.get(&format!("{root}{name}")))
        };
        let (Some(ni), Some(li), Some(ri), Some(si)) = (
            file(&["ni"]),
            file(&["li", "li.plain"]),
            file(&["ri", "ri.plain"]),
            file(&["si", "si.plain"]),
        ) else {
            return PickedArchive::Unreadable;
        };
        // The decipher is the test for the key every Lunii V1/V2 shares: a
        // table that deciphers to a readable one was held under that key,
        // and the pack is the same pack in the clear. A table that does not
        // is told for what it is. `ni` is never ciphered on such a device.
        let (deciphered, index, v1v2_decipher) = match read_device_pack_index(ni, li, ri, si) {
            Ok(index) => (None, index, false),
            Err(DevicePackIndexIssue::Ciphered) => {
                let mut li = li.clone();
                let mut ri = ri.clone();
                let mut si = si.clone();
                v1_v2_decipher_in_place(&mut li, &LUNII_V1_V2_GENERIC_KEY);
                v1_v2_decipher_in_place(&mut ri, &LUNII_V1_V2_GENERIC_KEY);
                v1_v2_decipher_in_place(&mut si, &LUNII_V1_V2_GENERIC_KEY);
                match read_device_pack_index(ni, &li, &ri, &si) {
                    Ok(index) => (Some((li, ri, si)), index, true),
                    // Still no table in the clear: a key Rustory does not
                    // hold.
                    Err(DevicePackIndexIssue::Ciphered) => return PickedArchive::CipheredPack,
                    // The shared key opened the tables and they do not hold
                    // together: a pack that cannot be read, told as such —
                    // never blamed on a cipher that was not the trouble.
                    Err(_) => return PickedArchive::Unreadable,
                }
            }
            Err(_) => return PickedArchive::Unreadable,
        };
        // The identity is drawn from the tables as the pack HOLDS them:
        // deciphered when it holds them deciphered, so the same pack, the
        // same identity, clear or ciphered.
        let index_files: [&Vec<u8>; 4] = match &deciphered {
            Some((li, ri, si)) => [ni, li, ri, si],
            None => [ni, li, ri, si],
        };

        let metadata: Option<Value> =
            file(&["_metadata.json"]).and_then(|bytes| serde_json::from_slice(bytes).ok());
        let metadata_text = |field: &str| {
            metadata
                .as_ref()
                .and_then(|value| value.get(field))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
        };
        let pack_uuid = file(&["uuid.bin"])
            .and_then(|bytes| <[u8; LUNII_PACK_UUID_BYTES]>::try_from(bytes.as_slice()).ok())
            .map(|bytes| format_pack_uuid(&bytes))
            // The folder the pack lives in, when it bears the pack's name.
            .or_else(|| pack_uuid_of(root.trim_end_matches('/')))
            .or_else(|| metadata_text("uuid").and_then(|uuid| pack_uuid_of(&uuid)))
            // A pack that names itself nowhere is filed under an identity
            // drawn from its own index: the same pack, the same identity.
            .unwrap_or_else(|| derived_pack_uuid(&index_files));
        let night_mode = self.whole.contains_key(&format!("{root}nm"));

        let pack = index.to_studio_pack(&pack_uuid, night_mode);
        let mut descriptor = studio_pack_descriptor(&pack, &HashMap::new());
        if let (Some(description), Some(fields)) =
            (metadata_text("description"), descriptor.as_object_mut())
        {
            fields.insert("description".into(), Value::String(description));
        }
        let title = metadata_text("title");
        let Ok(prepared) =
            prepare_story_archive_descriptor(descriptor, title.as_deref().unwrap_or_default())
        else {
            return PickedArchive::Unreadable;
        };
        // A pack that carries no title gets none here: the creation flow
        // then names the story after the archive, and says so.
        let story_json = if title.is_some() {
            prepared.story_json
        } else {
            match without_title(&prepared.story_json) {
                Some(story_json) => story_json,
                None => return PickedArchive::Unreadable,
            }
        };

        // A device volume does not tell `005feb36` from `005FEB36`: neither
        // does the lookup of a media.
        let by_folded_name: HashMap<String, &String> = self
            .heads
            .keys()
            .map(|name| (name.to_ascii_lowercase(), name))
            .collect();
        let mut media = BTreeMap::new();
        for asset in prepared.assets {
            // `rf/000/NAME` as a device stores it, or with the extension
            // the tools that export a pack in the clear add.
            let bare = format!("{root}{}", asset.source_ref).to_ascii_lowercase();
            let with_extension = format!("{bare}.{}", asset.kind.extension());
            let Some(entry_name) = by_folded_name
                .get(&bare)
                .or_else(|| by_folded_name.get(&with_extension))
            else {
                continue;
            };
            let (byte_size, head) = self.heads[*entry_name].clone();
            media.insert(
                asset.archive_name,
                MediaEntry {
                    entry_name: (*entry_name).clone(),
                    byte_size,
                    head,
                },
            );
        }
        PickedArchive::Converted(ConvertedArchive {
            container,
            story_json,
            media,
            v1v2_decipher,
        })
    }
}

/// The byte bound under which `name` is read WHOLE — `None` for every
/// entry that is not a control file. Control files sit at the root of the
/// archive or under one folder; `story.json` at the root only, exactly as
/// the documented archive keeps it.
fn control_file_bound(name: &str) -> Option<u64> {
    if name == STRUCTURED_ARCHIVE_STORY_JSON_NAME {
        return Some(MAX_STORY_JSON_BYTES);
    }
    let (folder, base) = name.rsplit_once('/').unwrap_or(("", name));
    if folder.contains('/') {
        return None;
    }
    match base {
        "ni" | "li" | "ri" | "si" | "li.plain" | "ri.plain" | "si.plain" => {
            Some(MAX_PACK_INDEX_FILE_BYTES)
        }
        "uuid.bin" | "nm" | "_metadata.json" => Some(MAX_PACK_METADATA_BYTES),
        _ => None,
    }
}

/// `text` as a pack identity: a UUID, with or without its hyphens,
/// whatever its case. `None` for anything else.
fn pack_uuid_of(text: &str) -> Option<String> {
    let folded = text.to_ascii_lowercase();
    if is_canonical_pack_uuid(&folded) {
        return Some(folded);
    }
    if folded.len() == 32 && folded.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        let hyphenated = format!(
            "{}-{}-{}-{}-{}",
            &folded[..8],
            &folded[8..12],
            &folded[12..16],
            &folded[16..20],
            &folded[20..]
        );
        return is_canonical_pack_uuid(&hyphenated).then_some(hyphenated);
    }
    None
}

/// A well-formed identity for a pack that carries none: the first 16 bytes
/// of a SHA-256 over its index files, stamped as a version-8 UUID.
fn derived_pack_uuid(index_files: &[&Vec<u8>]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"rustory:device-pack:identity\0");
    for file in index_files {
        hasher.update((file.len() as u64).to_le_bytes());
        hasher.update(file);
    }
    let digest = hasher.finalize();
    let mut bytes = [0u8; LUNII_PACK_UUID_BYTES];
    bytes.copy_from_slice(&digest[..LUNII_PACK_UUID_BYTES]);
    bytes[6] = (bytes[6] & 0x0F) | 0x80;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    format_pack_uuid(&bytes)
}

/// The descriptor `story_json` without its `title` field.
fn without_title(story_json: &[u8]) -> Option<Vec<u8>> {
    let mut descriptor: Value = serde_json::from_slice(story_json).ok()?;
    descriptor.as_object_mut()?.remove("title");
    let mut bytes = serde_json::to_vec_pretty(&descriptor).ok()?;
    bytes.push(b'\n');
    Some(bytes)
}

/// Open `path` read-only with the creation flow's file discipline: a
/// REGULAR file (a symlink or a special file is refused unread), re-checked
/// on the opened handle.
fn open_regular_file(path: &Path) -> Option<std::fs::File> {
    if !std::fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    file.metadata().ok()?.is_file().then_some(file)
}

/// The container of the archive at `path`, told by its first bytes — never
/// by its name. Anything that does not open as a 7z is left to the zip
/// reader, which finds its directory wherever the file starts.
fn sniff_container(path: &Path) -> Option<Container> {
    let mut file = open_regular_file(path)?;
    let mut magic = [0u8; SEVENZ_MAGIC.len()];
    let read = file.read(&mut magic).ok()?;
    Some(if magic[..read] == SEVENZ_MAGIC {
        Container::SevenZ
    } else {
        Container::Zip
    })
}

/// Whether the zip at `path` carries the descriptor at its root. `None`:
/// not a readable zip.
fn zip_carries_root_descriptor(path: &Path) -> Option<bool> {
    let mut archive = zip::ZipArchive::new(open_regular_file(path)?).ok()?;
    let found = archive.by_name(STRUCTURED_ARCHIVE_STORY_JSON_NAME).is_ok();
    Some(found)
}

/// An entry name as a relative path with `/` separators — `None` for a name
/// that is empty or climbs out of the archive.
fn entry_path(raw: &str) -> Option<String> {
    let name = raw.replace('\\', "/");
    let name = name.trim_start_matches("./").trim_start_matches('/');
    if name.is_empty() || name.split('/').any(|part| part == "..") {
        return None;
    }
    Some(name.to_string())
}

/// One pass over the FILE entries of the archive at `path`, in archive
/// order: `visit` gets each entry's path, its declared size and a reader of
/// its content, from which it takes what it wants — the rest is skipped.
/// Fails on an archive that cannot be read: not the container it claims,
/// more entries than [`MAX_ARCHIVE_ENTRIES`], a 7z declaring more than
/// [`MAX_SEVENZ_DECLARED_BYTES`], an encrypted or damaged stream, a
/// compression this reader does not carry.
fn visit_entries(
    path: &Path,
    container: Container,
    visit: &mut dyn FnMut(&str, u64, &mut dyn Read) -> std::io::Result<()>,
) -> std::io::Result<()> {
    visit_entries_within(path, container, MAX_SEVENZ_DECLARED_BYTES, visit)
}

/// [`visit_entries`] with the ceiling on a 7z's declared content given.
fn visit_entries_within(
    path: &Path,
    container: Container,
    max_sevenz_declared_bytes: u64,
    visit: &mut dyn FnMut(&str, u64, &mut dyn Read) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let unreadable = || std::io::Error::other("unreadable archive");
    let file = open_regular_file(path).ok_or_else(unreadable)?;
    match container {
        Container::Zip => {
            let mut archive = zip::ZipArchive::new(file).map_err(|_| unreadable())?;
            if archive.len() > MAX_ARCHIVE_ENTRIES {
                return Err(unreadable());
            }
            for index in 0..archive.len() {
                let mut entry = archive.by_index(index).map_err(|_| unreadable())?;
                if entry.is_dir() {
                    continue;
                }
                let Some(name) = entry_path(entry.name()) else {
                    continue;
                };
                let size = entry.size();
                visit(&name, size, &mut entry)?;
            }
            Ok(())
        }
        Container::SevenZ => {
            let mut reader = sevenz_rust2::ArchiveReader::new_with_memory_limit(
                file,
                sevenz_rust2::Password::empty(),
                SEVENZ_MEMORY_LIMIT_KB,
            )
            .map_err(|_| unreadable())?;
            let files = &reader.archive().files;
            if files.len() > MAX_ARCHIVE_ENTRIES {
                return Err(unreadable());
            }
            // Each entry is read no further than its declared size, so the
            // sum of them bounds the bytes a pass decompresses.
            let declared = files
                .iter()
                .fold(0u64, |total, entry| total.saturating_add(entry.size));
            if declared > max_sevenz_declared_bytes {
                return Err(unreadable());
            }
            reader
                .for_each_entries_with_decision(|entry, data| {
                    if !entry.is_directory {
                        if let Some(name) = entry_path(&entry.name) {
                            visit(&name, entry.size, data)?;
                        }
                    }
                    Ok(sevenz_rust2::EntryDecision::Continue)
                })
                .map_err(|_| unreadable())
        }
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    //! Device packs IN THE CLEAR and the archives that carry them — shared
    //! by the tests of the archive reader and of the creation flow.
    //!
    //! A pack is laid out by the application's own transcoder, so its files
    //! are exactly the ones a device holds once deciphered. A pack ciphered
    //! under the key every Lunii V1/V2 shares is ciphered with the
    //! application's own cipher ([`v1v2_ciphered_entries`]); a "ciphered"
    //! pack under a key Rustory does not hold is the same files with their
    //! heads scrambled ([`scrambled`]), which is all a decipher can tell.

    use std::io::Write;
    use std::path::Path;

    use crate::application::import_export::archive_creation::test_support::DEVICE_SOUND_HEADER;
    use crate::domain::device::{parse_canonical_pack_uuid, transcode_pack, StudioStoryPack};
    use crate::infrastructure::device::{
        to_device_image, v1_v2_cipher_in_place, LUNII_V1_V2_GENERIC_KEY,
    };

    /// The identity of the packs of these tests.
    pub const PACK_UUID: &str = "01a06ed9-2040-77c1-9e03-b8f429f4e954";

    /// The files of a device pack in the clear.
    pub struct PlainPack {
        pub ni: Vec<u8>,
        pub li: Vec<u8>,
        pub ri: Vec<u8>,
        pub si: Vec<u8>,
        /// Each media by its path in the pack (`rf/000/AAAA0001`).
        pub media: Vec<(String, Vec<u8>)>,
    }

    /// A real device picture (the store decodes every picture it keeps),
    /// tinted by `seed` so that no two pictures are the same bytes.
    pub fn device_picture(seed: u8) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(64, 48, image::Rgba([seed * 40, 90, 160, 255]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode");
        to_device_image(&png).expect("device picture")
    }

    /// A device sound: the signature every reader sniffs, then bytes of its
    /// own (a sound is kept verbatim, never decoded).
    pub fn device_sound(seed: u8) -> Vec<u8> {
        let mut sound = DEVICE_SOUND_HEADER.to_vec();
        sound.extend((0..1500u32).map(|i| (i as u8).wrapping_mul(7).wrapping_add(seed)));
        sound
    }

    fn controls(wheel: bool, ok: bool, home: bool, pause: bool, autoplay: bool) -> String {
        format!(
            r#"{{"wheel":{wheel},"ok":{ok},"home":{home},"pause":{pause},"autoplay":{autoplay}}}"#
        )
    }

    /// A menu-shaped pack — a cover, a question, two wheel entries and their
    /// two stories — as a device stores it, in the clear.
    pub fn menu_pack() -> PlainPack {
        let cover = controls(true, true, false, false, false);
        let question = controls(false, false, false, false, true);
        let entry = controls(true, true, true, false, false);
        let story = controls(false, false, true, true, true);
        let json = format!(
            r#"{{
            "version":2,"nightModeAvailable":false,
            "stageNodes":[
              {{"uuid":"{PACK_UUID}","squareOne":true,"image":"rf/000/AAAA0001","audio":"sf/000/BBBB0001",
                "okTransition":{{"actionNode":"q","optionIndex":0}},"homeTransition":null,"controlSettings":{cover}}},
              {{"uuid":"question","image":null,"audio":"sf/000/BBBB0002",
                "okTransition":{{"actionNode":"wheel","optionIndex":0}},"homeTransition":null,"controlSettings":{question}}},
              {{"uuid":"e1","image":"rf/000/AAAA0002","audio":"sf/000/BBBB0003",
                "okTransition":{{"actionNode":"s1","optionIndex":0}},"homeTransition":null,"controlSettings":{entry}}},
              {{"uuid":"e2","image":"rf/000/AAAA0003","audio":"sf/000/BBBB0004",
                "okTransition":{{"actionNode":"s2","optionIndex":0}},"homeTransition":null,"controlSettings":{entry}}},
              {{"uuid":"t1","image":null,"audio":"sf/000/BBBB0005",
                "okTransition":{{"actionNode":"wheel","optionIndex":0}},
                "homeTransition":{{"actionNode":"wheel","optionIndex":0}},"controlSettings":{story}}},
              {{"uuid":"t2","image":null,"audio":"sf/000/BBBB0006",
                "okTransition":{{"actionNode":"wheel","optionIndex":1}},
                "homeTransition":{{"actionNode":"wheel","optionIndex":1}},"controlSettings":{story}}}
            ],
            "actionNodes":[
              {{"id":"q","options":["question"]}},
              {{"id":"wheel","options":["e1","e2"]}},
              {{"id":"s1","options":["t1"]}},
              {{"id":"s2","options":["t2"]}}
            ]
        }}"#
        );
        let pack: StudioStoryPack = serde_json::from_str(&json).expect("pack");
        let laid_out = transcode_pack(&pack).expect("transcode");
        let mut media = Vec::new();
        for (index, picture) in laid_out.images.iter().enumerate() {
            media.push((picture.source_ref.clone(), device_picture(index as u8)));
        }
        for (index, sound) in laid_out.audios.iter().enumerate() {
            media.push((sound.source_ref.clone(), device_sound(index as u8)));
        }
        PlainPack {
            ni: laid_out.ni,
            li: laid_out.li,
            ri: laid_out.ri,
            si: laid_out.si,
            media,
        }
    }

    /// The entries of `pack` as a device stores them, under `folder`
    /// (`""`: at the root of the archive; else `name/`).
    pub fn device_entries(pack: &PlainPack, folder: &str) -> Vec<(String, Vec<u8>)> {
        let mut entries = vec![
            (format!("{folder}ni"), pack.ni.clone()),
            (format!("{folder}li"), pack.li.clone()),
            (format!("{folder}ri"), pack.ri.clone()),
            (format!("{folder}si"), pack.si.clone()),
        ];
        for (path, bytes) in &pack.media {
            entries.push((format!("{folder}{path}"), bytes.clone()));
        }
        entries
    }

    /// The entries of `pack` as a tool that exports a pack in the clear
    /// names them: `li.plain`, `rf/000/NAME.bmp`, `sf/000/NAME.mp3`, the
    /// pack identity in `uuid.bin` and, when `title` is given, its
    /// `_metadata.json`.
    pub fn plain_export_entries(pack: &PlainPack, title: Option<&str>) -> Vec<(String, Vec<u8>)> {
        let mut entries = vec![
            ("ni".to_string(), pack.ni.clone()),
            ("li.plain".to_string(), pack.li.clone()),
            ("ri.plain".to_string(), pack.ri.clone()),
            ("si.plain".to_string(), pack.si.clone()),
            (
                "uuid.bin".to_string(),
                parse_canonical_pack_uuid(PACK_UUID).expect("uuid").to_vec(),
            ),
        ];
        if let Some(title) = title {
            let metadata = serde_json::json!({
                "uuid": PACK_UUID, "title": title, "description": "Un pack d'essai."
            });
            entries.push((
                "_metadata.json".to_string(),
                metadata.to_string().into_bytes(),
            ));
        }
        for (path, bytes) in &pack.media {
            let extension = if path.starts_with("rf/") {
                "bmp"
            } else {
                "mp3"
            };
            entries.push((format!("{path}.{extension}"), bytes.clone()));
        }
        entries
    }

    /// `entries` as a Lunii V1/V2 device holds them: the head of every file
    /// but `ni` and `nm` ciphered under the key every V1 and V2 shares —
    /// the application's own cipher, not a stand-in for one.
    pub fn v1v2_ciphered_entries(entries: Vec<(String, Vec<u8>)>) -> Vec<(String, Vec<u8>)> {
        entries
            .into_iter()
            .map(|(name, mut bytes)| {
                let base = name.rsplit('/').next().unwrap_or(name.as_str());
                if base != "ni" && base != "nm" {
                    v1_v2_cipher_in_place(&mut bytes, &LUNII_V1_V2_GENERIC_KEY);
                }
                (name, bytes)
            })
            .collect()
    }

    /// `entries` as a device's cipher leaves them: the head of every file
    /// but the node index is no longer the file in the clear.
    pub fn scrambled(entries: Vec<(String, Vec<u8>)>) -> Vec<(String, Vec<u8>)> {
        entries
            .into_iter()
            .map(|(name, mut bytes)| {
                if !name.ends_with("ni") {
                    for (index, byte) in bytes.iter_mut().take(512).enumerate() {
                        *byte ^= 0xA5u8.wrapping_add(index as u8);
                    }
                }
                (name, bytes)
            })
            .collect()
    }

    pub fn write_zip(path: &Path, entries: &[(String, Vec<u8>)]) {
        let file = std::fs::File::create(path).expect("create zip");
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in entries {
            writer.start_file(name.clone(), options).expect("entry");
            writer.write_all(bytes).expect("bytes");
        }
        writer.finish().expect("finish zip");
    }

    /// Pack `entries` as a 7z archive — `solid`: one compression block for
    /// every entry, the way 7-Zip packs by default (an entry can then only
    /// be reached through the ones before it).
    pub fn write_7z(path: &Path, entries: &[(String, Vec<u8>)], solid: bool) {
        let mut writer = sevenz_rust2::ArchiveWriter::create(path).expect("create 7z");
        if solid {
            let (files, readers): (Vec<_>, Vec<_>) = entries
                .iter()
                .map(|(name, bytes)| {
                    (
                        sevenz_rust2::ArchiveEntry::new_file(name),
                        sevenz_rust2::SourceReader::new(std::io::Cursor::new(bytes.clone())),
                    )
                })
                .unzip();
            writer.push_archive_entries(files, readers).expect("push");
        } else {
            for (name, bytes) in entries {
                writer
                    .push_archive_entry(
                        sevenz_rust2::ArchiveEntry::new_file(name),
                        Some(std::io::Cursor::new(bytes.clone())),
                    )
                    .expect("push");
            }
        }
        writer.finish().expect("finish 7z");
    }

    /// Rewrite the size the zip at `path` DECLARES for its entry `name`:
    /// its directory then lies about what the entry inflates to.
    pub fn declare_size(path: &Path, name: &str, size: u32) {
        let mut bytes = std::fs::read(path).expect("read zip");
        // The entry's header in the central directory: its signature, the
        // declared size 24 bytes in, the name 46 bytes in.
        let at = (0..bytes.len() - 46 - name.len())
            .rev()
            .find(|&at| {
                bytes[at..at + 4] == *b"PK\x01\x02"
                    && bytes[at + 46..at + 46 + name.len()] == *name.as_bytes()
            })
            .expect("the entry in the directory");
        bytes[at + 24..at + 28].copy_from_slice(&size.to_le_bytes());
        std::fs::write(path, bytes).expect("write zip");
    }

    /// Every entry of the zip at `path`, by name.
    pub fn read_zip(path: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
        use std::io::Read;
        let mut archive =
            zip::ZipArchive::new(std::fs::File::open(path).expect("open")).expect("zip");
        let mut entries = std::collections::BTreeMap::new();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).expect("entry");
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).expect("read");
            entries.insert(entry.name().to_string(), bytes);
        }
        entries
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use crate::domain::device::{transcode_pack, StudioStoryPack};
    use crate::domain::import::FolderMediaKind;

    fn converted(picked: PickedArchive) -> ConvertedArchive {
        match picked {
            PickedArchive::Converted(converted) => converted,
            PickedArchive::Unreadable => panic!("unreadable"),
            PickedArchive::CipheredPack => panic!("ciphered"),
            PickedArchive::Documented => panic!("documented"),
        }
    }

    /// Write the documented archive of `archive` and read it back.
    fn documented(
        archive: &ConvertedArchive,
        source: &Path,
        dir: &Path,
    ) -> BTreeMap<String, Vec<u8>> {
        let destination = dir.join("documente.zip");
        let _ = std::fs::remove_file(&destination);
        archive
            .write_documented_archive(source, &destination, &|_, _| {})
            .expect("write the documented archive");
        read_zip(&destination)
    }

    /// The media of `entries`, sorted: what an archive holds besides its
    /// descriptor, whatever its names.
    fn media_bytes(entries: &BTreeMap<String, Vec<u8>>) -> Vec<Vec<u8>> {
        let mut media: Vec<Vec<u8>> = entries
            .iter()
            .filter(|(name, _)| name.starts_with("assets/"))
            .map(|(_, bytes)| bytes.clone())
            .collect();
        media.sort();
        media
    }

    fn sorted_media(pack: &PlainPack) -> Vec<Vec<u8>> {
        let mut media: Vec<Vec<u8>> = pack.media.iter().map(|(_, bytes)| bytes.clone()).collect();
        media.sort();
        media
    }

    #[test]
    fn a_pack_exported_in_the_clear_reads_as_the_documented_archive() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        let path = dir.path().join("Les Bestioles.29F4E954.plain.pk");
        write_zip(&path, &plain_export_entries(&pack, Some("Les Bestioles")));

        let archive = converted(open_picked_archive(&path));
        let descriptor: Value = serde_json::from_slice(&archive.story_json).expect("json");
        assert_eq!(descriptor["title"], "Les Bestioles");
        assert_eq!(descriptor["description"], "Un pack d'essai.");
        assert_eq!(descriptor["format"], "v1");
        let stages = descriptor["stageNodes"].as_array().expect("stages");
        assert_eq!(stages.len(), 6);
        // The entry stage is the pack; every other id is a well-formed UUID.
        assert_eq!(stages[0]["uuid"], PACK_UUID);
        assert_eq!(stages[0]["squareOne"], true);
        for stage in stages {
            let uuid = stage["uuid"].as_str().expect("uuid");
            assert!(is_canonical_pack_uuid(uuid), "{uuid}");
        }
        // Every referenced media is there, sniffed for what it is.
        let references = archive_referenced_media(&archive.story_json);
        assert_eq!(references.len(), 9);
        for (basename, kind) in &references {
            let expected = if basename.ends_with(".bmp") {
                FolderMediaKind::Image
            } else {
                FolderMediaKind::Audio
            };
            assert_eq!(*kind, expected, "{basename}");
            assert!(
                matches!(archive.probe(basename), MediaProbe::Usable { kind, .. } if kind == expected),
                "{basename}"
            );
        }

        // The documented archive: the descriptor, then the same media byte
        // for byte — and a graph that lays out as the very same pack.
        let entries = documented(&archive, &path, dir.path());
        assert_eq!(entries["story.json"], archive.story_json);
        assert_eq!(media_bytes(&entries), sorted_media(&pack));
        let read: StudioStoryPack = serde_json::from_slice(&entries["story.json"]).expect("pack");
        let again = transcode_pack(&read).expect("transcode");
        assert_eq!(
            again.ni, pack.ni,
            "the stages, their transitions, their controls"
        );
        assert_eq!(again.li, pack.li, "the option lists");
        assert_eq!((again.images.len(), again.audios.len()), (3, 6));
    }

    #[test]
    fn the_same_pack_in_a_7z_under_its_folder_reads_the_same() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        for solid in [true, false] {
            let path = dir.path().join(format!("pack-{solid}.7z"));
            // As a device stores it, in a folder that bears the pack's name
            // without its hyphens, in capitals.
            let folder = format!("{}/", PACK_UUID.replace('-', "").to_uppercase());
            write_7z(&path, &device_entries(&pack, &folder), solid);

            let archive = converted(open_picked_archive(&path));
            let descriptor: Value = serde_json::from_slice(&archive.story_json).expect("json");
            // The pack names itself by its folder, and carries no title.
            assert_eq!(descriptor["stageNodes"][0]["uuid"], PACK_UUID);
            assert!(descriptor.get("title").is_none(), "solid = {solid}");

            let entries = documented(&archive, &path, dir.path());
            assert_eq!(
                media_bytes(&entries),
                sorted_media(&pack),
                "solid = {solid}"
            );
            let read: StudioStoryPack =
                serde_json::from_slice(&entries["story.json"]).expect("pack");
            let again = transcode_pack(&read).expect("transcode");
            assert_eq!(again.ni, pack.ni, "solid = {solid}");
            assert_eq!(again.li, pack.li, "solid = {solid}");
        }
    }

    #[test]
    fn a_pack_with_its_descriptor_in_a_7z_reads_as_the_documented_archive() {
        let dir = tempfile::tempdir().expect("dir");
        let story_json = br#"{"format":"v1","version":1,"title":"En 7z",
            "stageNodes":[{"uuid":"s1","squareOne":true,"name":"Un","image":"cover.bmp","audio":"intro.mp3",
              "okTransition":null,"controlSettings":{}}],"actionNodes":[]}"#
            .to_vec();
        let entries = vec![
            // The descriptor is NOT the first entry: a solid archive is read
            // through, whatever its order.
            ("assets/intro.mp3".to_string(), device_sound(1)),
            ("cover.bmp".to_string(), device_picture(2)),
            ("story.json".to_string(), story_json.clone()),
            ("notes.txt".to_string(), b"rien a voir".to_vec()),
        ];
        let path = dir.path().join("pack.7z");
        write_7z(&path, &entries, true);

        let archive = converted(open_picked_archive(&path));
        assert_eq!(archive.story_json, story_json, "the descriptor verbatim");
        assert!(matches!(
            archive.probe("intro.mp3"),
            MediaProbe::Usable { .. }
        ));
        // A media at the root of the archive is found as the zip reader
        // finds it; one the archive does not hold is absent.
        assert!(matches!(
            archive.probe("cover.bmp"),
            MediaProbe::Usable { .. }
        ));
        assert_eq!(archive.probe("ailleurs.mp3"), MediaProbe::Absent);

        let documented = documented(&archive, &path, dir.path());
        assert_eq!(
            documented.keys().map(String::as_str).collect::<Vec<_>>(),
            vec!["assets/cover.bmp", "assets/intro.mp3", "story.json"],
            "the referenced media under assets/, nothing else"
        );
        assert_eq!(documented["assets/intro.mp3"], device_sound(1));
        assert_eq!(documented["assets/cover.bmp"], device_picture(2));
    }

    #[test]
    fn a_ciphered_device_pack_is_told_for_what_it_is_in_either_container() {
        let dir = tempfile::tempdir().expect("dir");
        let ciphered = scrambled(device_entries(&menu_pack(), &format!("{PACK_UUID}/")));
        let zip_path = dir.path().join("pack.zip");
        write_zip(&zip_path, &ciphered);
        assert!(matches!(
            open_picked_archive(&zip_path),
            PickedArchive::CipheredPack
        ));
        let sevenz_path = dir.path().join("pack.7z");
        write_7z(&sevenz_path, &ciphered, true);
        assert!(matches!(
            open_picked_archive(&sevenz_path),
            PickedArchive::CipheredPack
        ));
    }

    /// `pack` with the sound count of its node index header set to
    /// `audios` — what the header declares, not what the pack holds.
    fn declaring_sounds(pack: &PlainPack, audios: u32) -> PlainPack {
        let mut ni = pack.ni.clone();
        ni[20..24].copy_from_slice(&audios.to_le_bytes());
        PlainPack {
            ni,
            li: pack.li.clone(),
            ri: pack.ri.clone(),
            si: pack.si.clone(),
            media: pack.media.clone(),
        }
    }

    #[test]
    fn a_pack_that_declares_fewer_sounds_than_it_plays_is_read_clear_or_under_the_shared_key() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        // The node index declares five sounds; the table lists six and the
        // last story plays the sixth — a count no device reads.
        let shy = declaring_sounds(&pack, 5);
        let clear = device_entries(&shy, &format!("{PACK_UUID}/"));
        let ciphered = v1v2_ciphered_entries(clear.clone());
        for (name, entries) in [("clear", &clear), ("v1v2", &ciphered)] {
            let path = dir.path().join(format!("shy-{name}.7z"));
            write_7z(&path, entries, true);
            let archive = converted(open_picked_archive(&path));
            // Every sound is there, the sixth included…
            let written = documented(&archive, &path, dir.path());
            assert_eq!(media_bytes(&written), sorted_media(&pack), "{name}");
            // …and the graph is the pack's: laid out again, it gives the
            // node index with the count it should have declared (the
            // media take other names on the way, as in every conversion).
            let read: StudioStoryPack =
                serde_json::from_slice(&written["story.json"]).expect("pack");
            let again = transcode_pack(&read).expect("transcode");
            assert_eq!(again.ni, pack.ni, "{name}");
            assert_ne!(again.ni, shy.ni, "{name}");
            assert_eq!(again.li, pack.li, "{name}");
            assert_eq!(again.audios.len(), 6, "{name}");
        }
    }

    #[test]
    fn a_pack_the_shared_key_opens_but_whose_index_does_not_hold_is_unreadable_not_ciphered() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        // An option list that names a stage the pack does not have.
        let mut li = pack.li.clone();
        li[..4].copy_from_slice(&99i32.to_le_bytes());
        let broken = PlainPack {
            ni: pack.ni.clone(),
            li,
            ri: pack.ri.clone(),
            si: pack.si.clone(),
            media: pack.media.clone(),
        };
        let clear = device_entries(&broken, &format!("{PACK_UUID}/"));
        let clear_path = dir.path().join("broken.zip");
        write_zip(&clear_path, &clear);
        assert!(matches!(
            open_picked_archive(&clear_path),
            PickedArchive::Unreadable
        ));
        // The same pack as a V1/V2 device stores it: the shared key opens
        // its tables, so the trouble is not a cipher — and is not called one.
        let ciphered_path = dir.path().join("broken.v1v2.zip");
        write_zip(&ciphered_path, &v1v2_ciphered_entries(clear));
        assert!(matches!(
            open_picked_archive(&ciphered_path),
            PickedArchive::Unreadable
        ));
        // A pack no key of Rustory opens is still told ciphered.
        let unknown_path = dir.path().join("unknown.zip");
        write_zip(
            &unknown_path,
            &scrambled(device_entries(&pack, &format!("{PACK_UUID}/"))),
        );
        assert!(matches!(
            open_picked_archive(&unknown_path),
            PickedArchive::CipheredPack
        ));
    }

    #[test]
    fn a_pack_ciphered_under_the_key_every_v1_v2_shares_reads_as_the_clear_pack() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        // As a V1/V2 device stores it: the tables and the media ciphered
        // under the shared key, `ni` in the clear — under the folder that
        // bears the pack's name with its hyphens.
        let ciphered = v1v2_ciphered_entries(device_entries(&pack, &format!("{PACK_UUID}/")));
        let zip_path = dir.path().join("brigade.v1v2.zip");
        write_zip(&zip_path, &ciphered);
        for solid in [true, false] {
            let sevenz_path = dir.path().join(format!("brigade-{solid}.v1v2.7z"));
            write_7z(&sevenz_path, &ciphered, solid);
            for path in [&zip_path, &sevenz_path] {
                let archive = converted(open_picked_archive(path));
                let descriptor: Value = serde_json::from_slice(&archive.story_json).expect("json");
                // The pack names itself by its folder, and carries no title.
                assert_eq!(descriptor["stageNodes"][0]["uuid"], PACK_UUID);
                assert!(descriptor.get("title").is_none());
                // The deciphered pack is the clear pack: every referenced
                // media is what the clear pack says it is.
                for (basename, _kind) in archive_referenced_media(&archive.story_json) {
                    assert!(
                        matches!(archive.probe(&basename), MediaProbe::Usable { .. }),
                        "{basename} in {}",
                        path.display()
                    );
                }
                // The documented archive: the media byte for byte as the
                // clear pack holds them — heads deciphered, tails untouched
                // — and a graph that lays out as the very same pack.
                let entries = documented(&archive, path, dir.path());
                assert_eq!(media_bytes(&entries), sorted_media(&pack));
                let read: StudioStoryPack =
                    serde_json::from_slice(&entries["story.json"]).expect("pack");
                let again = transcode_pack(&read).expect("transcode");
                assert_eq!(again.ni, pack.ni);
                assert_eq!(again.li, pack.li);
            }
        }
    }

    #[test]
    fn a_zip_carrying_its_descriptor_is_left_to_its_own_reader() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("pack.zip");
        let mut entries = device_entries(&menu_pack(), "");
        entries.push(("story.json".to_string(), b"{}".to_vec()));
        write_zip(&path, &entries);
        assert!(matches!(
            open_picked_archive(&path),
            PickedArchive::Documented
        ));
    }

    #[test]
    fn an_archive_that_holds_no_pack_or_more_than_one_is_unreadable() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        let unreadable = |path: &Path| {
            assert!(matches!(
                open_picked_archive(path),
                PickedArchive::Unreadable
            ))
        };

        // Not an archive at all, under either name.
        for name in ["texte.zip", "texte.7z"] {
            let path = dir.path().join(name);
            std::fs::write(&path, b"du texte quelconque").expect("write");
            unreadable(&path);
        }
        // An archive without a pack.
        let empty = dir.path().join("photos.7z");
        write_7z(
            &empty,
            &[("photo.bmp".to_string(), device_picture(1))],
            false,
        );
        unreadable(&empty);
        // A pack missing one of its index files.
        let partial: Vec<_> = device_entries(&pack, "")
            .into_iter()
            .filter(|(name, _)| name != "si")
            .collect();
        let missing = dir.path().join("incomplet.zip");
        write_zip(&missing, &partial);
        unreadable(&missing);
        // Two packs: not one story.
        let mut two = device_entries(&pack, "un/");
        two.extend(device_entries(&pack, "deux/"));
        let several = dir.path().join("deux-packs.zip");
        write_zip(&several, &two);
        unreadable(&several);
        // A pack buried deeper than one folder is not looked for.
        let deep = dir.path().join("profond.zip");
        write_zip(&deep, &device_entries(&pack, "a/b/"));
        unreadable(&deep);
        // A file that is not there.
        unreadable(&dir.path().join("absent.7z"));
    }

    #[test]
    fn a_media_is_found_whatever_the_case_of_its_name_and_missed_when_it_is_gone() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        let entries: Vec<_> = device_entries(&pack, "")
            .into_iter()
            // One sound is gone; the others are named in lowercase, as a
            // volume that does not keep the case may hand them back.
            .filter(|(name, _)| name != "sf/000/BBBB0006")
            .map(|(name, bytes)| {
                if name.starts_with("sf/") || name.starts_with("rf/") {
                    (name.to_lowercase(), bytes)
                } else {
                    (name, bytes)
                }
            })
            .collect();
        let path = dir.path().join("pack.zip");
        write_zip(&path, &entries);

        let archive = converted(open_picked_archive(&path));
        let probes: Vec<MediaProbe> = archive_referenced_media(&archive.story_json)
            .iter()
            .map(|(basename, _)| archive.probe(basename))
            .collect();
        assert_eq!(probes.len(), 9);
        assert_eq!(
            probes.iter().filter(|p| **p == MediaProbe::Absent).count(),
            1
        );
        assert_eq!(
            probes
                .iter()
                .filter(|p| matches!(p, MediaProbe::Usable { .. }))
                .count(),
            8
        );
        // The documented archive carries what is there.
        let documented = documented(&archive, &path, dir.path());
        assert_eq!(media_bytes(&documented).len(), 8);
    }

    #[test]
    fn a_pack_that_names_itself_nowhere_is_filed_under_an_identity_of_its_own() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        let path = dir.path().join("sans-nom.zip");
        write_zip(&path, &device_entries(&pack, "mon-pack/"));
        let first: Value =
            serde_json::from_slice(&converted(open_picked_archive(&path)).story_json)
                .expect("json");
        let uuid = first["stageNodes"][0]["uuid"]
            .as_str()
            .expect("uuid")
            .to_string();
        assert!(is_canonical_pack_uuid(&uuid));
        assert_ne!(uuid, PACK_UUID);
        // The same pack, picked again: the same identity.
        let other = dir.path().join("copie.7z");
        write_7z(&other, &device_entries(&pack, ""), true);
        let second: Value =
            serde_json::from_slice(&converted(open_picked_archive(&other)).story_json)
                .expect("json");
        assert_eq!(second["stageNodes"][0]["uuid"], uuid.as_str());
    }

    #[test]
    fn a_media_that_is_neither_a_picture_nor_a_sound_is_left_out_of_the_documented_archive() {
        let dir = tempfile::tempdir().expect("dir");
        let pack = menu_pack();
        let entries: Vec<_> = device_entries(&pack, "")
            .into_iter()
            .map(|(name, bytes)| {
                if name == "rf/000/AAAA0002" {
                    (name, b"ceci n'est ni une image ni un son".to_vec())
                } else {
                    (name, bytes)
                }
            })
            .collect();
        let path = dir.path().join("pack.7z");
        write_7z(&path, &entries, true);

        let archive = converted(open_picked_archive(&path));
        let probes: Vec<MediaProbe> = archive_referenced_media(&archive.story_json)
            .iter()
            .map(|(basename, _)| archive.probe(basename))
            .collect();
        assert_eq!(
            probes
                .iter()
                .filter(|p| **p == MediaProbe::Unusable)
                .count(),
            1
        );
        // What the analysis leaves out is not written: the documented
        // archive holds the eight media it retains, and only them.
        let documented = documented(&archive, &path, dir.path());
        let media = media_bytes(&documented);
        assert_eq!(media.len(), 8);
        assert!(media.iter().all(|bytes| !bytes.starts_with(b"ceci")));
    }

    #[test]
    fn a_media_that_is_not_the_size_its_archive_declares_fails_the_write() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("menteur.zip");
        write_zip(&path, &device_entries(&menu_pack(), ""));
        // The directory of the zip declares one sound shorter than what it
        // inflates to.
        declare_size(&path, "sf/000/BBBB0001", 600);

        // The look takes the declared size for what it is…
        let archive = converted(open_picked_archive(&path));
        let declared = archive
            .media
            .values()
            .find(|entry| entry.entry_name == "sf/000/BBBB0001")
            .expect("the sound");
        assert_eq!(declared.byte_size, 600);
        // …and the write holds the media to it: the archive is refused, not
        // written with more than what was judged.
        let destination = dir.path().join("documente.zip");
        archive
            .write_documented_archive(&path, &destination, &|_, _| {})
            .expect_err("refused");
    }

    #[test]
    fn the_control_files_one_look_keeps_are_bounded_together() {
        let mut capture = Capture::default();
        let index = vec![0u8; MAX_PACK_INDEX_FILE_BYTES as usize];
        // Eight node indices at their own bound, each under its folder,
        // fill what one look keeps…
        for folder in 0..8 {
            capture
                .entry(
                    &format!("pack-{folder}/ni"),
                    index.len() as u64,
                    &mut index.as_slice(),
                )
                .expect("entry");
        }
        assert!(!capture.control_file_oversize);
        assert_eq!(capture.whole_bytes, MAX_CONTROL_FILES_TOTAL_BYTES);
        // …an empty file still fits; one more byte does not, and nothing
        // of the archive is kept.
        let empty: &[u8] = &[];
        capture.entry("pack-8/nm", 0, &mut &*empty).expect("entry");
        assert!(!capture.control_file_oversize);
        let one: &[u8] = &[0];
        capture.entry("pack-9/nm", 1, &mut &*one).expect("entry");
        assert!(capture.control_file_oversize);
        assert!(capture.whole.is_empty());
        assert!(matches!(
            capture.resolve(Container::Zip),
            PickedArchive::Unreadable
        ));
    }

    #[test]
    fn a_7z_declaring_more_than_its_ceiling_is_not_decompressed() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("lourd.7z");
        let entries: Vec<(String, Vec<u8>)> = (0..3)
            .map(|index| (format!("fichier-{index}"), vec![0u8; 1024]))
            .collect();
        write_7z(&path, &entries, true);
        let visited = std::cell::Cell::new(0u32);
        let mut count = |_: &str, _: u64, _: &mut dyn Read| {
            visited.set(visited.get() + 1);
            Ok(())
        };

        // 3 KiB declared: read under a ceiling that holds them…
        visit_entries_within(&path, Container::SevenZ, 3 * 1024, &mut count).expect("read");
        assert_eq!(visited.get(), 3);
        // …refused, before any entry is reached, one byte under.
        visited.set(0);
        visit_entries_within(&path, Container::SevenZ, 3 * 1024 - 1, &mut count)
            .expect_err("refused");
        assert_eq!(visited.get(), 0);
    }

    #[test]
    fn an_entry_name_is_a_path_inside_the_archive_or_nothing() {
        assert_eq!(
            entry_path("rf\\000\\AAAA0001").as_deref(),
            Some("rf/000/AAAA0001")
        );
        assert_eq!(entry_path("./ni").as_deref(), Some("ni"));
        assert_eq!(entry_path("/ni").as_deref(), Some("ni"));
        assert_eq!(entry_path("../ni"), None);
        assert_eq!(entry_path("a/../../ni"), None);
        assert_eq!(entry_path(""), None);
    }

    #[test]
    fn a_pack_identity_is_read_with_or_without_its_hyphens() {
        assert_eq!(pack_uuid_of(PACK_UUID).as_deref(), Some(PACK_UUID));
        assert_eq!(
            pack_uuid_of("01A06ED9204077C19E03B8F429F4E954").as_deref(),
            Some(PACK_UUID)
        );
        assert_eq!(pack_uuid_of("mon-pack"), None);
        assert_eq!(pack_uuid_of("29F4E954"), None);
    }
}
