//! Lunii **V1/V2** pack ciphering (pure bytes-in/bytes-out, no I/O).
//!
//! V1/V2 firmware ciphers only the **first 512 bytes** of each pack content
//! file — the `li` / `ri` / `si` tables and every `rf/` / `sf/` media — with
//! **XXTEA**, under ONE key shared by every Lunii V1 and V2 (the "generic
//! key"). A pack exported from such a device is therefore decipherable
//! without ever touching the device; `ni` and `nm` stay in the clear. The
//! per-DEVICE key (which wraps the V1/V2 `bt` authorization file) is a
//! different matter: Rustory re-ciphers its sends for V3 targets — the
//! device's own AES key from the `.md`, see [`cipher`](super::cipher).
//!
//! XXTEA as Lunii applies it — cross-checked against the PyPI `xxtea`
//! 3.6.0 C source (`xxtea.c`: little-endian words, the no-padding contract,
//! `rounds` counting the btea loop iterations) and against Lunii.QT
//! (`pkg/api/stories.py` `xxtea_cipher` / `xxtea_decipher` and
//! `lunii_tea_rounds`), and validated byte-for-byte against a REAL store
//! pack ("Brigade Anti-Monstres", exported from a V2 device) by
//! `deciphers_and_re_ciphers_the_real_store_pack_table`:
//!
//! - words are 32-bit, little-endian in memory; the key is 16 bytes
//!   (four words);
//! - NO padding: the ciphered region is a whole number of words, at least
//!   two — a file shorter than 8 bytes is untouched, a file's region is
//!   `min(512, len)` rounded DOWN to that contract;
//! - the loop runs `1 + 52 / words` iterations (integer division) — NOT
//!   the classic `6 + 52/n`: ONE iteration for a full 512-byte region;
//! - bytes past the region are plaintext and stay untouched.
//!
//! The per-DEVICE key (which wraps the `bt` authorization file of every
//! pack sent to THAT device) is derived from the device's `.md`, under
//! the same generic key: [`v1_v2_device_key`].

/// Bytes ciphered at the head of a V1/V2 content file; the rest is
/// plaintext.
pub const V1_V2_CIPHER_REGION: usize = 512;

/// The key EVERY Lunii V1 and V2 ciphers its packs with — four 32-bit
/// words, little-endian: `0x91BD7A0A 0xA75440A9 0xBBD49D6C 0xE0DCC0E3`.
pub const LUNII_V1_V2_GENERIC_KEY: [u8; 16] = [
    0x0A, 0x7A, 0xBD, 0x91, 0xA9, 0x40, 0x54, 0xA7, 0x6C, 0x9D, 0xD4, 0xBB, 0xE3, 0xC0, 0xDC, 0xE0,
];

const DELTA: u32 = 0x9E37_79B9;

/// The one XXTEA mixing function (`sumv`, the previous word, the current
/// word, the position, the branch, the key).
#[inline]
fn mx(sumv: u32, y: u32, z: u32, p: u32, e: u32, key: &[u32; 4]) -> u32 {
    (((z >> 5) ^ (y << 2)).wrapping_add((y >> 3) ^ (z << 4)))
        ^ ((sumv ^ y).wrapping_add(key[((p & 3) ^ e) as usize] ^ z))
}

/// The btea pass over `words` (at least two), `rounds` loop iterations, in
/// place — Lunii's XXTEA, cipher or decipher.
fn btea(words: &mut [u32], key: &[u32; 4], rounds: u32, decrypt: bool) {
    let n = words.len();
    debug_assert!(n >= 2);
    if decrypt {
        let mut sumv = rounds.wrapping_mul(DELTA);
        let mut y = words[0];
        for _ in 0..rounds {
            let e = (sumv >> 2) & 3;
            let mut p = n as u32 - 1;
            while p > 0 {
                let z = words[p as usize - 1];
                words[p as usize] = words[p as usize].wrapping_sub(mx(sumv, y, z, p, e, key));
                y = words[p as usize];
                p -= 1;
            }
            let z = words[n - 1];
            words[0] = words[0].wrapping_sub(mx(sumv, y, z, 0, e, key));
            y = words[0];
            sumv = sumv.wrapping_sub(DELTA);
        }
    } else {
        let mut sumv = 0u32;
        let mut z = words[n - 1];
        for _ in 0..rounds {
            sumv = sumv.wrapping_add(DELTA);
            let e = (sumv >> 2) & 3;
            let mut p = 0u32;
            while p < n as u32 - 1 {
                let y = words[p as usize + 1];
                words[p as usize] = words[p as usize].wrapping_add(mx(sumv, y, z, p, e, key));
                z = words[p as usize];
                p += 1;
            }
            let y = words[0];
            let p = n as u32 - 1;
            words[p as usize] = words[p as usize].wrapping_add(mx(sumv, y, z, p, e, key));
            z = words[p as usize];
        }
    }
}

