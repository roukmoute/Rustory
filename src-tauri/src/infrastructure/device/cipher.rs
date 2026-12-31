//! Lunii **V3** pack ciphering (pure bytes-in/bytes-out, no I/O).
//!
//! V3 firmware ciphers only the **first 512 bytes** of each content file with
//! **AES-128-CBC** (the remainder is plaintext — which is why the tails of
//! MP3/BMP assets stay directly readable). The per-device content key + IV are
//! stored in the device root `.md` (metadata v7): a 16-byte key at offset
//! `0x40` and a 16-byte IV at `0x50`, each stored little-endian per 32-bit word
//! — so they must be byte-swapped within each 4-byte group before use
//! (`reverse_bytes_per_u32`).
//!
//! No hardware key-dump is needed to (re)cipher YOUR OWN packs for a device:
//! the content key is read from that device's own `.md`. (Decrypting a
//! store-bought pack's per-pack key would need the device's secret key, which
//! is out of scope — this module only handles the content key.)
//!
//! The FLAM's `.mdf` is parsed here too ([`parse_flam_mdf`]): firmware
//! cohort, SNU, the 32-byte `key` file, and the story key/IV — everything
//! the LUNII-regime STUdio import (sending an archive to a FLAM) ciphers
//! with. Cross-checked against Lunii.QT (`pkg/api/device_flam.py`
//! `__mdf_parse`), byte-for-byte against a real FLAM (fw 2.4.2) by
//! `parses_a_real_flam_mdf`.
//!
//! Cross-checked against Lunii.QT (`pkg/api/stories.py`, `pkg/api/aes_keys.py`)
//! and STUdio (`AESCBCCipher.java`): AES/CBC/NoPadding, key+IV word-swapped,
//! first-512 region. Validated empirically against a real device by
//! `deciphers_a_real_device_ri_to_the_000_marker` (a deciphered `ri` begins
//! with the ASCII resource-index marker `"000"`).

use aes::cipher::block_padding::NoPadding;
use aes::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use aes::Aes128;

type Aes128CbcEnc = cbc::Encryptor<Aes128>;
type Aes128CbcDec = cbc::Decryptor<Aes128>;

/// Bytes ciphered at the head of a V3 content file; the rest is plaintext.
pub const V3_CIPHER_REGION: usize = 512;

/// The device `.md` offset of the V3 story key (16 bytes) and, right after it,
/// the story IV (16 bytes).
const MD_STORY_KEY_OFFSET: usize = 0x40;
const MD_STORY_IV_OFFSET: usize = 0x50;
const AES_KEY_LEN: usize = 16;

/// Swap the bytes WITHIN each 4-byte group: `[b0 b1 b2 b3 | b4 …] →
/// [b3 b2 b1 b0 | …]`. The V3 key/IV are stored little-endian per 32-bit word
/// on the device; AES wants them big-endian, so every 4-byte word is reversed.
/// A trailing partial group (len not a multiple of 4) is reversed in place too,
/// matching Lunii.QT's `reverse_bytes` (it never happens for a 16-byte key).
pub fn reverse_bytes_per_u32(bytes: &[u8]) -> Vec<u8> {
    let mut out = bytes.to_vec();
    for group in out.chunks_mut(4) {
        group.reverse();
    }
    out
}

/// Read the V3 (metadata v7) content key + IV from a device `.md` payload:
/// 16 bytes at `0x40` (key) and 16 at `0x50` (IV), each word-swapped. `None`
/// when the payload is too short to carry them (a malformed / non-v7 `.md`).
pub fn v3_story_key_iv(md: &[u8]) -> Option<([u8; AES_KEY_LEN], [u8; AES_KEY_LEN])> {
    if md.len() < MD_STORY_IV_OFFSET + AES_KEY_LEN {
        return None;
    }
    let key = reverse_bytes_per_u32(&md[MD_STORY_KEY_OFFSET..MD_STORY_KEY_OFFSET + AES_KEY_LEN]);
    let iv = reverse_bytes_per_u32(&md[MD_STORY_IV_OFFSET..MD_STORY_IV_OFFSET + AES_KEY_LEN]);
    Some((key.try_into().ok()?, iv.try_into().ok()?))
}

