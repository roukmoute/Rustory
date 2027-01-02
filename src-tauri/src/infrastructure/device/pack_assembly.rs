//! Assemble the complete on-device file set of a Lunii pack
//! (`.content/<SHORTID>/…`) from a transcoded pack + the device `.md` —
//! per GENERATION:
//!
//! - **V3** ([`V3PackAssembler`], [`assemble_v3_pack`]): AES-128-CBC under
//!   the target device's own content key + IV from the `.md` — the first 512
//!   bytes for files of at least 512 bytes; a SHORTER file is zero-padded to
//!   the next AES-block multiple and ciphered over its whole length (see
//!   [`pad_short_ciphered_file`]); the forged `bt` (32 bytes) carries the
//!   device's SNU-derived story key/IV.
//! - **V1/V2** ([`V1V2PackAssembler`], [`assemble_v1v2_pack`]): XXTEA under
//!   the ONE key every V1 and V2 shares ([`cipher_v1v2`](super::cipher_v1v2))
//!   — the first `min(512, len)` bytes, rounded down to the no-padding
//!   contract and NEVER length-changed (no padding at all); the forged `bt`
//!   (the ciphered `ri` head, re-ciphered under the per-device key from the
//!   `.md`) is what the device checks instead of story keys.
//! - **FLAM** ([`FlamPackAssembler`]): a pack SENT to the FLAM rides the
//!   V3 regime under the FLAM's own key — the story key/IV of its `.mdf`,
//!   word-swapped exactly as the LUNII import regime does at cipher time —
//!   and the layout the FLAM's library expects instead: the 32-byte `key`
//!   file RAW (never ciphered; on fw 2+ it is SNU-derived, on fw 1 it is
//!   the device's own), no `bt`, plus the FLAM-only cleartext files `info`
//!   (the title + author, ASCII-transliterated) and `img/thumbnail.lif`
//!   (the source's `thumbnail.png`, LIF-encoded).
//!
//! Both combine the pure [`transcode_pack`] (binary index files) with the
//! generation's cipher plus the asset copy and the forged `bt`, producing
//! the exact bytes the device expects. PURE: they return `(relative path,
//! bytes)` pairs; the on-volume write (staging + atomic promotion + the
//! index append) is a separate infrastructure step that consumes this.
//!
//! One pack at once or file by file (the `*PackAssembler`s): a send
//! assembles each media as soon as it is ready, so it can look at what the
//! device already holds before it reads the next one. Both give the very
//! same files. Cleartext on device: `ni`, `nm` (and on the FLAM: `key`,
//! `info`, `img/thumbnail.lif`). Ciphered on every family: `li`, `ri`,
//! `si`, and every `rf/000/*` / `sf/000/*` asset. Validated byte-for-byte
//! against real devices by `assembles_a_real_pack_matching_the_device`
//! (V3), `assembles_a_real_v1v2_pack_matching_the_device` (V1/V2) and
//! `assembles_a_real_flam_pack_matching_the_reference` (FLAM) — every
//! produced file equals what the reference tooling writes.

use crate::domain::device::pack_transcode::TranscodedPack;

use super::cipher::{
    parse_flam_mdf, reverse_bytes_per_u32, v3_cipher_in_place, v3_forge_bt, v3_story_key_iv,
    V3_CIPHER_REGION,
};
use super::cipher_v1v2::{v1_v2_cipher_in_place, v1_v2_device_key, LUNII_V1_V2_GENERIC_KEY};
use super::lif::encode_flam_thumbnail_lif;

/// One file of an assembled pack, path relative to `.content/<SHORTID>/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssembledFile {
    pub rel_path: String,
    pub bytes: Vec<u8>,
}

/// Why a pack could not be assembled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssembleError {
    /// The device `.md` is not readable for the assembler's generation:
    /// a V3 one that is not a readable v7 metadata (no key/IV/SNU), a
    /// V1/V2 one without the 512-byte layout (no per-device key block).
    UnreadableDeviceMetadata,
    /// An asset referenced by the pack has no bytes from the resolver.
    MissingAsset(String),
}

/// The two kinds of media a pack carries, each in a folder of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum V3MediaKind {
    Image,
    Audio,
}

impl V3MediaKind {
    /// The folder of the pack that holds the media of this kind.
    const fn dir(self) -> &'static str {
        match self {
            Self::Image => "rf",
            Self::Audio => "sf",
        }
    }
}

/// Where the media `device_name` of kind `kind` lives in the pack folder:
/// `rf/000/<name>` for a picture, `sf/000/<name>` for a sound.
pub fn v3_media_rel_path(kind: V3MediaKind, device_name: &str) -> String {
    format!("{}/000/{device_name}", kind.dir())
}

/// Assembles the files of a pack for ONE device: it holds what the device's
/// `.md` gives — the content key and IV every ciphered file takes, and the
/// forged `bt`.
pub struct V3PackAssembler {
    key: [u8; 16],
    iv: [u8; 16],
    bt: [u8; 32],
}

impl V3PackAssembler {
    /// The assembler for the device whose `.md` is `md`. Refused when the
    /// `.md` is not a readable v7 metadata (no key/IV/SNU).
    pub fn for_device(md: &[u8]) -> Result<Self, AssembleError> {
        let (key, iv) = v3_story_key_iv(md).ok_or(AssembleError::UnreadableDeviceMetadata)?;
        let bt = v3_forge_bt(md).ok_or(AssembleError::UnreadableDeviceMetadata)?;
        Ok(Self { key, iv, bt })
    }

    /// The files of the pack that are NOT media: `ni`, `bt`, `nm` when the
    /// pack has a night mode, then the ciphered `li`, `ri`, `si`. They need
    /// no media, and they say everything of a pack but the bytes of its
    /// media: its graph, the device it plays on, the name of every media.
    pub fn index_files(&self, transcoded: &TranscodedPack) -> Vec<AssembledFile> {
        let mut files = Vec::new();

        // Cleartext index + markers.
        files.push(AssembledFile {
            rel_path: "ni".to_string(),
            bytes: transcoded.ni.clone(),
        });
        files.push(AssembledFile {
            rel_path: "bt".to_string(),
            bytes: self.bt.to_vec(),
        });
        if transcoded.night_mode {
            files.push(AssembledFile {
                rel_path: NIGHT_MODE_MARKER.to_string(),
                bytes: Vec::new(),
            });
        }

        // Ciphered index files (first 512 bytes).
        for (name, plain) in [
            ("li", &transcoded.li),
            ("ri", &transcoded.ri),
            ("si", &transcoded.si),
        ] {
            let mut bytes = plain.clone();
            pad_short_ciphered_file(&mut bytes);
            v3_cipher_in_place(&mut bytes, &self.key, &self.iv);
            files.push(AssembledFile {
                rel_path: name.to_string(),
                bytes,
            });
        }
        files
    }

    /// The file of ONE media: its DEVICE-FORMAT `bytes`, ciphered per the
    /// module-doc regime, under the device name the transcoder gave it — the
    /// one its `ri` / `si` entry carries, and no other media's.
    pub fn media_file(
        &self,
        kind: V3MediaKind,
        device_name: &str,
        mut bytes: Vec<u8>,
    ) -> AssembledFile {
        pad_short_ciphered_file(&mut bytes);
        v3_cipher_in_place(&mut bytes, &self.key, &self.iv);
        AssembledFile {
            rel_path: v3_media_rel_path(kind, device_name),
            bytes,
        }
    }
}

/// Assembles the files of a pack for ONE V1/V2 device: it holds what the
/// device's `.md` gives — the per-DEVICE key every `bt` it receives is
/// wrapped with. The content itself takes the key EVERY V1 and V2 shares
/// (the "generic key" — the device never distinguishes them there), so
/// nothing else of the device is needed to cipher a pack for it.
pub struct V1V2PackAssembler {
    device_key: [u8; 16],
}

impl V1V2PackAssembler {
    /// The assembler for the device whose `.md` is `md`. Refused when the
    /// `.md` does not carry the 512-byte V1/V2 layout (no per-device key).
    pub fn for_device(md: &[u8]) -> Result<Self, AssembleError> {
        let device_key = v1_v2_device_key(md).ok_or(AssembleError::UnreadableDeviceMetadata)?;
        Ok(Self { device_key })
    }