/// The 16-byte key as its four little-endian words.
fn key_words(key: &[u8; 16]) -> [u32; 4] {
    let mut words = [0u32; 4];
    for (word, bytes) in words.iter_mut().zip(key.chunks_exact(4)) {
        *word = u32::from_le_bytes(bytes.try_into().expect("four bytes"));
    }
    words
}

/// The length of the ciphered region of a file of `len` bytes:
/// `min(512, len)` rounded DOWN to the no-padding contract (a whole number
/// of words, at least two); `0` for a file shorter than 8 bytes. Rounding
/// down (never padding up) keeps the file length unchanged so the region
/// round-trips exactly; the trailing bytes below the region stay plaintext
/// (the device treats them the same way).
pub fn v1_v2_ciphered_prefix_len(len: usize) -> usize {
    let region = len.min(V1_V2_CIPHER_REGION);
    let words = region / 4;
    if words < 2 {
        0
    } else {
        words * 4
    }
}

/// The loop iterations Lunii runs for a region of `words` words — Lunii.QT's
/// `lunii_tea_rounds` (integer division; ONE iteration for a full
/// 512-byte region).
fn v1_v2_rounds(words: usize) -> u32 {
    1 + 52 / words as u32
}

/// Decipher, in place, the ciphered head of a V1/V2 content file under
/// `key` — the exact inverse of [`v1_v2_cipher_in_place`], over the same
/// region. A no-op for a file with no region (under 8 bytes).
pub fn v1_v2_decipher_in_place(data: &mut [u8], key: &[u8; 16]) {
    let n = v1_v2_ciphered_prefix_len(data.len());
    if n == 0 {
        return;
    }
    let mut words = [0u32; V1_V2_CIPHER_REGION / 4];
    let words = &mut words[..n / 4];
    for (word, bytes) in words.iter_mut().zip(data[..n].chunks_exact(4)) {
        *word = u32::from_le_bytes(bytes.try_into().expect("four bytes"));
    }
    btea(words, &key_words(key), v1_v2_rounds(n / 4), true);
    for (bytes, word) in data[..n].chunks_exact_mut(4).zip(words) {
        bytes.copy_from_slice(&word.to_le_bytes());
    }
}

/// The per-DEVICE 16-byte key of a V1/V2, derived from its `.md`: the
/// 256-byte block at `0x100..0x200` is deciphered under the key every
/// V1 and V2 shares (64 words, ONE iteration — that region's round count),
/// and the device key is the deciphered block with its two 8-byte halves
/// swapped. It wraps the `bt` authorization file of every pack the device
/// receives (the device checks `decipher(bt, device_key) == ri[0..64]`).
///
/// Cross-checked against Lunii.QT's `__md1to5_parse` (`dec =
/// xxtea.decrypt(md[0x100:0x200], lunii_generic_key, padding=False,
/// rounds=lunii_tea_rounds(…))`, `device_key = dec[8:16] + dec[0:8]` —
/// the same no-padding contract this module implements). `None` when the
/// `.md` does not carry the 512-byte V1/V2 layout — the version byte is
/// NOT judged here: the cohort is classified upstream, and the layout is
/// what the derivation needs.
pub fn v1_v2_device_key(md: &[u8]) -> Option<[u8; 16]> {
    let mut block: [u8; 256] = md.get(0x100..0x200)?.try_into().ok()?;
    v1_v2_decipher_in_place(&mut block, &LUNII_V1_V2_GENERIC_KEY);
    let mut key = [0u8; 16];
    key[..8].copy_from_slice(&block[8..16]);
    key[8..].copy_from_slice(&block[0..8]);
    Some(key)
}