/// `.md` offset + length of the SNU stored as ASCII hex (14 chars = 7 bytes).
const MD_SNU_HEX_OFFSET: usize = 0x1A;
const MD_SNU_HEX_LEN: usize = 14;

/// Forge the 32-byte `bt` (boot) file for a CUSTOM (tool-written) V3 pack from
/// the device `.md`: `hexlify(snu)(14) ‖ 10×0x00 ‖ hexlify(snu)[..8]`. This is
/// the plaintext marker a non-store-bought pack carries (a genuine pack's `bt`
/// instead wraps a per-story key under the hardware device key). `None` when the
/// `.md` is too short to carry the SNU. Validated byte-for-byte against a real
/// device's custom pack.
pub fn v3_forge_bt(md: &[u8]) -> Option<[u8; 32]> {
    if md.len() < MD_SNU_HEX_OFFSET + MD_SNU_HEX_LEN {
        return None;
    }
    let snu_hex = &md[MD_SNU_HEX_OFFSET..MD_SNU_HEX_OFFSET + MD_SNU_HEX_LEN];
    let mut bt = [0u8; 32];
    bt[0..14].copy_from_slice(snu_hex);
    // bt[14..24] stays zero.
    bt[24..32].copy_from_slice(&snu_hex[0..8]);
    Some(bt)
}

/// What the FLAM's `.mdf` gives the LUNII-regime import (sending an archive
/// to the device): the firmware cohort, the SNU, the 32-byte `key` file
/// content, and the story key/IV.
///
/// Byte layout of `.mdf` (validated on a real FLAM, fw 2.4.2):
/// - `2..0x32`    — NUL-padded ASCII firmware block: `main: <ver>-<hash>` and
///                  `comm: <ver>-<hash>` lines; the `main: ` / `comm: `
///                  prefixes are OPTIONAL (the live 2.4.2 device carries a
///                  bare `2.4.2-bc9881da`);
/// - `0x32..0x4A` — the SNU as NUL-padded ASCII hex (14 chars = 7 bytes);
/// - `0x4A..0x4C` — VID, little-endian; `0x4C..0x4E` — PID, little-endian;
/// - **fw 1** (`1.*`): `0x4E..0x6E` is the RAW 32-byte `key` file, and the
///   story key/IV are SNU-derived;
/// - **fw 2+**: `0x4E`/`0x5E` hold the raw story key / IV, and the 32-byte
///   `key` file is SNU-derived: `hex(snu)(14) ‖ 10×0x00 ‖ hex(snu)[..8]` —
///   the same shape as a V3 forged `bt`.
///
/// Mirrors Lunii.QT's `FlamDevice.__mdf_parse` branch-for-branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlamMdf {
    /// The main firmware version (e.g. `2.4.2`); the `1.*` cohort is fw 1.
    pub fw_main: String,
    /// The device serial number — 7 raw bytes.
    pub snu: [u8; 7],
    /// The USB VID / PID the device declares (e.g. `0x303a` / `0x819e`).
    pub vid: u16,
    pub pid: u16,
    /// The 32-byte `key` file content — written RAW into the pack, never
    /// ciphered.
    pub keyfile: [u8; 32],
    /// The story key EXACTLY AS PARSED — not yet word-swapped: the LUNII
    /// import regime word-swaps key and IV at cipher time (both cohorts).
    pub story_key: [u8; 16],
    /// The story IV, same regime as [`FlamMdf::story_key`].
    pub story_iv: [u8; 16],
}

const MDF_FW_BLOCK_OFFSET: usize = 2;
const MDF_FW_BLOCK_LEN: usize = 48;
const MDF_SNU_HEX_OFFSET: usize = 0x32;
const MDF_SNU_HEX_LEN: usize = 24;
const MDF_VID_OFFSET: usize = 0x4A;
const MDF_KEY_OFFSET: usize = 0x4E;
const MDF_IV_OFFSET: usize = 0x5E;
/// The shortest `.mdf` that carries every field both firmware cohorts need.
const FLAM_MDF_MIN_LEN: usize = 0x6E;