    /// The files of the pack that are NOT media: `ni`, `bt`, `nm` when the
    /// pack has a night mode, then the ciphered `li`, `ri`, `si`. The V1/V2
    /// regime: the head of every content file — `min(512, len)`, rounded
    /// down to the no-padding contract — ciphered under the generic key,
    /// with NO padding (the file's length never changes). `bt` is built
    /// from the ALREADY-ciphered `ri` and the per-device key — the device's
    /// own invariant, which it re-checks on every pack it receives
    /// (`decipher(bt, device_key) == ri[0..64]`).
    pub fn index_files(&self, transcoded: &TranscodedPack) -> Vec<AssembledFile> {
        // Ciphered index files (head region, generic key, no padding).
        let mut li = transcoded.li.clone();
        let mut ri = transcoded.ri.clone();
        let mut si = transcoded.si.clone();
        for file in [&mut li, &mut ri, &mut si] {
            v1_v2_cipher_in_place(file, &LUNII_V1_V2_GENERIC_KEY);
        }

        let mut files = Vec::new();
        // Cleartext index + markers.
        files.push(AssembledFile {
            rel_path: "ni".to_string(),
            bytes: transcoded.ni.clone(),
        });
        files.push(AssembledFile {
            rel_path: "bt".to_string(),
            bytes: v1_v2_bt(&ri, &self.device_key),
        });
        if transcoded.night_mode {
            files.push(AssembledFile {
                rel_path: NIGHT_MODE_MARKER.to_string(),
                bytes: Vec::new(),
            });
        }
        files.push(AssembledFile {
            rel_path: "li".to_string(),
            bytes: li,
        });
        files.push(AssembledFile {
            rel_path: "ri".to_string(),
            bytes: ri,
        });
        files.push(AssembledFile {
            rel_path: "si".to_string(),
            bytes: si,
        });
        files
    }

    /// The file of ONE media: its DEVICE-FORMAT `bytes`, with the V1/V2
    /// head region ciphered under the generic key — no padding, the length
    /// the transcoder gave it is the length on the device — under the
    /// device name the transcoder gave it (the one its `ri` / `si` entry
    /// carries, and no other media's).
    pub fn media_file(
        &self,
        kind: V3MediaKind,
        device_name: &str,
        mut bytes: Vec<u8>,
    ) -> AssembledFile {
        v1_v2_cipher_in_place(&mut bytes, &LUNII_V1_V2_GENERIC_KEY);
        AssembledFile {
            rel_path: v3_media_rel_path(kind, device_name),
            bytes,
        }
    }
}

/// The identity a sent pack may carry ONTO the device: its title and
/// author (the FLAM `info` file) and its cover (the FLAM
/// `img/thumbnail.lif`). V3 and V1/V2 packs carry neither — their
/// assemblers ignore it.
#[derive(Debug, Clone, Default)]
pub struct PackIdentity {
    /// The story title, as the send names it: the archive's own
    /// `story.json` title, ridden onto by the LIBRARY's name for a
    /// library story that has one (an import without a title ships none,
    /// and a renamed story ships the old one — the device must show the
    /// name the library shows).
    pub title: Option<String>,
    /// The story author, as the source names it (rarely declared).
    pub author: Option<String>,
    /// The raw PNG bytes of the cover: the source's `thumbnail.png` when
    /// it has one, else the entry stage's own picture (the send resolves
    /// the fallback — an import without a `thumbnail.png` would otherwise
    /// ship a story the FLAM shows as a "No data" tile).
    pub thumbnail: Option<Vec<u8>>,
}

/// The FLAM `info` title when the pack declares none: the exact text
/// Lunii.QT writes for a third-party story its database lookup misses
/// (`STORY_UNKNOWN`, `pkg/api/stories.py`).
pub const FLAM_INFO_UNKNOWN_TITLE: &str = "Unknown story (maybe a User created story)...";
/// The FLAM `info` author line when the pack declares no author
/// (`AUTHOR_NOT_FOUND`, `pkg/api/stories.py`).
pub const FLAM_INFO_NO_AUTHOR: &str = "No authors.";

/// The FLAM `info` file: `unidecode(title)\n` TWICE, then `"0\n"`, then
/// `unidecode(title)\n`, then `unidecode(author)` — no trailing newline
/// (the exact byte layout of Lunii.QT's `__write_info`). An empty title
/// takes the [`FLAM_INFO_UNKNOWN_TITLE`] text, an empty author the
/// [`FLAM_INFO_NO_AUTHOR`] one; the device library shows these lines.
fn flam_info_bytes(title: Option<&str>, author: Option<&str>) -> Vec<u8> {
    let title = title.map(str::trim).filter(|t| !t.is_empty());
    let name = unidecode::unidecode(title.unwrap_or(FLAM_INFO_UNKNOWN_TITLE));
    let author = author.map(str::trim).filter(|a| !a.is_empty());
    let author = unidecode::unidecode(author.unwrap_or(FLAM_INFO_NO_AUTHOR));
    format!("{name}\n{name}\n0\n{name}\n{author}").into_bytes()
}

/// Assembles the files of a pack for ONE FLAM: it holds what the device's
/// `.mdf` gives — the story key and IV WORD-SWAPPED (the LUNII import
/// regime, which the send of an archive uses, swaps both at cipher time on
/// every firmware cohort) and the 32-byte `key` file to write RAW.
pub struct FlamPackAssembler {
    key: [u8; 16],
    iv: [u8; 16],
    keyfile: [u8; 32],
}

impl FlamPackAssembler {
    /// The assembler for the device whose `.mdf` is `mdf`. Refused when the
    /// `.mdf` is not a parseable FLAM metadata (no firmware block, no
    /// 7-byte SNU, or too short to carry the key fields).
    pub fn for_device(mdf: &[u8]) -> Result<Self, AssembleError> {
        let mdf = parse_flam_mdf(mdf).ok_or(AssembleError::UnreadableDeviceMetadata)?;
        let key = reverse_bytes_per_u32(&mdf.story_key)
            .try_into()
            .expect("16 bytes in, 16 out");
        let iv = reverse_bytes_per_u32(&mdf.story_iv)
            .try_into()
            .expect("16 bytes in, 16 out");
        Ok(Self {
            key,
            iv,
            keyfile: mdf.keyfile,
        })
    }

    /// The files of the pack that are NOT media: the cleartext `ni`, the
    /// RAW 32-byte `key`, `nm` when the pack has a night mode, the ciphered
    /// `li` / `ri` / `si` (the V3 512-region regime under the FLAM's own
    /// word-swapped key/IV — the FLAM import regime IS the V3 regime), then
    /// the FLAM-only cleartext files: `info` (the title + author) and
    /// `img/thumbnail.lif` when the source offers a thumbnail that decodes
    /// (a broken OPTIONAL thumbnail is skipped — it never blocks a send).
    pub fn index_files(
        &self,
        transcoded: &TranscodedPack,
        identity: &PackIdentity,
    ) -> Vec<AssembledFile> {
        let mut files = Vec::new();

        // Cleartext index + the RAW authorization file.
        files.push(AssembledFile {
            rel_path: "ni".to_string(),
            bytes: transcoded.ni.clone(),
        });
        files.push(AssembledFile {
            rel_path: "key".to_string(),
            bytes: self.keyfile.to_vec(),
        });
        if transcoded.night_mode {
            files.push(AssembledFile {
                rel_path: NIGHT_MODE_MARKER.to_string(),
                bytes: Vec::new(),
            });
        }

        // Ciphered index files (first 512 bytes, the FLAM's own key/IV).
        for (name, plain) in [
            ("li", &transcoded.li),
            ("ri", &transcoded.ri),
            ("si", &transcoded.si),
        ] {
            let mut bytes = plain.clone();
            pad_short_ciphered_file(&mut bytes);
            v3_cipher_in_place(&mut bytes, &self.key, &self.iv);
            files.push(AssembledFile {
                rel_path: name.to_string(),
                bytes,
            });
        }

        // The FLAM-only cleartext files.
        files.push(AssembledFile {
            rel_path: "info".to_string(),
            bytes: flam_info_bytes(identity.title.as_deref(), identity.author.as_deref()),
        });
        if let Some(png) = &identity.thumbnail {
            if let Ok(lif) = encode_flam_thumbnail_lif(png) {
                files.push(AssembledFile {
                    rel_path: "img/thumbnail.lif".to_string(),
                    bytes: lif,
                });
            }
        }
        files
    }