/// Cipher, in place, the head of a V1/V2 content file under `key` — the
/// exact inverse of [`v1_v2_decipher_in_place`], over the same region. A
/// no-op for a file with no region (under 8 bytes).
pub fn v1_v2_cipher_in_place(data: &mut [u8], key: &[u8; 16]) {
    let n = v1_v2_ciphered_prefix_len(data.len());
    if n == 0 {
        return;
    }
    let mut words = [0u32; V1_V2_CIPHER_REGION / 4];
    let words = &mut words[..n / 4];
    for (word, bytes) in words.iter_mut().zip(data[..n].chunks_exact(4)) {
        *word = u32::from_le_bytes(bytes.try_into().expect("four bytes"));
    }
    btea(words, &key_words(key), v1_v2_rounds(n / 4), false);
    for (bytes, word) in data[..n].chunks_exact_mut(4).zip(words) {
        bytes.copy_from_slice(&word.to_le_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `hex` as bytes — the ground-truth vectors are stored compactly.
    fn hex_bytes(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex"))
            .collect()
    }

    /// `data` with a deterministic pseudo-content (no two sizes share the
    /// same bytes, the head is never all zero).
    fn content(len: usize) -> Vec<u8> {
        (0..len as u32)
            .map(|i| (i.wrapping_mul(31) ^ 0x5A) as u8)
            .collect()
    }

    /// The ground truth: the `ri` table of a REAL store pack ("Brigade
    /// Anti-Monstres", pack `80434b6b-bb65-4e37-b548-cdc745c60b41`,
    /// exported from a V2 device) — as the device held it, 648 bytes: the
    /// 512-byte ciphered region of 54 `NNN\XXXXXXXX` entries (the first,
    /// `000\732EFBA1`) plus the plaintext tail (the last three entries).
    const REAL_RI_CIPHERED: &str = concat!(
        "7e5376f2ee47f566cea6c792607e9f83956836285c38c9a0",
        "b3af526b9b8b892c0770e0a2cf318f65486e31c7868e16ff",
        "4788d561e7a5dec243ea6fcccc4aa6f675ef6e9b45127f4e",
        "c0cbb8907bea3d3a1c53c99c1f63c210eb4d841ee7236661",
        "699a6cdf11801868a8895a7d41785975a85311f66e8f0b7d",
        "e2ae5393a51d4716135333c74705c0e8951d570e7f37e478",
        "8cdae38b113dd33de0d1ca6a17ad7d6688d94eef9f69f2d9",
        "d95fe2dfb7b19592df32c0c17fd5969b7560f172ac6c7d30",
        "d09ff545619d8810fa969e7151de3fce19b1a1c68e965763",
        "abf39fef73e63b22b67b4103a29cd3be0e96384ba88022bd",
        "ac6b8161c7da68b5200ded7a8dbbfc60ba23f9a397ac11e5",
        "86f83e8736f5a5af5c3636f56510c2f06638441861e921b1",
        "a39797c1554cfa0553eca4d76bc5411d3585520c945efac3",
        "b43f486709fb10658697fca34c44d2b67e7ed82dbea1723d",
        "1cb6caf0802bcb00f302cd6abc4a126b51a6072568014a7e",
        "1d24978bc1f103ff959068ba91d8dfc6bb7afd5a939308db",
        "4052b8f83bb60589d37de91067548110a00091cb3c9e9e09",
        "ff85518e71dd99451a878b3b31d8835fdddf73dd1af50ea3",
        "3d510d13fa465cc52a43f50850e997656cccdaeea5b31ec2",
        "1501c24f023ae05d06c8d31f7b604acc40f60bc13c4597eb",
        "b20e19c9781650f147585ceccce7afb7be3bd1a0297581c0",
        "c652467e7e8a3bc3463841303030305c3044423633303738",
        "3030305c44334230323639303030305c4332433632344438",
        "3030305c43333545363437433030305c3745373334413543",
        "3030305c30303546454233363030305c3435334246433532",
        "3030305c45353345313231353030305c3042463132383435",
        "3030305c42443544323536453030305c3342384433393343",
    );

    /// The same `ri` in the clear — what the decipher must give back.
    const REAL_RI_PLAIN: &str = concat!(
        "3030305c37333245464241313030305c4646414537453530",
        "3030305c42463130354339353030305c4236394134383031",
        "3030305c32364146304346443030305c3743394237424142",
        "3030305c30354136334130423030305c4542344639364539",
        "3030305c39423345364137373030305c3943373237353442",
        "3030305c44343246423443373030305c4632344538464344",
        "3030305c37333841463139413030305c3037383439333333",
        "3030305c33464334383646453030305c3636413730453230",
        "3030305c44333736453235413030305c3039363431374133",
        "3030305c42453146353642413030305c3830393042354638",
        "3030305c44313442463241463030305c3035443636413338",
        "3030305c44313236304146433030305c4539374330464232",
        "3030305c42314433434245443030305c3041444434393532",
        "3030305c38464241464542353030305c4235384245343632",
        "3030305c46364535423646463030305c3645463235304234",
        "3030305c37364534434139463030305c4631453243383031",
        "3030305c39363736363743463030305c4643363835413745",
        "3030305c38353534333038363030305c4543453331424534",
        "3030305c46334443463831453030305c4337323334323134",
        "3030305c36364533453045303030305c4331343732443231",
        "3030305c34454234454437353030305c3345333844313842",
        "3030305c33323742463841303030305c3044423633303738",
        "3030305c44334230323639303030305c4332433632344438",
        "3030305c43333545363437433030305c3745373334413543",
        "3030305c30303546454233363030305c3435334246433532",
        "3030305c45353345313231353030305c3042463132383435",
        "3030305c42443544323536453030305c3342384433393343",
    );

    #[test]
    fn the_generic_key_carries_its_documented_words() {
        assert_eq!(&LUNII_V1_V2_GENERIC_KEY[..4], &0x91BD7A0A_u32.to_le_bytes());
        assert_eq!(
            &LUNII_V1_V2_GENERIC_KEY[4..8],
            &0xA75440A9_u32.to_le_bytes()
        );
        assert_eq!(
            &LUNII_V1_V2_GENERIC_KEY[8..12],
            &0xBBD49D6C_u32.to_le_bytes()
        );
        assert_eq!(
            &LUNII_V1_V2_GENERIC_KEY[12..],
            &0xE0DCC0E3_u32.to_le_bytes()
        );
    }

    #[test]
    fn the_ciphered_prefix_is_the_region_lunii_ciphers() {
        // Under 8 bytes: no region at all (the no-padding contract needs
        // two words).
        assert_eq!(v1_v2_ciphered_prefix_len(0), 0);
        assert_eq!(v1_v2_ciphered_prefix_len(7), 0);
        // 8 and up: rounded DOWN to a whole number of words…
        assert_eq!(v1_v2_ciphered_prefix_len(8), 8);
        assert_eq!(v1_v2_ciphered_prefix_len(11), 8);
        assert_eq!(v1_v2_ciphered_prefix_len(12), 12);
        assert_eq!(v1_v2_ciphered_prefix_len(500), 500);
        assert_eq!(v1_v2_ciphered_prefix_len(501), 500);
        assert_eq!(v1_v2_ciphered_prefix_len(511), 508);
        // …and capped at 512.
        assert_eq!(v1_v2_ciphered_prefix_len(512), 512);
        assert_eq!(v1_v2_ciphered_prefix_len(648), 512);
        assert_eq!(v1_v2_ciphered_prefix_len(1 << 20), 512);
    }

    #[test]
    fn cipher_then_decipher_is_identity_and_leaves_the_tail_untouched() {
        let key = LUNII_V1_V2_GENERIC_KEY;
        for len in [
            0, 1, 7, 8, 9, 12, 100, 255, 256, 260, 500, 501, 511, 512, 513, 648, 1000, 4096,
        ] {
            let original = content(len);
            let mut buf = original.clone();
            v1_v2_cipher_in_place(&mut buf, &key);
            let region = v1_v2_ciphered_prefix_len(len);
            if region > 0 {
                assert_ne!(
                    &buf[..region],
                    &original[..region],
                    "len {len}: the region changed"
                );
            }
            assert_eq!(
                &buf[region..],
                &original[region..],
                "len {len}: the tail untouched"
            );
            v1_v2_decipher_in_place(&mut buf, &key);
            assert_eq!(
                buf, original,
                "len {len}: cipher∘decipher round-trips exactly"
            );
        }
    }

    #[test]
    fn a_file_under_the_contract_is_left_as_is() {
        for len in [0, 1, 3, 7] {
            let before = content(len);
            let mut buf = before.clone();
            v1_v2_cipher_in_place(&mut buf, &LUNII_V1_V2_GENERIC_KEY);
            assert_eq!(
                buf, before,
                "len {len}: nothing is ciphered under two words"
            );
        }
    }

    #[test]
    fn a_wrong_key_gives_other_bytes() {
        let mut buf = content(648);
        v1_v2_cipher_in_place(&mut buf, &[0u8; 16]);
        assert_ne!(&buf[..512], &content(648)[..512]);
    }

    /// The ground truth — the `ri` of a REAL store pack, as its V2 device
    /// held it, through this cipher: deciphering the ciphered file gives
    /// the clear table byte-for-byte (54 well-formed entries, opening
    /// `000\732EFBA1`), and re-ciphering the clear table gives the
    /// ciphered file byte-for-byte.
    #[test]
    fn deciphering_the_real_store_pack_table_yields_the_clear_entries() {
        let ciphered = hex_bytes(REAL_RI_CIPHERED);
        let plain = hex_bytes(REAL_RI_PLAIN);
        assert_eq!(ciphered.len(), 648);
        assert_eq!(
            ciphered[512..],
            plain[512..],
            "the tail past 512 is already clear"
        );

        let mut got = ciphered.clone();
        v1_v2_decipher_in_place(&mut got, &LUNII_V1_V2_GENERIC_KEY);
        assert_eq!(
            got, plain,
            "the real ciphered ri deciphers to the real clear ri"
        );
        assert!(
            got.starts_with(b"000\\732EFBA1"),
            "the first entry of the table"
        );
        // Every one of the 54 entries is `NNN\XXXXXXXX`.
        let entries: Vec<&[u8]> = got.chunks_exact(12).collect();
        assert_eq!(entries.len(), 54);
        assert!(entries.iter().all(|e| e[..3].iter().all(u8::is_ascii_digit)
            && e[3] == b'\\'
            && e[4..].iter().all(u8::is_ascii_hexdigit)));

        // The exact inverse on the real bytes.
        let mut re = plain.clone();
        v1_v2_cipher_in_place(&mut re, &LUNII_V1_V2_GENERIC_KEY);
        assert_eq!(
            re, ciphered,
            "re-ciphering the clear ri reproduces the device bytes"
        );
    }

    /// A 512-byte V1/V2-shaped `.md` holding `device_key` the way the
    /// devices hold it: the 256-byte block at `0x100` ciphered under the
    /// generic key, the two 8-byte halves of the key swapped in place.
    /// The remaining block bytes are deterministic pseudo-content, so the
    /// derivation is exercised over the WHOLE ciphered block.
    fn v1v2_md_with_key(device_key: &[u8; 16], version_byte: u8) -> Vec<u8> {
        let mut block = [0u8; 256];
        block[0..8].copy_from_slice(&device_key[8..16]);
        block[8..16].copy_from_slice(&device_key[0..8]);
        for (i, byte) in block[16..].iter_mut().enumerate() {
            *byte = (i as u8).wrapping_mul(7).wrapping_add(1);
        }
        v1_v2_cipher_in_place(&mut block, &LUNII_V1_V2_GENERIC_KEY);
        let mut md = vec![0u8; 512];
        md[0] = version_byte;
        md[0x100..0x200].copy_from_slice(&block);
        md
    }

    #[test]
    fn the_device_key_is_derived_from_the_md_block_under_the_generic_key() {
        let key = [
            0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE,
            0xFF, 0x0F,
        ];
        // Every version byte of the V1/V2 cohorts (3 and 6 — the
        // derivation does not judge it, but a real device carries one).
        for version in [3u8, 6] {
            let md = v1v2_md_with_key(&key, version);
            assert_eq!(
                v1_v2_device_key(&md),
                Some(key),
                "version byte {version} derives the key"
            );
        }
    }

    #[test]
    fn the_device_key_refuses_a_md_without_the_512_byte_v1v2_layout() {
        let key = [7u8; 16];
        // Exactly one byte short of the key block.
        let md = v1v2_md_with_key(&key, 3);
        assert_eq!(v1_v2_device_key(&md[..0x1FF]), None);
        // The V3 layout (112 / 128 bytes): the block is not there.
        assert_eq!(v1_v2_device_key(&[7; 112]), None);
        assert_eq!(v1_v2_device_key(&[7; 128]), None);
        // Empty.
        assert_eq!(v1_v2_device_key(&[]), None);
    }

    #[test]
    fn two_devices_with_different_md_blocks_derive_different_keys() {
        let md_one = v1v2_md_with_key(&[1; 16], 3);
        let md_two = v1v2_md_with_key(&[2; 16], 6);
        assert_ne!(
            v1_v2_device_key(&md_one),
            v1_v2_device_key(&md_two),
            "the key is per device, never the generic one"
        );
    }
}