/// Parse a FLAM `.mdf` payload; `None` when it is too short to carry the
/// fields, the firmware block or the SNU is not usable ASCII, or the SNU is
/// not exactly 7 bytes (both cohorts build their 32-byte `key` file from
/// exactly 14 SNU hex chars).
pub fn parse_flam_mdf(mdf: &[u8]) -> Option<FlamMdf> {
    if mdf.len() < FLAM_MDF_MIN_LEN {
        return None;
    }

    // Firmware block: first line is the main firmware `<version>-<hash>`.
    let fw_text =
        std::str::from_utf8(&mdf[MDF_FW_BLOCK_OFFSET..MDF_FW_BLOCK_OFFSET + MDF_FW_BLOCK_LEN])
            .ok()?
            .trim_matches('\x00')
            .replace("main: ", "")
            .replace("comm: ", "");
    let fw_main = fw_text
        .lines()
        .next()?
        .trim()
        .split('-')
        .next()?
        .to_string();
    if fw_main.is_empty() {
        return None;
    }

    // SNU: NUL-padded ASCII hex, exactly 7 bytes once decoded.
    let snu_hex =
        std::str::from_utf8(&mdf[MDF_SNU_HEX_OFFSET..MDF_SNU_HEX_OFFSET + MDF_SNU_HEX_LEN])
            .ok()?
            .trim_end_matches('\x00');
    let snu_raw = unhexlify(snu_hex)?;
    if snu_raw.len() != 7 {
        return None;
    }
    let mut snu = [0u8; 7];
    snu.copy_from_slice(&snu_raw);
    let snu_hex = hexlify(&snu);
    let snu_hex_bytes = snu_hex.as_bytes();

    let vid = u16::from_le_bytes([mdf[MDF_VID_OFFSET], mdf[MDF_VID_OFFSET + 1]]);
    let pid = u16::from_le_bytes([mdf[MDF_VID_OFFSET + 2], mdf[MDF_VID_OFFSET + 3]]);

    let (keyfile, story_key, story_iv) = if fw_main.starts_with("1.") {
        // fw 1: the `key` file is the RAW 32 bytes at 0x4E; the story key/IV
        // are SNU-derived (key = hex(snu) + 2×0x00, iv = 8×0x00 + hex(snu)[..8]).
        let mut keyfile = [0u8; 32];
        keyfile.copy_from_slice(&mdf[MDF_KEY_OFFSET..MDF_KEY_OFFSET + 32]);
        let mut story_key = [0u8; 16];
        story_key[..14].copy_from_slice(&snu_hex_bytes[..14]);
        let mut story_iv = [0u8; 16];
        story_iv[8..16].copy_from_slice(&snu_hex_bytes[..8]);
        (keyfile, story_key, story_iv)
    } else {
        // fw 2+: story key/IV RAW at 0x4E/0x5E; the `key` file is SNU-derived
        // (the V3 forged-`bt` shape).
        let mut keyfile = [0u8; 32];
        keyfile[..14].copy_from_slice(&snu_hex_bytes[..14]);
        keyfile[24..32].copy_from_slice(&snu_hex_bytes[..8]);
        let mut story_key = [0u8; 16];
        story_key.copy_from_slice(&mdf[MDF_KEY_OFFSET..MDF_KEY_OFFSET + 16]);
        let mut story_iv = [0u8; 16];
        story_iv.copy_from_slice(&mdf[MDF_IV_OFFSET..MDF_IV_OFFSET + 16]);
        (keyfile, story_key, story_iv)
    };

    Some(FlamMdf {
        fw_main,
        snu,
        vid,
        pid,
        keyfile,
        story_key,
        story_iv,
    })
}

/// Decode an ASCII hex string into bytes; `None` for an odd length or a
/// non-hex character (the inverse of [`hexlify`]).
fn unhexlify(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    for pair in s.as_bytes().chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16)? as u8;
        let lo = (pair[1] as char).to_digit(16)? as u8;
        out.push((hi << 4) | lo);
    }
    Some(out)
}