    /// The file of ONE media: its DEVICE-FORMAT `bytes`, ciphered per the
    /// V3 regime under the FLAM's own key/IV, under the device name the
    /// transcoder gave it — the one its `ri` / `si` entry carries, and no
    /// other media's (the FLAM import names them exactly that way: the
    /// last 8 stem chars uppercased, under `rf/000` / `sf/000`).
    pub fn media_file(
        &self,
        kind: V3MediaKind,
        device_name: &str,
        mut bytes: Vec<u8>,
    ) -> AssembledFile {
        pad_short_ciphered_file(&mut bytes);
        v3_cipher_in_place(&mut bytes, &self.key, &self.iv);
        AssembledFile {
            rel_path: v3_media_rel_path(kind, device_name),
            bytes,
        }
    }
}

/// The `bt` authorization file of a V1/V2 pack: the head of the
/// ALREADY-ciphered `ri`, re-ciphered under the per-device key. The device
/// checks `decipher(bt, device_key) == ri[0..64]` on every pack (Lunii.QT
/// `__story_check_v2bt`); the head is the whole `ri` when it is under 64
/// bytes (a file under the no-padding contract is left as is, and the
/// check compares what is there).
fn v1_v2_bt(enc_ri: &[u8], device_key: &[u8; 16]) -> Vec<u8> {
    let mut head = enc_ri[..enc_ri.len().min(64)].to_vec();
    v1_v2_cipher_in_place(&mut head, device_key);
    head
}

/// The empty file whose presence in a pack folder tells the device the pack
/// has a night mode.
pub const NIGHT_MODE_MARKER: &str = "nm";

/// Assemble every file of `.content/<SHORTID>/` for a V3 device whose `.md` is
/// `md`. `resolve_asset(source_ref)` returns DEVICE-FORMAT bytes of an asset
/// (BMP-4bit-RLE4-320x240 / bare MP3 — the send layer normalizes them via
/// `asset_convert` before handing the resolver over); they are copied as-is,
/// then ciphered per the module-doc regime. Every returned file has a path
/// of its own: an asset is written under the device name the transcoder
/// gave it, which no other asset of its kind bears.
///
/// The caller writes each returned file under the pack folder, then appends the
/// pack UUID to the device `.pi` (files first, index second — the writer's
/// existing discipline).
pub fn assemble_v3_pack(
    transcoded: &TranscodedPack,
    md: &[u8],
    resolve_asset: &dyn Fn(&str) -> Option<Vec<u8>>,
) -> Result<Vec<AssembledFile>, AssembleError> {
    let assembler = V3PackAssembler::for_device(md)?;
    let mut files = assembler.index_files(transcoded);

    // Ciphered assets, each under its device name in rf/000 (images) and
    // sf/000 (audio), in index order.
    for (kind, assets) in [
        (V3MediaKind::Image, &transcoded.images),
        (V3MediaKind::Audio, &transcoded.audios),
    ] {
        for asset in assets {
            let bytes = resolve_asset(&asset.source_ref)
                .ok_or_else(|| AssembleError::MissingAsset(asset.source_ref.clone()))?;
            files.push(assembler.media_file(kind, &asset.device_name, bytes));
        }
    }

    Ok(files)
}

/// Assemble every file of `.content/<SHORTID>/` for a V1/V2 device whose
/// `.md` is `md` — the V1/V2 regime of the module docs: the shared XXTEA
/// key on every content head, no padding, the per-device key only on the
/// forged `bt`. `resolve_asset(source_ref)` returns DEVICE-FORMAT bytes of
/// an asset (BMP-4bit-RLE4-320x240 / bare MP3 — the send layer normalizes
/// them via `asset_convert` before handing the resolver over); they are
/// copied as-is, then ciphered per that regime. Every returned file has a
/// path of its own: an asset is written under the device name the
/// transcoder gave it, which no other asset of its kind bears.
///
/// The caller writes each returned file under the pack folder, then appends
/// the pack UUID to the device `.pi` (files first, index second — the
/// writer's existing discipline, generation-agnostic).
pub fn assemble_v1v2_pack(
    transcoded: &TranscodedPack,
    md: &[u8],
    resolve_asset: &dyn Fn(&str) -> Option<Vec<u8>>,
) -> Result<Vec<AssembledFile>, AssembleError> {
    let assembler = V1V2PackAssembler::for_device(md)?;
    let mut files = assembler.index_files(transcoded);

    // Ciphered assets, each under its device name in rf/000 (images) and
    // sf/000 (audio), in index order.
    for (kind, assets) in [
        (V3MediaKind::Image, &transcoded.images),
        (V3MediaKind::Audio, &transcoded.audios),
    ] {
        for asset in assets {
            let bytes = resolve_asset(&asset.source_ref)
                .ok_or_else(|| AssembleError::MissingAsset(asset.source_ref.clone()))?;
            files.push(assembler.media_file(kind, &asset.device_name, bytes));
        }
    }

    Ok(files)
}

