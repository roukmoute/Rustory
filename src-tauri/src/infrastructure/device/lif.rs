//! Encode a FLAM `img/thumbnail.lif` from the source's `thumbnail.png` —
//! the picture the FLAM library shows for a story.
//!
//! LIF ("LIFF", the Lunii Image File Format) is a QOI fork: a 13-byte
//! header (`"liff"`, BE width/height, the channel byte `0xA2` = RGB565),
//! a byte-aligned chunk stream, and an 8-byte end marker (7×`0x00` +
//! `0x01`). This encoder follows the STUdio-tool reference (Lunii.QT
//! `convert_image.py image_to_liff`) byte for byte:
//!
//! 1. **resize** — the reference fits the source into a 104×104 box with
//!    PIL `thumbnail((104, 104), BICUBIC)`: shrink only, aspect kept. The
//!    `image` crate's CatmullRom filter does the same job (the closest
//!    cubic in the tree; the two filters differ by interpolation error
//!    only, which the lossless stream then freezes);
//! 2. **per pixel** — `0xFE` (the 8-bit literal-RGB chunk tag) followed by
//!    the 5/6/5 RGB value as TWO LSB-FIRST bytes, exactly the reference's
//!    `pixel_toRGB565` (`value.to_bytes(2, 'little')` — the byte order the
//!    FLAM itself reads, "to reproduce the same error as on FLAM"); the
//!    alpha channel is DROPPED, never premultiplied;
//! 3. **footer** — the 8-byte end marker.
//!
//! All-`0xFE` (one literal per pixel, no run/index/diff compression) is a
//! valid stream the device reads: the reference emits exactly this, and
//! the store-synced stories on a real FLAM carry COMPRESSED streams of
//! the same chunks (runs plus a minority of `0xFE` literals), so the
//! decoder handles both. Nothing of the reference's PIL `getdata()` mode
//! quirks is replicated: any PNG the `image` crate decodes (RGB, RGBA,
//! gray, palette) is first brought to RGBA8, which is what the reference
//! would have read for the modes it supports.
//!
//! The pure function here takes PNG BYTES: the send engine hands it the
//! source's `thumbnail.png` and writes the result verbatim (no ciphering —
//! on the FLAM the thumbnail, like `info` and `key`, is a RAW file).

use image::{imageops, imageops::FilterType, load_from_memory, RgbaImage};

/// The max edge of a FLAM thumbnail — the reference's
/// `thumbnail((104, 104))` box. A source already within the box is never
/// upscaled.
pub const FLAM_THUMBNAIL_MAX_EDGE: u32 = 104;

/// The channel byte of the LIF header: RGB565 (`lif.h`: "A2 = RGB565").
const LIF_CHANNEL_RGB565: u8 = 0xA2;

/// Why the source's thumbnail could not become a LIF.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifError {
    /// The bytes are not a decodable image.
    UnreadableImage,
}