/// Encode bytes as lowercase ASCII hex — the same case `binascii.hexlify`
/// produces, which is what the `key` file and the fw-1 story key carry.
fn hexlify(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The 16-byte-aligned prefix actually ciphered for a file of length `len`:
/// `min(512, len)` rounded DOWN to a multiple of the AES block size. Rounding
/// down (never padding up) keeps the file length unchanged so the region
/// round-trips exactly; the few trailing bytes below the 512 boundary stay
/// plaintext (the device treats them the same way).
fn ciphered_prefix_len(len: usize) -> usize {
    let region = len.min(V3_CIPHER_REGION);
    region - (region % 16)
}

/// Decipher, in place, the ciphered head of a V3 content file. Bytes past the
/// first-512 aligned region are left untouched. A no-op for a file shorter than
/// one AES block.
pub fn v3_decipher_in_place(data: &mut [u8], key: &[u8; AES_KEY_LEN], iv: &[u8; AES_KEY_LEN]) {
    let n = ciphered_prefix_len(data.len());
    if n == 0 {
        return;
    }
    // NoPadding on an exact block-multiple slice never errors.
    let _ =
        Aes128CbcDec::new(key.into(), iv.into()).decrypt_padded_mut::<NoPadding>(&mut data[..n]);
}

/// Cipher, in place, the head of a V3 content file — the exact inverse of
/// [`v3_decipher_in_place`], over the same first-512 aligned region.
pub fn v3_cipher_in_place(data: &mut [u8], key: &[u8; AES_KEY_LEN], iv: &[u8; AES_KEY_LEN]) {
    let n = ciphered_prefix_len(data.len());
    if n == 0 {
        return;
    }
    let _ =
        Aes128CbcEnc::new(key.into(), iv.into()).encrypt_padded_mut::<NoPadding>(&mut data[..n], n);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reverse_bytes_per_u32_swaps_within_each_word() {
        assert_eq!(
            reverse_bytes_per_u32(&[0x96, 0x77, 0x56, 0xd5, 0xd5, 0xd9, 0x15, 0x2a]),
            vec![0xd5, 0x56, 0x77, 0x96, 0x2a, 0x15, 0xd9, 0xd5],
        );
    }

    #[test]
    fn v3_story_key_iv_reads_and_word_swaps_the_md_slots() {
        let mut md = vec![0u8; 0x60];
        md[0x40..0x50].copy_from_slice(&[
            0x96, 0x77, 0x56, 0xd5, 0xd5, 0xd9, 0x15, 0x2a, 0xbf, 0x13, 0x30, 0x00, 0xcd, 0x91,
            0xc0, 0x3b,
        ]);
        md[0x50..0x60].copy_from_slice(&[
            0x06, 0x6b, 0x10, 0x91, 0xf0, 0x57, 0xca, 0x17, 0xcb, 0x2c, 0x4d, 0xd0, 0x45, 0x93,
            0x8d, 0x31,
        ]);
        let (key, iv) = v3_story_key_iv(&md).expect("v7 md carries key+iv");
        assert_eq!(
            key,
            [
                0xd5, 0x56, 0x77, 0x96, 0x2a, 0x15, 0xd9, 0xd5, 0x00, 0x30, 0x13, 0xbf, 0x3b, 0xc0,
                0x91, 0xcd
            ]
        );
        assert_eq!(
            iv,
            [
                0x91, 0x10, 0x6b, 0x06, 0x17, 0xca, 0x57, 0xf0, 0xd0, 0x4d, 0x2c, 0xcb, 0x31, 0x8d,
                0x93, 0x45
            ]
        );
    }

    #[test]
    fn v3_story_key_iv_refuses_a_short_md() {
        assert!(v3_story_key_iv(&[0u8; 0x40]).is_none());
    }

    #[test]
    fn v3_forge_bt_builds_the_snu_marker() {
        let mut md = vec![0u8; 0x60];
        md[0x1A..0x28].copy_from_slice(b"40025040005071");
        let bt = v3_forge_bt(&md).expect("snu present");
        // hexlify(snu)(14) ‖ 10×00 ‖ hexlify(snu)[..8]
        let mut expected = *b"40025040005071\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0040025040";
        assert_eq!(&bt, &expected);
        let _ = &mut expected;
    }

    /// A synthetic 126-byte `.mdf` shaped exactly like the real FLAM's:
    /// 2-byte header, fw block at 2, SNU hex at 0x32, VID/PID at 0x4A/0x4C,
    /// raw story key/IV at 0x4E/0x5E, NULs everywhere else.
    fn make_mdf(fw: &str, snu_hex: &str, key: &[u8; 16], iv: &[u8; 16]) -> Vec<u8> {
        let mut mdf = vec![0u8; 126];
        mdf[0..2].copy_from_slice(&[1, 0]);
        let fw_bytes = fw.as_bytes();
        mdf[2..2 + fw_bytes.len()].copy_from_slice(fw_bytes);
        let snu_bytes = snu_hex.as_bytes();
        mdf[0x32..0x32 + snu_bytes.len()].copy_from_slice(snu_bytes);
        mdf[0x4A..0x4C].copy_from_slice(&[0x3a, 0x30]); // vid 0x303a LE
        mdf[0x4C..0x4E].copy_from_slice(&[0x9e, 0x81]); // pid 0x819e LE
        mdf[0x4E..0x5E].copy_from_slice(key);
        mdf[0x5E..0x6E].copy_from_slice(iv);
        mdf
    }

    #[test]
    fn parses_an_fw2_mdf_with_the_raw_story_key_and_snu_keyfile() {
        let key = [
            0xef, 0x15, 0x57, 0xe6, 0x64, 0xd3, 0xb4, 0xe8, 0xd9, 0x6b, 0xf9, 0xd1, 0x1a, 0x3b,
            0x09, 0x32,
        ];
        let iv = [
            0xff, 0xbf, 0x0c, 0x74, 0x7a, 0x1f, 0x5d, 0xe3, 0x9e, 0x8d, 0x25, 0xf5, 0xd8, 0x68,
            0x6d, 0xb1,
        ];
        let mdf = make_mdf("2.4.2-bc9881da", "30526040005530", &key, &iv);
        let m = parse_flam_mdf(&mdf).expect("fw2 mdf parses");
        assert_eq!(m.fw_main, "2.4.2");
        assert_eq!(m.snu, [0x30, 0x52, 0x60, 0x40, 0x00, 0x55, 0x30]);
        assert_eq!(m.vid, 0x303a);
        assert_eq!(m.pid, 0x819e);
        // keyfile = hex(snu)(14) ‖ 10×00 ‖ hex(snu)[..8] — the forged-bt shape.
        assert_eq!(
            m.keyfile,
            *b"30526040005530\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0030526040"
        );
        // Story key/IV are the RAW .mdf bytes — the import regime swaps them.
        assert_eq!(m.story_key, key);
        assert_eq!(m.story_iv, iv);
        // And the LUNII-regime word-swap is the exact cipher key/IV.
        assert_eq!(
            reverse_bytes_per_u32(&m.story_key),
            vec![
                0xe6, 0x57, 0x15, 0xef, 0xe8, 0xb4, 0xd3, 0x64, 0xd1, 0xf9, 0x6b, 0xd9, 0x32, 0x09,
                0x3b, 0x1a
            ]
        );
        assert_eq!(
            reverse_bytes_per_u32(&m.story_iv),
            vec![
                0x74, 0x0c, 0xbf, 0xff, 0xe3, 0x5d, 0x1f, 0x7a, 0xf5, 0x25, 0x8d, 0x9e, 0xb1, 0x6d,
                0x68, 0xd8
            ]
        );
    }

    #[test]
    fn parses_an_fw1_mdf_with_the_raw_keyfile_and_snu_derived_key_iv() {
        let mdf = make_mdf(
            "main: 1.2.3-abcdef01\ncomm: 1.0.0-00000000",
            "40025040005071",
            &[0xEE; 16],
            &[0xEE; 16],
        );
        let m = parse_flam_mdf(&mdf).expect("fw1 mdf parses");
        assert_eq!(m.fw_main, "1.2.3");
        assert_eq!(m.snu, [0x40, 0x02, 0x50, 0x40, 0x00, 0x50, 0x71]);
        // fw 1: the keyfile is the RAW 32 bytes at 0x4E — never derived.
        assert_eq!(m.keyfile, [0xEE; 32]);
        // And the story key/IV are SNU-derived, exactly as the reference:
        // key = hex(snu) + 2×00, iv = 8×00 + hex(snu)[..8].
        assert_eq!(m.story_key, *b"40025040005071\x00\x00");
        assert_eq!(m.story_iv, *b"\x00\x00\x00\x00\x00\x00\x00\x0040025040");
    }

    #[test]
    fn parses_an_unprefixed_fw_block_and_refuses_unusable_ones() {
        // A bare `<version>-<hash>` (no `main: ` prefix) is the live 2.4.2
        // device's own format — the first line alone decides the cohort.
        let mdf = make_mdf("2.4.2-bc9881da", "30526040005530", &[1; 16], &[2; 16]);
        assert_eq!(parse_flam_mdf(&mdf).expect("parses").fw_main, "2.4.2");
        // An all-NUL firmware block is a usable file shape but no firmware.
        let mut mdf = make_mdf("", "30526040005530", &[1; 16], &[2; 16]);
        mdf[2..50].fill(0);
        assert!(parse_flam_mdf(&mdf).is_none(), "empty fw block refuses");
    }

    #[test]
    fn refuses_a_short_mdf() {
        // One byte short of the fw-2 layout (key+iv ending at 0x6E).
        assert!(parse_flam_mdf(&[0u8; FLAM_MDF_MIN_LEN - 1]).is_none());
        // And a payload that stops right after the SNU (no key fields yet).
        assert!(parse_flam_mdf(&[0u8; 0x4A]).is_none());
    }

    #[test]
    fn refuses_a_mdf_whose_snu_is_not_exactly_seven_bytes() {
        // Odd hex length — the NUL rstrip left 13 chars.
        let mdf = make_mdf("2.4.2-bc9881da", "3052604000553", &[1; 16], &[2; 16]);
        assert!(parse_flam_mdf(&mdf).is_none(), "odd-length snu refuses");
        // A full 24-char field is 12 bytes — not a 7-byte SNU.
        let mdf = make_mdf(
            "2.4.2-bc9881da",
            "30526040005530aabbccdd",
            &[1; 16],
            &[2; 16],
        );
        assert!(parse_flam_mdf(&mdf).is_none(), "12-byte snu refuses");
        // Non-hex characters refuse.
        let mdf = make_mdf("2.4.2-bc9881da", "zz526040005530", &[1; 16], &[2; 16]);
        assert!(parse_flam_mdf(&mdf).is_none(), "non-hex snu refuses");
    }

    #[test]
    fn cipher_then_decipher_is_identity_and_leaves_the_tail_untouched() {
        let key = [7u8; 16];
        let iv = [9u8; 16];
        // 540 bytes like a real `ri`: first 512 ciphered, last 28 plaintext.
        let original: Vec<u8> = (0..540u32).map(|i| (i * 7 % 256) as u8).collect();
        let mut buf = original.clone();
        v3_cipher_in_place(&mut buf, &key, &iv);
        // The first block changed; the tail (past 512) is byte-identical.
        assert_ne!(buf[..16], original[..16]);
        assert_eq!(&buf[512..], &original[512..]);
        v3_decipher_in_place(&mut buf, &key, &iv);
        assert_eq!(buf, original, "cipher∘decipher round-trips exactly");
    }

    #[test]
    fn a_file_shorter_than_one_block_is_left_as_is() {
        let key = [1u8; 16];
        let iv = [2u8; 16];
        let mut buf = vec![0xAB; 10];
        let before = buf.clone();
        v3_cipher_in_place(&mut buf, &key, &iv);
        assert_eq!(buf, before, "nothing is ciphered below one AES block");
    }

    /// Empirical ground-truth check against a REAL device (read-only): point
    /// `RUSTORY_TEST_MD` at the device `.md` and `RUSTORY_TEST_RI` at the `ri`
    /// of a **custom / tool-written** pack; deciphering its first 512 bytes with
    /// the `.md` key/IV must yield a resource index beginning with the ASCII
    /// marker `"000"`. NOTE: an OFFICIAL store-bought pack won't match — it uses
    /// a per-story key wrapped (under the hardware device key) in its `bt`, not
    /// the `.md` content key. Confirmed against a real V3 (FW 3.3.3) custom pack.
    /// Ignored by default (needs a real device).
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_MD + RUSTORY_TEST_RI to a real device's CUSTOM pack"]
    fn deciphers_a_real_device_ri_to_the_000_marker() {
        let md = std::fs::read(std::env::var("RUSTORY_TEST_MD").expect("RUSTORY_TEST_MD"))
            .expect("read .md");
        let mut ri = std::fs::read(std::env::var("RUSTORY_TEST_RI").expect("RUSTORY_TEST_RI"))
            .expect("read ri");
        let (key, iv) = v3_story_key_iv(&md).expect("v7 md");
        v3_decipher_in_place(&mut ri, &key, &iv);
        let head = String::from_utf8_lossy(&ri[..16.min(ri.len())]);
        eprintln!("[cipher-smoke] deciphered ri head = {head:?}");
        assert!(
            ri.starts_with(b"000"),
            "a correctly deciphered ri begins with the ASCII '000' marker; got {:?}",
            &ri[..8.min(ri.len())]
        );
    }

    /// Empirical ground truth against a REAL FLAM (read-only): point
    /// `RUSTORY_TEST_MDF` at the device `.mdf`. The expected values are the
    /// live fw 2.4.2 FLAM this feature was validated on (SNU
    /// `30 52 60 40 00 55 30`): a bare `2.4.2-bc9881da` firmware block (no
    /// `main: ` prefix), VID/PID `0x303a`/`0x819e`, the SNU-derived `key`
    /// file, and the raw story key/IV whose word-swapped form is what the
    /// import regime ciphers with. Ignored by default (needs a real FLAM).
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_MDF to a real FLAM's .mdf"]
    fn parses_a_real_flam_mdf() {
        let mdf = std::fs::read(std::env::var("RUSTORY_TEST_MDF").expect("RUSTORY_TEST_MDF"))
            .expect("read .mdf");
        let m = parse_flam_mdf(&mdf).expect("live .mdf parses");
        eprintln!(
            "[mdf-smoke] fw {} snu {:02x?} vid 0x{:04x} pid 0x{:04x}",
            m.fw_main, m.snu, m.vid, m.pid
        );
        assert_eq!(m.fw_main, "2.4.2", "bare fw block, hash stripped");
        assert_eq!(m.snu, [0x30, 0x52, 0x60, 0x40, 0x00, 0x55, 0x30]);
        assert_eq!(m.vid, 0x303a);
        assert_eq!(m.pid, 0x819e);
        assert_eq!(
            m.keyfile,
            *b"30526040005530\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0030526040"
        );
        assert_eq!(
            m.story_key,
            [
                0xef, 0x15, 0x57, 0xe6, 0x64, 0xd3, 0xb4, 0xe8, 0xd9, 0x6b, 0xf9, 0xd1, 0x1a, 0x3b,
                0x09, 0x32
            ]
        );
        assert_eq!(
            m.story_iv,
            [
                0xff, 0xbf, 0x0c, 0x74, 0x7a, 0x1f, 0x5d, 0xe3, 0x9e, 0x8d, 0x25, 0xf5, 0xd8, 0x68,
                0x6d, 0xb1
            ]
        );
        // The LUNII import regime word-swaps both at cipher time.
        assert_eq!(
            reverse_bytes_per_u32(&m.story_key),
            vec![
                0xe6, 0x57, 0x15, 0xef, 0xe8, 0xb4, 0xd3, 0x64, 0xd1, 0xf9, 0x6b, 0xd9, 0x32, 0x09,
                0x3b, 0x1a
            ]
        );
        assert_eq!(
            reverse_bytes_per_u32(&m.story_iv),
            vec![
                0x74, 0x0c, 0xbf, 0xff, 0xe3, 0x5d, 0x1f, 0x7a, 0xf5, 0x25, 0x8d, 0x9e, 0xb1, 0x6d,
                0x68, 0xd8
            ]
        );
    }
}