/// Zero-pad a TO-CIPHER file shorter than the 512-byte cipher region up to the
/// next AES-block multiple, so the WHOLE file gets ciphered.
///
/// The device deciphers whole blocks: a sub-512 file whose length is not a
/// 16-multiple would otherwise keep a CLEARTEXT tail that the device
/// "deciphers" into garbage — its last index entries turn to nonsense and the
/// story dies with an opaque "Error SD Card" the moment one is used. This is
/// exactly what Lunii.QT produces (proven byte-for-byte on a real pack: `li`
/// 68→80, `ri` 108→112, `si` 216→224, zero-padded, fully ciphered — our
/// padded-and-ciphered bytes reproduce its files EXACTLY). Trailing zeros are
/// invisible to the reader: `ni` carries the authoritative entry counts. Files
/// of 512 bytes or more keep the proven first-512-prefix regime untouched.
fn pad_short_ciphered_file(bytes: &mut Vec<u8>) {
    if bytes.len() < V3_CIPHER_REGION && !bytes.len().is_multiple_of(16) {
        let padded = bytes.len() + (16 - bytes.len() % 16);
        bytes.resize(padded, 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::device::pack_transcode::transcode_pack;
    use crate::infrastructure::device::cipher::v3_decipher_in_place;
    use std::collections::HashMap;

    fn tiny_md() -> Vec<u8> {
        // A minimal v7-shaped .md: SNU hex at 0x1A, key at 0x40, iv at 0x50.
        let mut md = vec![0u8; 0x60];
        md[0x1A..0x28].copy_from_slice(b"40025040005071");
        md[0x40..0x50].copy_from_slice(&[1u8; 16]);
        md[0x50..0x60].copy_from_slice(&[2u8; 16]);
        md
    }

    #[test]
    fn assembles_the_expected_file_set_with_cleartext_and_ciphered_layers() {
        let json = r#"{
            "version":1,"nightModeAvailable":true,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":"aaaaaaaaaaaaaaaa1234abcd.bmp",
                "audio":"bbbbbbbbbbbbbbbb5678ef01.mp3","okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]
        }"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();

        let mut assets: HashMap<String, Vec<u8>> = HashMap::new();
        // 600-byte assets so the first 512 get ciphered, tail left as-is.
        assets.insert("aaaaaaaaaaaaaaaa1234abcd.bmp".into(), vec![0xAB; 600]);
        assets.insert("bbbbbbbbbbbbbbbb5678ef01.mp3".into(), vec![0xCD; 600]);
        let resolve = |f: &str| assets.get(f).cloned();

        let files = assemble_v3_pack(&transcoded, &tiny_md(), &resolve).expect("assemble");
        let by_path: HashMap<&str, &Vec<u8>> = files
            .iter()
            .map(|f| (f.rel_path.as_str(), &f.bytes))
            .collect();

        // Cleartext files present and untouched.
        assert_eq!(
            by_path.get("ni").unwrap().as_slice(),
            transcoded.ni.as_slice()
        );
        assert_eq!(by_path.get("bt").unwrap().len(), 32);
        assert!(by_path.contains_key("nm")); // night mode → empty marker
        assert!(by_path.get("nm").unwrap().is_empty());
        // Asset paths use the device basename (last 8 hex, upper) under 000/.
        assert!(by_path.contains_key("rf/000/1234ABCD"));
        assert!(by_path.contains_key("sf/000/5678EF01"));
        // The asset's first 512 bytes are ciphered (changed), the tail is not.
        let img = by_path.get("rf/000/1234ABCD").unwrap();
        assert_eq!(img.len(), 600);
        assert_ne!(&img[..16], &[0xAB; 16]);
        assert_eq!(&img[512..], &[0xAB; 88]);
    }

    #[test]
    fn short_index_files_are_zero_padded_to_the_aes_block_and_fully_ciphered() {
        // A single-stage pack yields SHORT index files (ri = one 12-byte
        // entry, si = one, li = empty). Every ciphered file below the
        // 512-byte region must land ZERO-PADDED to a 16-multiple and be
        // ciphered over its WHOLE length — the Lunii.QT-proven layout; an
        // unaligned cleartext tail would "decipher" to garbage on the device
        // ("Error SD Card" when its entry is used).
        let json = r#"{
            "version":1,"nightModeAvailable":false,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":"aaaaaaaaaaaaaaaa1234abcd.bmp",
                "audio":"bbbbbbbbbbbbbbbb5678ef01.mp3","okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]
        }"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        assert_eq!(transcoded.ri.len(), 12, "one 12-byte ri entry");

        let mut assets: HashMap<String, Vec<u8>> = HashMap::new();
        // A SHORT asset too (a tiny file exercises the same padding rule).
        assets.insert("aaaaaaaaaaaaaaaa1234abcd.bmp".into(), vec![0xAB; 100]);
        assets.insert("bbbbbbbbbbbbbbbb5678ef01.mp3".into(), vec![0xCD; 600]);
        let resolve = |f: &str| assets.get(f).cloned();

        let files = assemble_v3_pack(&transcoded, &tiny_md(), &resolve).expect("assemble");
        let by_path: HashMap<&str, &Vec<u8>> = files
            .iter()
            .map(|f| (f.rel_path.as_str(), &f.bytes))
            .collect();

        // ri: 12 → padded to 16, and FULLY ciphered (a cleartext ri starts
        // with ASCII "000\" — the ciphered one must not).
        let ri = by_path.get("ri").unwrap();
        assert_eq!(ri.len(), 16);
        assert_ne!(&ri[..4], b"000\\");
        // Deciphering the whole file restores the entry + zero padding.
        let (key, iv) = v3_story_key_iv(&tiny_md()).unwrap();
        let mut plain = ri.to_vec();
        super::super::cipher::v3_decipher_in_place(&mut plain, &key, &iv);
        assert_eq!(&plain[..4], b"000\\");
        assert_eq!(&plain[12..], &[0u8; 4], "zero padding after the entry");

        // The short asset is padded to a 16-multiple and fully ciphered.
        let img = by_path.get("rf/000/1234ABCD").unwrap();
        assert_eq!(img.len(), 112, "100 → next 16-multiple");
        assert_ne!(&img[..16], &[0xAB; 16], "head ciphered");
        assert_ne!(
            &img[96..112],
            &[0xAB; 16],
            "tail ciphered too (no cleartext tail)"
        );

        // A ≥512 file keeps the PROVEN prefix regime: 600 stays 600,
        // tail past 512 cleartext.
        let snd = by_path.get("sf/000/5678EF01").unwrap();
        assert_eq!(snd.len(), 600);
        assert_eq!(&snd[512..], &[0xCD; 88]);
    }

    #[test]
    fn a_missing_asset_fails_closed() {
        let json = r#"{"version":1,"nightModeAvailable":false,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":"missing0000abcd1234.bmp","audio":null,
                "okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]}"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        let resolve = |_: &str| None;
        assert_eq!(
            assemble_v3_pack(&transcoded, &tiny_md(), &resolve),
            Err(AssembleError::MissingAsset(
                "missing0000abcd1234.bmp".into()
            ))
        );
    }

    /// Deterministic bytes standing for one asset: `len` bytes that depend on
    /// `seed` and on their position, so two assets never look alike and a
    /// misplaced cipher boundary shows.
    fn asset_bytes(seed: u8, len: usize) -> Vec<u8> {
        (0..len)
            .map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed))
            .collect()
    }

    /// The device format is proven against real hardware by the env-gated
    /// ground-truth tests; this one freezes the same bytes for every run. A
    /// pack whose assets each have a device name of their own — hash-named
    /// files, the way the tools that write the format name them — is
    /// assembled to exactly these files, in this order. A picture and a sound
    /// may share a name (they live in two folders), a repeated asset is
    /// written once, and every length class of the cipher is covered: a short
    /// unaligned file, a short aligned one, one byte under the ciphered
    /// region, exactly the region, and past it.
    #[test]
    fn the_files_of_a_pack_without_a_name_clash_are_frozen() {
        use sha2::{Digest, Sha256};

        const PICTURE_A: &str = "5b699d67ef92f738012e3db36f3b2837532195b9.bmp";
        const PICTURE_B: &str =
            "0f3c5a7e9b1d2f4a6c8e0b2d4f6a8c0e1b3d5f7a9c1e3b5d7f9a1c3e9a8b7c6d.png";
        const SOUND_A: &str = "ca31822c1384c4847d22acfedfb0c2ff8b70753a.mp3";
        const SOUND_B: &str = "77e1c4a90d3b5f2e8a6c1d0b9f7e5a3c9a8b7c6d.mp3";
        const SOUND_C: &str = "1a2b3c4d5e6f708192a3b4c5d6e7f809e4d5c6b7.mp3";
        const SOUND_D: &str = "f0e1d2c3b4a5968778695a4b3c2d1e0f00ff00ff.mp3";

        let json = format!(
            r#"{{
            "version":2,"nightModeAvailable":true,
            "stageNodes":[
              {{"uuid":"s0","squareOne":true,"image":"{PICTURE_A}","audio":"{SOUND_A}",
                "okTransition":{{"actionNode":"a0","optionIndex":1}},"homeTransition":null,
                "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}},
              {{"uuid":"s1","image":"{PICTURE_B}","audio":"{SOUND_B}",
                "okTransition":{{"actionNode":"a1","optionIndex":0}},
                "homeTransition":{{"actionNode":"a0","optionIndex":0}},
                "controlSettings":{{"wheel":true,"ok":true,"home":true,"pause":false,"autoplay":false}}}},
              {{"uuid":"s2","image":"{PICTURE_A}","audio":"{SOUND_C}",
                "okTransition":{{"actionNode":"a1","optionIndex":0}},
                "homeTransition":{{"actionNode":"a0","optionIndex":1}},
                "controlSettings":{{"wheel":true,"ok":true,"home":true,"pause":false,"autoplay":false}}}},
              {{"uuid":"s3","image":null,"audio":"{SOUND_D}",
                "okTransition":null,
                "homeTransition":{{"actionNode":"a0","optionIndex":1}},
                "controlSettings":{{"wheel":false,"ok":false,"home":true,"pause":true,"autoplay":true}}}}
            ],
            "actionNodes":[
              {{"id":"a0","options":["s1","s2"]}},
              {{"id":"a1","options":["s3"]}}
            ]
        }}"#
        );
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();

        let assets: HashMap<&str, Vec<u8>> = HashMap::from([
            (PICTURE_A, asset_bytes(1, 100)),
            (PICTURE_B, asset_bytes(2, 512)),
            (SOUND_A, asset_bytes(3, 600)),
            (SOUND_B, asset_bytes(4, 5000)),
            (SOUND_C, asset_bytes(5, 16)),
            (SOUND_D, asset_bytes(6, 511)),
        ]);
        let resolve = |f: &str| assets.get(f).cloned();
        let files = assemble_v3_pack(&transcoded, &tiny_md(), &resolve).expect("assemble");

        // The files and their order: the index files and markers, then the
        // pictures and the sounds in index order, each under the last 8
        // characters of its source name.
        let paths: Vec<&str> = files.iter().map(|f| f.rel_path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "ni",
                "bt",
                "nm",
                "li",
                "ri",
                "si",
                "rf/000/532195B9",
                "rf/000/9A8B7C6D",
                "sf/000/8B70753A",
                "sf/000/9A8B7C6D",
                "sf/000/E4D5C6B7",
                "sf/000/00FF00FF",
            ]
        );

        // Their bytes: one digest over every file, in order — its path, its
        // length, its content.
        let mut digest = Sha256::new();
        for file in &files {
            digest.update(file.rel_path.as_bytes());
            digest.update([0]);
            digest.update((file.bytes.len() as u64).to_le_bytes());
            digest.update(&file.bytes);
        }
        let digest: String = digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(
            digest, "2f4b5f0a77b06cf42ab20e00d0f562d4da97494f84dc755976bb4d6c3c0344ff",
            "the bytes written for a pack without a name clash changed"
        );
    }

    #[test]
    fn two_assets_whose_names_end_alike_are_assembled_as_two_files_holding_their_own_bytes() {
        // Two pictures and two sounds whose names end with the same 8
        // characters: each must become a file of its own, found through its
        // own index entry — never one file written twice.
        let picture_one = format!("{}1234abcd.bmp", "a".repeat(32));
        let picture_two = format!("{}1234abcd.bmp", "b".repeat(32));
        let sound_one = format!("{}5678ef01.mp3", "c".repeat(32));
        let sound_two = format!("{}5678ef01.mp3", "d".repeat(32));
        let stage = |uuid: &str, image: &str, audio: &str| {
            format!(
                r#"{{"uuid":"{uuid}","squareOne":{},"image":"{image}","audio":"{audio}",
                    "okTransition":null,"homeTransition":null,
                    "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}"#,
                uuid == "s0"
            )
        };
        let json = format!(
            r#"{{"version":1,"nightModeAvailable":false,"stageNodes":[{},{}],"actionNodes":[]}}"#,
            stage("s0", &picture_one, &sound_one),
            stage("s1", &picture_two, &sound_two),
        );
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();

        let assets: HashMap<&str, Vec<u8>> = HashMap::from([
            (picture_one.as_str(), asset_bytes(1, 600)),
            (picture_two.as_str(), asset_bytes(2, 600)),
            (sound_one.as_str(), asset_bytes(3, 700)),
            (sound_two.as_str(), asset_bytes(4, 700)),
        ]);
        let resolve = |f: &str| assets.get(f).cloned();
        let files = assemble_v3_pack(&transcoded, &tiny_md(), &resolve).expect("assemble");

        // No two files of the pack share a path.
        let mut paths = std::collections::HashSet::new();
        for file in &files {
            assert!(paths.insert(file.rel_path.as_str()), "{}", file.rel_path);
        }

        // Each index entry names a file that holds ITS asset: read the way
        // the device does, through the deciphered `ri` / `si`.
        let (key, iv) = v3_story_key_iv(&tiny_md()).unwrap();
        let deciphered = |rel_path: &str| -> Vec<u8> {
            let file = files
                .iter()
                .find(|f| f.rel_path == rel_path)
                .unwrap_or_else(|| panic!("{rel_path} is assembled"));
            let mut bytes = file.bytes.clone();
            super::super::cipher::v3_decipher_in_place(&mut bytes, &key, &iv);
            bytes
        };
        for (index_file, dir, sources) in [
            ("ri", "rf", [&picture_one, &picture_two]),
            ("si", "sf", [&sound_one, &sound_two]),
        ] {
            let table = deciphered(index_file);
            for (index, source) in sources.into_iter().enumerate() {
                let entry = &table[index * 12..(index + 1) * 12];
                assert_eq!(&entry[..4], b"000\\");
                let name = std::str::from_utf8(&entry[4..]).expect("an ascii name");
                assert_eq!(
                    deciphered(&format!("{dir}/000/{name}")),
                    assets[source.as_str()],
                    "{index_file} entry {index} leads to its own asset"
                );
            }
        }
        // The first of each pair keeps the name it always had.
        assert!(paths.contains("rf/000/1234ABCD"));
        assert!(paths.contains("sf/000/5678EF01"));
    }

    #[test]
    fn media_whose_names_are_no_device_names_are_assembled_as_files_their_index_entries_lead_to() {
        // Too short, inside a folder, not ASCII: written under the last 8
        // characters of these names, the pack had index entries of every
        // length and a picture in a folder of its own.
        let pictures = ["a.bmp", "assets/cover.png", "xé1234567.png"];
        let sounds = ["story.mp3", "sons/fin.mp3", "écoutons.mp3"];
        let stages: Vec<String> = (0..3)
            .map(|index| {
                format!(
                    r#"{{"uuid":"s{index}","squareOne":{},"image":"{}","audio":"{}",
                    "okTransition":null,"homeTransition":null,
                    "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}"#,
                    index == 0,
                    pictures[index],
                    sounds[index]
                )
            })
            .collect();
        let json = format!(
            r#"{{"version":1,"nightModeAvailable":false,"stageNodes":[{}],"actionNodes":[]}}"#,
            stages.join(",")
        );
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();

        let assets: HashMap<&str, Vec<u8>> = pictures
            .iter()
            .chain(&sounds)
            .enumerate()
            .map(|(seed, name)| (*name, asset_bytes(seed as u8 + 1, 600)))
            .collect();
        let resolve = |f: &str| assets.get(f).cloned();
        let files = assemble_v3_pack(&transcoded, &tiny_md(), &resolve).expect("assemble");

        // Six assets, six files, each directly in its folder under 8 digits
        // and uppercase letters.
        let mut asset_paths = std::collections::HashSet::new();
        for file in &files {
            let Some(name) = file
                .rel_path
                .strip_prefix("rf/000/")
                .or_else(|| file.rel_path.strip_prefix("sf/000/"))
            else {
                assert!(
                    ["ni", "bt", "li", "ri", "si"].contains(&file.rel_path.as_str()),
                    "{} is neither an index file nor in an asset folder",
                    file.rel_path
                );
                continue;
            };
            assert!(
                name.len() == 8
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase()),
                "{}",
                file.rel_path
            );
            assert!(asset_paths.insert(file.rel_path.as_str()), "{}", name);
        }
        assert_eq!(asset_paths.len(), 6);

        // Each index holds one 12-byte entry per asset, and each entry leads
        // to the file of ITS asset: read the way the device does.
        let (key, iv) = v3_story_key_iv(&tiny_md()).unwrap();
        let deciphered = |rel_path: &str| -> Vec<u8> {
            let file = files
                .iter()
                .find(|f| f.rel_path == rel_path)
                .unwrap_or_else(|| panic!("{rel_path} is assembled"));
            let mut bytes = file.bytes.clone();
            super::super::cipher::v3_decipher_in_place(&mut bytes, &key, &iv);
            bytes
        };
        for (index_file, dir, sources) in [("ri", "rf", pictures), ("si", "sf", sounds)] {
            let table = deciphered(index_file);
            assert_eq!(table.len(), 48, "{index_file}: 36 bytes, a whole block");
            assert_eq!(&table[36..], &[0u8; 12], "{index_file}: zero padding");
            for (index, source) in sources.into_iter().enumerate() {
                let entry = &table[index * 12..(index + 1) * 12];
                assert_eq!(&entry[..4], b"000\\", "{index_file} entry {index}");
                let name = std::str::from_utf8(&entry[4..]).expect("an ascii name");
                assert_eq!(
                    deciphered(&format!("{dir}/000/{name}")),
                    assets[source],
                    "{index_file} entry {index} leads to its own asset"
                );
            }
        }
    }

    // ===== The V1/V2 regime — the shared XXTEA key, NO padding (a file's
    // length never changes), and the per-device key on the forged `bt` —
    // the device's own invariant: `decipher(bt, device_key) == ri[0..64]`. =====

    const V1V2_DEVICE_KEY: [u8; 16] = [
        0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF,
        0x0F,
    ];

    /// A 512-byte V1/V2 `.md` holding `device_key` the way the devices hold
    /// it (version byte 6, the key block at `0x100` ciphered under the
    /// generic key, halves swapped).
    fn v1v2_md(device_key: &[u8; 16]) -> Vec<u8> {
        let mut block = [0u8; 256];
        block[0..8].copy_from_slice(&device_key[8..16]);
        block[8..16].copy_from_slice(&device_key[0..8]);
        for (i, byte) in block[16..].iter_mut().enumerate() {
            *byte = (i as u8).wrapping_mul(7).wrapping_add(1);
        }
        super::super::cipher_v1v2::v1_v2_cipher_in_place(&mut block, &LUNII_V1_V2_GENERIC_KEY);
        let mut md = vec![0u8; 512];
        md[0] = 6;
        md[0x100..0x200].copy_from_slice(&block);
        md
    }

    #[test]
    fn the_v1v2_pack_carries_the_generic_regime_and_the_bt_the_device_checks() {
        // Six stages, ONE PICTURE EACH (all different — `ri` is one
        // 12-byte entry per image, not per stage) + one shared sound:
        // ri = 72 bytes (past 64, so `bt` is its 64-byte head), si = 12,
        // li empty, night mode on. Asset lengths: one past the 512-byte
        // region, the rest under it — every file must keep its EXACT length.
        let pic = |i: u8| format!("{}{i:04X}ABCD.bmp", "a".repeat(28));
        let sound = format!("{}5678ef01.mp3", "c".repeat(32));
        let stages: Vec<String> = (0..6u8)
            .map(|index| {
                format!(
                    r#"{{"uuid":"s{index}","squareOne":{},"image":"{}","audio":"{sound}",
                     "okTransition":null,"homeTransition":null,
                     "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}"#,
                    index == 0,
                    pic(index)
                )
            })
            .collect();
        let json = format!(
            r#"{{"version":1,"nightModeAvailable":true,"stageNodes":[{}],"actionNodes":[]}}"#,
            stages.join(",")
        );
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        assert_eq!(transcoded.ri.len(), 72, "six 12-byte ri entries");
        assert_eq!(transcoded.si.len(), 12, "one 12-byte si entry");

        let mut assets: HashMap<String, Vec<u8>> = HashMap::new();
        for i in 0..6u8 {
            assets.insert(pic(i), asset_bytes(i + 1, if i == 0 { 600 } else { 100 }));
        }
        assets.insert(sound.clone(), asset_bytes(9, 100));
        let resolve = |f: &str| assets.get(f).cloned();
        let files = assemble_v1v2_pack(&transcoded, &v1v2_md(&V1V2_DEVICE_KEY), &resolve)
            .expect("assemble");
        let by_path: HashMap<&str, &Vec<u8>> = files
            .iter()
            .map(|f| (f.rel_path.as_str(), &f.bytes))
            .collect();

        let paths: Vec<String> = files.iter().map(|f| f.rel_path.clone()).collect();
        let mut expected = vec![
            "ni".to_string(),
            "bt".to_string(),
            "nm".to_string(),
            "li".to_string(),
            "ri".to_string(),
            "si".to_string(),
        ];
        for i in 0..6u8 {
            expected.push(format!("rf/000/{i:04X}ABCD"));
        }
        expected.push("sf/000/5678EF01".to_string());
        assert_eq!(paths, expected);

        // Cleartext files, untouched.
        assert_eq!(
            by_path.get("ni").unwrap().as_slice(),
            transcoded.ni.as_slice()
        );
        assert!(by_path.get("nm").unwrap().is_empty());
        assert!(by_path.get("li").unwrap().is_empty());

        // The ciphered index files: the head region under the GENERIC key,
        // NO padding (72 stays 72), deciphering restores the clear tables.
        for (name, plain) in [
            ("li", &transcoded.li),
            ("ri", &transcoded.ri),
            ("si", &transcoded.si),
        ] {
            let file = by_path.get(name).unwrap();
            assert_eq!(file.len(), plain.len(), "{name}: the length is unchanged");
            let mut got = file.to_vec();
            super::super::cipher_v1v2::v1_v2_decipher_in_place(&mut got, &LUNII_V1_V2_GENERIC_KEY);
            assert_eq!(
                got, **plain,
                "{name}: the generic key restores the clear table"
            );
        }

        // The device's own invariant on our forged `bt`: deciphering it under
        // the per-DEVICE key gives the head of the ciphered `ri`.
        let bt = by_path.get("bt").unwrap();
        assert_eq!(bt.len(), 64, "a 72-byte ri carries a 64-byte bt head");
        let mut bt_plain = bt.to_vec();
        super::super::cipher_v1v2::v1_v2_decipher_in_place(&mut bt_plain, &V1V2_DEVICE_KEY);
        assert_eq!(
            bt_plain,
            &by_path.get("ri").unwrap()[..64],
            "decipher(bt, device_key) == ri[0..64]"
        );

        // The media: the 600-byte picture keeps its tail cleartext, the
        // 100-byte ones are ciphered WHOLE and NOT padded — every file
        // round-trips to its asset under the generic key, length unchanged.
        let pic_zero = pic(0);
        assert_eq!(
            &by_path["rf/000/0000ABCD"][512..],
            &assets[&pic_zero][512..],
            "the tail past the 512-byte region stays cleartext"
        );
        for i in 0..6u8 {
            let rel = format!("rf/000/{i:04X}ABCD");
            let file = by_path.get(rel.as_str()).unwrap();
            let asset = &assets[&pic(i)];
            assert_eq!(
                file.len(),
                asset.len(),
                "{rel}: no padding, length unchanged"
            );
            let mut got = file.to_vec();
            super::super::cipher_v1v2::v1_v2_decipher_in_place(&mut got, &LUNII_V1_V2_GENERIC_KEY);
            assert_eq!(
                got,
                asset.as_slice(),
                "{rel}: the generic key restores the asset"
            );
        }
        let audio = by_path.get("sf/000/5678EF01").unwrap();
        assert_eq!(audio.len(), 100, "no padding: 100 stays 100");
        let mut got = audio.to_vec();
        super::super::cipher_v1v2::v1_v2_decipher_in_place(&mut got, &LUNII_V1_V2_GENERIC_KEY);
        assert_eq!(
            got,
            assets[&sound].as_slice(),
            "the generic key restores the audio"
        );
    }

    #[test]
    fn a_v1v2_ri_under_64_bytes_gives_a_bt_of_its_own_length() {
        // ONE picture: ri = 12 bytes — the V3 regime would pad it to 16,
        // the V1/V2 one keeps it 12, and the `bt` takes the whole
        // (ciphered) ri re-ciphered under the per-device key.
        let json = r#"{
            "version":1,"nightModeAvailable":false,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":"aaaaaaaaaaaaaaaa1234abcd.bmp",
                "audio":"bbbbbbbbbbbbbbbb5678ef01.mp3",
                "okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]
        }"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        assert_eq!(transcoded.ri.len(), 12, "one 12-byte ri entry");

        let files = assemble_v1v2_pack(&transcoded, &v1v2_md(&V1V2_DEVICE_KEY), &|_| {
            Some(vec![0u8; 16])
        })
        .expect("assemble");
        let by_path: HashMap<&str, &Vec<u8>> = files
            .iter()
            .map(|f| (f.rel_path.as_str(), &f.bytes))
            .collect();
        assert!(!by_path.contains_key("nm"), "no night mode, no marker");

        let ri = by_path.get("ri").unwrap();
        assert_eq!(ri.len(), 12, "V1/V2 does not pad (V3 would give 16)");
        let bt = by_path.get("bt").unwrap();
        assert_eq!(bt.len(), 12, "the bt is the whole ciphered ri");
        let mut bt_plain = bt.to_vec();
        super::super::cipher_v1v2::v1_v2_decipher_in_place(&mut bt_plain, &V1V2_DEVICE_KEY);
        assert_eq!(
            bt_plain.as_slice(),
            ri.as_slice(),
            "decipher(bt, device_key) == ri, whole"
        );
    }

    #[test]
    fn a_v1v2_assembly_refuses_a_md_without_the_512_byte_layout() {
        let json = r#"{
            "version":1,"nightModeAvailable":false,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":null,"audio":null,
                "okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]
        }"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        // The V3 layout (128 bytes): the key block is not there.
        assert_eq!(
            assemble_v1v2_pack(&transcoded, &[7; 128], &|_| None),
            Err(AssembleError::UnreadableDeviceMetadata)
        );
    }

    /// Ground truth (V1/V2): assemble the full pack from a real STUdio
    /// `story.json` + its `.zip` assets + the device `.md`, and assert EVERY
    /// produced file equals the V2 device's actual `.content/<SHORTID>/`
    /// file, byte-for-byte — the forged `bt` included, against the device's
    /// own. Env-gated like the V3 twin:
    /// RUSTORY_TEST_STORYJSON, RUSTORY_TEST_ASSETS (dir), RUSTORY_TEST_MD
    /// (the V2 device's 512-byte `.md`), RUSTORY_TEST_CONTENT (the device
    /// `.content/<SHORTID>` dir).
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_STORYJSON/_ASSETS/_MD/_CONTENT"]
    fn assembles_a_real_v1v2_pack_matching_the_device() {
        use std::path::PathBuf;
        let json =
            std::fs::read_to_string(std::env::var("RUSTORY_TEST_STORYJSON").unwrap()).unwrap();
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        let md = std::fs::read(std::env::var("RUSTORY_TEST_MD").unwrap()).unwrap();
        let assets_dir = PathBuf::from(std::env::var("RUSTORY_TEST_ASSETS").unwrap());
        let content_dir = PathBuf::from(std::env::var("RUSTORY_TEST_CONTENT").unwrap());
        let resolve = |f: &str| std::fs::read(assets_dir.join(f)).ok();

        let files = assemble_v1v2_pack(&transcoded, &md, &resolve).expect("assemble");

        // The device's own invariant on our forged `bt`, under the key the
        // real `.md` gives.
        let bt = files
            .iter()
            .find(|f| f.rel_path == "bt")
            .expect("the bt is assembled");
        let ri = files
            .iter()
            .find(|f| f.rel_path == "ri")
            .expect("the ri is assembled");
        let mut bt_plain = bt.bytes.clone();
        super::super::cipher_v1v2::v1_v2_decipher_in_place(
            &mut bt_plain,
            &v1_v2_device_key(&md).expect("the real md carries a device key"),
        );
        assert_eq!(
            bt_plain,
            &ri.bytes[..ri.bytes.len().min(64)],
            "the device's own bt check must pass on what we write"
        );

        let mut checked = 0usize;
        for f in &files {
            let device_path = content_dir.join(&f.rel_path);
            let device_bytes = std::fs::read(&device_path)
                .unwrap_or_else(|_| panic!("device file missing: {}", f.rel_path));
            assert_eq!(
                f.bytes, device_bytes,
                "[v1v2-assembly] mismatch on {}",
                f.rel_path
            );
            checked += 1;
        }
        eprintln!("[v1v2-assembly] {checked} files all match the device byte-for-byte ✓");
    }

    /// Ground truth: assemble the full pack from a real STUdio `story.json` + its
    /// `.zip` assets + the device `.md`, and assert EVERY produced file equals the
    /// device's actual `.content/<SHORTID>/` file, byte-for-byte. Env:
    /// RUSTORY_TEST_STORYJSON, RUSTORY_TEST_ASSETS (dir), RUSTORY_TEST_MD,
    /// RUSTORY_TEST_CONTENT (the device `.content/<SHORTID>` dir).
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_STORYJSON/_ASSETS/_MD/_CONTENT"]
    fn assembles_a_real_pack_matching_the_device() {
        use std::path::PathBuf;
        let json =
            std::fs::read_to_string(std::env::var("RUSTORY_TEST_STORYJSON").unwrap()).unwrap();
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        let md = std::fs::read(std::env::var("RUSTORY_TEST_MD").unwrap()).unwrap();
        let assets_dir = PathBuf::from(std::env::var("RUSTORY_TEST_ASSETS").unwrap());
        let content_dir = PathBuf::from(std::env::var("RUSTORY_TEST_CONTENT").unwrap());
        let resolve = |f: &str| std::fs::read(assets_dir.join(f)).ok();

        let files = assemble_v3_pack(&transcoded, &md, &resolve).expect("assemble");
        let mut checked = 0usize;
        for f in &files {
            let device_path = content_dir.join(&f.rel_path);
            let device_bytes = std::fs::read(&device_path)
                .unwrap_or_else(|_| panic!("device file missing: {}", f.rel_path));
            assert_eq!(
                f.bytes, device_bytes,
                "[assembly-smoke] mismatch on {}",
                f.rel_path
            );
            checked += 1;
        }
        eprintln!("[assembly-smoke] {checked} files all match the device byte-for-byte ✓");
    }

    // ===== FLAM =====

    /// An fw-2 `.mdf` shaped exactly like the live FLAM's: bare fw block,
    /// SNU hex at 0x32, VID/PID at 0x4A/0x4C, distinct raw key/IV at
    /// 0x4E/0x5E.
    fn tiny_mdf() -> Vec<u8> {
        let mut mdf = vec![0u8; 126];
        mdf[0..2].copy_from_slice(&[1, 0]);
        mdf[2..16].copy_from_slice(b"2.4.2-bc9881da");
        mdf[0x32..0x40].copy_from_slice(b"30526040005530");
        mdf[0x4A..0x4C].copy_from_slice(&[0x3a, 0x30]); // vid 0x303a LE
        mdf[0x4C..0x4E].copy_from_slice(&[0x9e, 0x81]); // pid 0x819e LE
        mdf[0x4E..0x5E].copy_from_slice(&(0..16u8).collect::<Vec<u8>>().as_slice());
        mdf[0x5E..0x6E].copy_from_slice(&(16..32u8).collect::<Vec<u8>>().as_slice());
        mdf
    }

    /// The key/IV the FLAM import regime ciphers with: the raw `.mdf`
    /// bytes, word-swapped.
    fn tiny_mdf_swapped_key_iv() -> ([u8; 16], [u8; 16]) {
        (
            [3, 2, 1, 0, 7, 6, 5, 4, 11, 10, 9, 8, 15, 14, 13, 12],
            [
                19, 18, 17, 16, 23, 22, 21, 20, 27, 26, 25, 24, 31, 30, 29, 28,
            ],
        )
    }

    #[test]
    fn assembles_the_flam_file_set_with_raw_key_and_flam_only_files() {
        use image::ImageFormat;

        let json = r#"{
            "version":1,"title":"Café — Noël","nightModeAvailable":true,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":"aaaaaaaaaaaaaaaa1234abcd.bmp",
                "audio":"bbbbbbbbbbbbbbbb5678ef01.mp3","okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]
        }"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();

        let mut assets: HashMap<String, Vec<u8>> = HashMap::new();
        // 600-byte assets so the first 512 get ciphered, tail left as-is.
        assets.insert("aaaaaaaaaaaaaaaa1234abcd.bmp".into(), vec![0xAB; 600]);
        assets.insert("bbbbbbbbbbbbbbbb5678ef01.mp3".into(), vec![0xCD; 600]);
        let resolve = |f: &str| assets.get(f).cloned();

        // A 2×2 thumbnail PNG the assembler must LIF-encode.
        let mut thumb = image::RgbaImage::new(2, 2);
        thumb.put_pixel(0, 0, image::Rgba([255, 0, 0, 255]));
        thumb.put_pixel(1, 0, image::Rgba([0, 255, 0, 255]));
        thumb.put_pixel(0, 1, image::Rgba([0, 0, 255, 255]));
        thumb.put_pixel(1, 1, image::Rgba([0, 0, 0, 255]));
        let mut thumb_cursor = std::io::Cursor::new(Vec::new());
        thumb
            .write_to(&mut thumb_cursor, ImageFormat::Png)
            .expect("png encodes");
        let thumb_png = thumb_cursor.into_inner();

        let identity = PackIdentity {
            title: pack.title.clone(),
            author: pack.author.clone(),
            thumbnail: Some(thumb_png),
        };

        let assembler = FlamPackAssembler::for_device(&tiny_mdf()).expect("fw2 mdf assembles");
        let mut files = assembler.index_files(&transcoded, &identity);
        for (kind, pack_assets) in [
            (V3MediaKind::Image, &transcoded.images),
            (V3MediaKind::Audio, &transcoded.audios),
        ] {
            for asset in pack_assets {
                let bytes = resolve(&asset.source_ref).expect("asset");
                files.push(assembler.media_file(kind, &asset.device_name, bytes));
            }
        }
        let by_path: HashMap<&str, &Vec<u8>> = files
            .iter()
            .map(|f| (f.rel_path.as_str(), &f.bytes))
            .collect();

        // The exact FLAM file set: ni, key, nm, li, ri, si, info,
        // img/thumbnail.lif, and the two media — no `bt`.
        let paths: Vec<&str> = files.iter().map(|f| f.rel_path.as_str()).collect();
        assert_eq!(
            paths,
            vec![
                "ni",
                "key",
                "nm",
                "li",
                "ri",
                "si",
                "info",
                "img/thumbnail.lif",
                "rf/000/1234ABCD",
                "sf/000/5678EF01"
            ]
        );

        // `ni` cleartext and untouched.
        assert_eq!(
            by_path.get("ni").unwrap().as_slice(),
            transcoded.ni.as_slice()
        );
        // `key` RAW: the SNU-derived 32-byte keyfile (the forged-bt shape),
        // NEVER ciphered.
        assert_eq!(
            by_path.get("key").unwrap().as_slice(),
            b"30526040005530\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0030526040"
        );
        // Night mode → the empty marker.
        assert_eq!(by_path.get("nm").unwrap().len(), 0);

        // `li` / `ri` / `si` ciphered under the WORD-SWAPPED key/IV: a
        // decipher with it must give back the padded cleartext.
        let (key, iv) = tiny_mdf_swapped_key_iv();
        for (name, plain) in [
            ("li", transcoded.li.clone()),
            ("ri", transcoded.ri.clone()),
            ("si", transcoded.si.clone()),
        ] {
            let mut decrypted = by_path[name].clone();
            v3_decipher_in_place(&mut decrypted, &key, &iv);
            let mut expected = plain;
            pad_short_ciphered_file(&mut expected);
            assert_eq!(
                decrypted, expected,
                "{name} deciphers back to the padded cleartext"
            );
        }

        // `info`: the title unidecoded (this crate's tables render the em
        // dash as "--"), the `__write_info` layout, no trailing newline,
        // `No authors.` for an undeclared author.
        assert_eq!(
            by_path.get("info").unwrap().as_slice(),
            b"Cafe -- Noel\nCafe -- Noel\n0\nCafe -- Noel\nNo authors."
        );

        // `img/thumbnail.lif`: the LIF header + four 0xFE literals + the
        // end marker, for the 2×2 source.
        let lif = by_path.get("img/thumbnail.lif").unwrap();
        assert_eq!(&lif[..13], b"liff\x00\x00\x00\x02\x00\x00\x00\x02\xA2");
        assert_eq!(lif.len(), 13 + 4 * 3 + 8);
        assert_eq!(&lif[13..16], &[0xFE, 0x00, 0xF8]);

        // The media: ciphered per the V3 regime (first 512, tail as-is),
        // under the same device names a V3 pack would use.
        let img = by_path.get("rf/000/1234ABCD").unwrap();
        assert_eq!(img.len(), 600);
        assert_ne!(&img[..16], &[0xAB; 16]);
        assert_eq!(&img[512..], &[0xAB; 88]);
        let audio = by_path.get("sf/000/5678EF01").unwrap();
        assert_eq!(&audio[512..], &[0xCD; 88]);
    }

    #[test]
    fn the_flam_info_falls_back_to_the_reference_texts() {
        let json = r#"{
            "version":1,"nightModeAvailable":false,
            "stageNodes":[{"uuid":"s0","squareOne":true,"image":"aaaaaaaaaaaaaaaa1234abcd.bmp",
                "audio":"bbbbbbbbbbbbbbbb5678ef01.mp3","okTransition":null,"homeTransition":null,
                "controlSettings":{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}],
            "actionNodes":[]
        }"#;
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        let assembler = FlamPackAssembler::for_device(&tiny_mdf()).expect("assembles");
        // No title at all: the exact STORY_UNKNOWN text the reference
        // writes when its DB lookup misses.
        let files = assembler.index_files(&transcoded, &PackIdentity::default());
        let by_path: HashMap<&str, &Vec<u8>> = files
            .iter()
            .map(|f| (f.rel_path.as_str(), &f.bytes))
            .collect();
        assert_eq!(
            by_path.get("info").unwrap().as_slice(),
            format!(
                "{FLAM_INFO_UNKNOWN_TITLE}\n{FLAM_INFO_UNKNOWN_TITLE}\n0\n{FLAM_INFO_UNKNOWN_TITLE}\n{FLAM_INFO_NO_AUTHOR}"
            )
            .into_bytes()
        );
        // No thumbnail offered: no img/thumbnail.lif at all.
        assert!(!by_path.contains_key("img/thumbnail.lif"));
    }

    #[test]
    fn the_flam_assembler_refuses_an_unparseable_mdf() {
        assert!(FlamPackAssembler::for_device(&[0u8; 100]).is_err());
        assert!(FlamPackAssembler::for_device(b"").is_err());
    }

    /// Empirical ground truth against a REAL FLAM (read-only): point
    /// `RUSTORY_TEST_MDF` at the device `.mdf`, `RUSTORY_TEST_STORYJSON`
    /// at the story.json of a pack the FLAM holds, `RUSTORY_TEST_ASSETS`
    /// at a dir of that pack's DEVICE-FORMAT media bytes (the
    /// normalized BMP / bare-MP3 files, keyed by source reference),
    /// `RUSTORY_TEST_THUMBNAIL` at its source `thumbnail.png` (optional)
    /// and `RUSTORY_TEST_FLAM_CONTENT` at the pack's folder ON the device
    /// (`str/<uuid>/`). Every assembled file must equal the device's
    /// actual file. NOTE: the device files must come from a tool-written
    /// (import) pack, not a store-synced one. Ignored by default (needs a
    /// real FLAM).
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_MDF + RUSTORY_TEST_STORYJSON/_ASSETS/_THUMBNAIL/_FLAM_CONTENT"]
    fn assembles_a_real_flam_pack_matching_the_reference() {
        use std::path::PathBuf;
        let json =
            std::fs::read_to_string(std::env::var("RUSTORY_TEST_STORYJSON").unwrap()).unwrap();
        let pack: crate::domain::device::StudioStoryPack = serde_json::from_str(&json).unwrap();
        let transcoded = transcode_pack(&pack).unwrap();
        let mdf = std::fs::read(std::env::var("RUSTORY_TEST_MDF").unwrap()).unwrap();
        let assets_dir = PathBuf::from(std::env::var("RUSTORY_TEST_ASSETS").unwrap());
        let content_dir = PathBuf::from(std::env::var("RUSTORY_TEST_FLAM_CONTENT").unwrap());
        let identity = PackIdentity {
            title: pack.title.clone(),
            author: pack.author.clone(),
            thumbnail: std::env::var("RUSTORY_TEST_THUMBNAIL")
                .ok()
                .and_then(|path| std::fs::read(path).ok()),
        };

        let assembler = FlamPackAssembler::for_device(&mdf).expect("mdf");
        let mut files = assembler.index_files(&transcoded, &identity);
        for (kind, pack_assets) in [
            (V3MediaKind::Image, &transcoded.images),
            (V3MediaKind::Audio, &transcoded.audios),
        ] {
            for asset in pack_assets {
                let bytes = std::fs::read(assets_dir.join(&asset.source_ref))
                    .unwrap_or_else(|err| panic!("asset missing: {}: {err}", asset.source_ref));
                files.push(assembler.media_file(kind, &asset.device_name, bytes));
            }
        }

        let mut checked = 0usize;
        for f in &files {
            let device_path = content_dir.join(&f.rel_path);
            let device_bytes = std::fs::read(&device_path)
                .unwrap_or_else(|_| panic!("device file missing: {}", f.rel_path));
            assert_eq!(
                f.bytes, device_bytes,
                "[flam-assembly-smoke] mismatch on {}",
                f.rel_path
            );
            checked += 1;
        }
        eprintln!("[flam-assembly-smoke] {checked} files all match the device byte-for-byte ✓");
    }
}