/// Encode `png` into FLAM `thumbnail.lif` bytes per the module contract.
/// `Err` when the bytes are not a decodable image (the caller decides what
/// a broken OPTIONAL thumbnail means — the send skips it, the story goes on).
pub fn encode_flam_thumbnail_lif(png: &[u8]) -> Result<Vec<u8>, LifError> {
    let decoded = load_from_memory(png).map_err(|_| LifError::UnreadableImage)?;
    let rgba: RgbaImage = decoded.to_rgba8();

    // Fit the 104×104 box, shrink only, aspect kept — the reference's
    // `thumbnail((104, 104))`: the ratio is the min over BOTH edges, the
    // sizes are truncated (PIL `int`), and no upscale happens at all.
    let width = rgba.width();
    let height = rgba.height();
    let (width, height, pixels) =
        if width > FLAM_THUMBNAIL_MAX_EDGE || height > FLAM_THUMBNAIL_MAX_EDGE {
            let ratio = (FLAM_THUMBNAIL_MAX_EDGE as f64 / width as f64)
                .min(FLAM_THUMBNAIL_MAX_EDGE as f64 / height as f64);
            let resized = imageops::resize(
                &rgba,
                (width as f64 * ratio) as u32,
                (height as f64 * ratio) as u32,
                FilterType::CatmullRom,
            );
            (resized.width(), resized.height(), resized)
        } else {
            (width, height, rgba)
        };

    let mut out = Vec::with_capacity(13 + (width * height) as usize * 3 + 8);
    out.extend_from_slice(b"liff");
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.push(LIF_CHANNEL_RGB565);

    for pixel in pixels.pixels() {
        // The reference's pixel_toRGB565: truncate to 5/6 bits, pack
        // (r5<<11)|(g6<<5)|b5, two bytes LSB-first. Alpha is ignored.
        let r5 = (pixel[0] as u32 * 32) / 256;
        let g6 = (pixel[1] as u32 * 64) / 256;
        let b5 = (pixel[2] as u32 * 32) / 256;
        let value = ((r5 << 11) | (g6 << 5) | b5) as u16;
        out.push(0xFE);
        out.extend_from_slice(&value.to_le_bytes());
    }

    // The end marker: seven zero bytes, then one.
    out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use image::{ImageEncoder, ImageFormat};

    use super::*;

    /// Encode `rgba` to PNG bytes in memory.
    fn png_of(rgba: &RgbaImage) -> Vec<u8> {
        let mut cursor = std::io::Cursor::new(Vec::new());
        rgba.write_to(&mut cursor, ImageFormat::Png)
            .expect("png encodes");
        cursor.into_inner()
    }

    /// The 2×2 RGB565 corner cases: top row red/green, bottom row
    /// blue/black.
    fn corner_case_image() -> RgbaImage {
        let mut rgba = RgbaImage::new(2, 2);
        rgba.put_pixel(0, 0, image::Rgba([255, 0, 0, 255]));
        rgba.put_pixel(1, 0, image::Rgba([0, 255, 0, 255]));
        rgba.put_pixel(0, 1, image::Rgba([0, 0, 255, 255]));
        rgba.put_pixel(1, 1, image::Rgba([0, 0, 0, 255]));
        rgba
    }

    #[test]
    fn encodes_each_pixel_as_a_fe_literal_in_lsb_first_rgb565() {
        let lif = encode_flam_thumbnail_lif(&png_of(&corner_case_image())).expect("decodes");

        // Header: magic, 2 BE, 2 BE, the RGB565 channel byte.
        assert_eq!(&lif[0..13], b"liff\x00\x00\x00\x02\x00\x00\x00\x02\xA2");

        // 4 pixels × 3 bytes + the 8-byte end marker, nothing else.
        assert_eq!(lif.len(), 13 + 4 * 3 + 8);

        // red 255,0,0 → r5=31, g6=0, b5=0 → (31<<11)|0|0 = 0xF800
        // → two LSB-first bytes 0x00 0xF8, under the 0xFE literal tag.
        assert_eq!(&lif[13..16], &[0xFE, 0x00, 0xF8]);
        // green 0,255,0 → r5=0, g6=63, b5=0 → 0x07E0 → 0xE0 0x07.
        assert_eq!(&lif[16..19], &[0xFE, 0xE0, 0x07]);
        // blue 0,0,255 → r5=0, g6=0, b5=31 → 0x001F → 0x1F 0x00.
        assert_eq!(&lif[19..22], &[0xFE, 0x1F, 0x00]);
        // black 0,0,0 → 0x0000 → 0x00 0x00.
        assert_eq!(&lif[22..25], &[0xFE, 0x00, 0x00]);

        // The end marker.
        assert_eq!(&lif[25..], &[0, 0, 0, 0, 0, 0, 0, 1]);
    }

    #[test]
    fn alpha_is_dropped_never_premultiplied() {
        // A fully transparent green pixel (0,255,0,α=0) must encode like
        // OPAQUE green (0x07E0) — the reference's pixel_toRGB565 ignores
        // the alpha, it never multiplies it into black.
        let mut rgba = RgbaImage::new(1, 1);
        rgba.put_pixel(0, 0, image::Rgba([0, 255, 0, 0]));
        let lif = encode_flam_thumbnail_lif(&png_of(&rgba)).expect("decodes");
        assert_eq!(&lif[13..16], &[0xFE, 0xE0, 0x07]);
    }

    #[test]
    fn a_source_within_the_box_is_never_resized() {
        let lif = encode_flam_thumbnail_lif(&png_of(&corner_case_image())).expect("decodes");
        assert_eq!(&lif[4..8], &2u32.to_be_bytes(), "width stays 2");
        assert_eq!(&lif[8..12], &2u32.to_be_bytes(), "height stays 2");
    }

    #[test]
    fn an_overlong_source_is_fitted_to_the_104_box_shrink_only() {
        // 320×240 (the Alma thumbnail's own size): the ratio is
        // min(104/320, 104/240) = 0.325 → 104×78 (truncated).
        let rgba = RgbaImage::from_pixel(320, 240, image::Rgba([10, 20, 30, 255]));
        let lif = encode_flam_thumbnail_lif(&png_of(&rgba)).expect("decodes");
        let width = u32::from_be_bytes(lif[4..8].try_into().expect("4 bytes"));
        let height = u32::from_be_bytes(lif[8..12].try_into().expect("4 bytes"));
        assert_eq!((width, height), (104, 78));
        // 13 + 104×78×3 + 8 bytes, and every pixel a literal.
        assert_eq!(lif.len(), 13 + (104 * 78) as usize * 3 + 8);
    }

    /// Empirical ground truth against the REFERENCE TOOL (Lunii.QT
    /// `convert_image.py image_to_liff`): point `RUSTORY_TEST_LIF_PNG` at
    /// a source PNG WITHIN the 104×104 box (no resize — the two tools
    /// then differ only in their PNG reader, which is byte-transparent)
    /// and `RUSTORY_TEST_LIF_EXPECTED` at the reference's LIF output for
    /// it; the encoder must match it byte for byte. Ignored by default.
    #[test]
    #[ignore = "manual: set RUSTORY_TEST_LIF_PNG + RUSTORY_TEST_LIF_EXPECTED"]
    fn encodes_exactly_like_the_reference_for_a_within_box_source() {
        let png =
            std::fs::read(std::env::var("RUSTORY_TEST_LIF_PNG").expect("RUSTORY_TEST_LIF_PNG"))
                .expect("read png");
        let expected = std::fs::read(
            std::env::var("RUSTORY_TEST_LIF_EXPECTED").expect("RUSTORY_TEST_LIF_EXPECTED"),
        )
        .expect("read expected");
        let lif = encode_flam_thumbnail_lif(&png).expect("encodes");
        assert_eq!(
            lif, expected,
            "[lif-smoke] the encoder must be byte-for-byte the reference image_to_liff"
        );
        eprintln!(
            "[lif-smoke] {} bytes match the reference byte-for-byte ✓",
            lif.len()
        );
    }

    #[test]
    fn refuses_bytes_that_are_no_image() {
        assert_eq!(
            encode_flam_thumbnail_lif(&[0, 1, 2, 3]),
            Err(LifError::UnreadableImage)
        );
        assert_eq!(
            encode_flam_thumbnail_lif(b"liff-not-really-a-png"),
            Err(LifError::UnreadableImage)
        );
    }
}
