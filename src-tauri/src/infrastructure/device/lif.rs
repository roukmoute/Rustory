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
//!
//! The inverse — [`decode_flam_thumbnail_lif`] — decodes a RAW
//! `img/thumbnail.lif` back to PNG bytes for the device library inventory
//! (the cover the webview shows for a FLAM story): the full chunk grammar
//! over RGB565 (run, literal, history index, the three diff classes),
//! the end marker optional (a pixel-count-bounded stream still decodes),
//! and ANY shape violation folding to `None` — a cover is pure
//! decoration, never an error.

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

/// Decode a FLAM `thumbnail.lif` back to PNG bytes — what the device
/// library reads to draw a story's cover. A Rustory send writes the
/// all-literal stream above; a store-synced story may compress the SAME
/// chunk set, so this decodes the full grammar: the QOI chunk classes over
/// RGB565 pixels,
///
/// - `0xFF` + count — a run of `1 + (count & 0x3F)` repeats of the
///   PREVIOUS pixel (a stream cannot open with a run);
/// - `0xFE` + two LSB-first bytes — an RGB565 literal, expanded to 8-bit
///   RGB the way the encoder truncates back (top bits replicated down);
/// - `0xFC` + index — a pixel from the 64-entry history (the QOI index
///   recipe `(r*3)^(g*5)^(b*7)^(a*11)`, alpha 255 — the reference's);
/// - `0xFB` + two bytes — all three channels: `dr = b2 - 32`,
///   `db = b1 & 0x0F - 2`, `dg = b1 >> 4 - 2`;
/// - `0xF7` + one byte — `dg = b >> 4`, `dr = dg`, `db = b & 0x0F - 2`;
/// - `0xF6` + one byte — `dr = b - 32` only;
///
/// with mod-256 channel wrap, as the QOI reference. Any shape violation
/// (bad magic, an unknown channel byte, an unknown tag, a chunk that
/// overruns the stream) yields `None`: a cover is pure decoration, and a
/// broken one is no cover, never a wrong one. The 8-byte end marker is
/// stripped when present at the tail; a stream without it decodes by its
/// pixel count alone.
pub fn decode_flam_thumbnail_lif(lif: &[u8]) -> Option<Vec<u8>> {
    let head = lif.get(..13)?;
    if &head[0..4] != b"liff" || head[12] != LIF_CHANNEL_RGB565 {
        return None;
    }
    let width = u32::from_be_bytes([head[4], head[5], head[6], head[7]]) as usize;
    let height = u32::from_be_bytes([head[8], head[9], head[10], head[11]]) as usize;
    let total = width.checked_mul(height)?;
    if total == 0 {
        return None;
    }
    let mut body = &lif[13..];
    if body.len() >= 8
        && body[body.len() - 8..body.len() - 1] == [0u8; 7]
        && body.last() == Some(&1)
    {
        body = &body[..body.len() - 8];
    }

    let mut rgb = image::RgbImage::new(width as u32, height as u32);
    let mut color = [0u8; 3];
    let mut history: [image::Rgb<u8>; 64] = [image::Rgb::<u8>([0; 3]); 64];
    let mut emitted = 0usize;
    let mut pos = 0usize;
    while emitted < total {
        let tag = *body.get(pos)?;
        pos += 1;
        let pixel = match tag {
            0xFF => {
                let count = 1 + (*body.get(pos)? & 0x3F) as usize;
                pos += 1;
                if emitted == 0 || count > total - emitted {
                    return None;
                }
                let repeat = image::Rgb(color);
                for _ in 0..count {
                    rgb.put_pixel((emitted % width) as u32, (emitted / width) as u32, repeat);
                    emitted += 1;
                }
                // The run repeats the PREVIOUS pixel: the history already
                // holds it, and a run never updates the index.
                continue;
            }
            0xFE => {
                let lo = *body.get(pos)? as u16;
                let hi = *body.get(pos + 1)? as u16;
                pos += 2;
                let value = lo | (hi << 8);
                let r5 = (value >> 11) & 0x1F;
                let g6 = (value >> 5) & 0x3F;
                let b5 = value & 0x1F;
                image::Rgb([
                    ((r5 << 3) | (r5 >> 2)) as u8,
                    ((g6 << 2) | (g6 >> 4)) as u8,
                    ((b5 << 3) | (b5 >> 2)) as u8,
                ])
            }
            0xFC => {
                let index = (*body.get(pos)? & 0x3F) as usize;
                pos += 1;
                history[index]
            }
            0xFB => {
                let b1 = *body.get(pos)?;
                let b2 = *body.get(pos + 1)?;
                pos += 2;
                color[0] = (color[0] as i16 + b2 as i16 - 32).rem_euclid(256) as u8;
                color[1] = (color[1] as i16 + (b1 >> 4) as i16 - 2).rem_euclid(256) as u8;
                color[2] = (color[2] as i16 + (b1 & 0x0F) as i16 - 2).rem_euclid(256) as u8;
                image::Rgb(color)
            }
            0xF7 => {
                let b = *body.get(pos)?;
                pos += 1;
                let dg = (b >> 4) as i16;
                color[0] = (color[0] as i16 + dg).rem_euclid(256) as u8;
                color[1] = (color[1] as i16 + dg).rem_euclid(256) as u8;
                color[2] = (color[2] as i16 + (b & 0x0F) as i16 - 2).rem_euclid(256) as u8;
                image::Rgb(color)
            }
            0xF6 => {
                let dr = *body.get(pos)? as i16 - 32;
                pos += 1;
                color[0] = (color[0] as i16 + dr).rem_euclid(256) as u8;
                image::Rgb(color)
            }
            _ => return None,
        };
        rgb.put_pixel((emitted % width) as u32, (emitted / width) as u32, pixel);
        emitted += 1;
        // Every non-run pixel becomes the CURRENT one: the next diff class
        // builds on it (an index chunk fetches the previous color back in).
        color = [pixel.0[0], pixel.0[1], pixel.0[2]];
        let idx = (((pixel.0[0] as u32) * 3)
            ^ ((pixel.0[1] as u32) * 5)
            ^ ((pixel.0[2] as u32) * 7)
            ^ (255u32 * 11))
            & 0x3F;
        history[idx as usize] = pixel;
    }

    let mut png = std::io::Cursor::new(Vec::new());
    rgb.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(png.into_inner())
}

#[cfg(test)]
mod tests {
    use image::ImageFormat;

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

    // ---------------- decode ----------------

    /// The QOI history index of an 8-bit RGB pixel (alpha 255 — the
    /// reference's recipe, the channel byte carries no alpha).
    fn history_index(rgb: image::Rgb<u8>) -> usize {
        let v = ((rgb.0[0] as u32) * 3)
            ^ ((rgb.0[1] as u32) * 5)
            ^ ((rgb.0[2] as u32) * 7)
            ^ (255u32 * 11);
        (v & 0x3F) as usize
    }

    fn decoded_image(lif: &[u8]) -> Option<image::RgbImage> {
        Some(
            decode_flam_thumbnail_lif(lif)
                .and_then(|png| image::load_from_memory(&png).ok())?
                .to_rgb8(),
        )
    }

    #[test]
    fn decodes_an_all_literal_stream_back_to_the_source_image() {
        // The corner cases ride the 5/6/5 planes losslessly (255 → 31/63
        // bits → 255), so the round trip is exact.
        let lif = encode_flam_thumbnail_lif(&png_of(&corner_case_image())).expect("encodes");
        let decoded = decoded_image(&lif).expect("decodes");
        assert_eq!(decoded.width(), 2);
        assert_eq!(decoded.height(), 2);
        assert_eq!(decoded.get_pixel(0, 0), &image::Rgb([255, 0, 0]));
        assert_eq!(decoded.get_pixel(1, 0), &image::Rgb([0, 255, 0]));
        assert_eq!(decoded.get_pixel(0, 1), &image::Rgb([0, 0, 255]));
        assert_eq!(decoded.get_pixel(1, 1), &image::Rgb([0, 0, 0]));
    }

    #[test]
    fn decodes_a_compressed_stream_with_runs_index_and_diffs() {
        // 1×6, hand-crafted over the QOI grammar:
        //   black literal, black run ×1, blue literal, then three
        //   diff-class chunks (0xF7 dg=1/db=-2, 0xFC index→blue,
        //   0xF6 dr=+1).
        let blue = image::Rgb([0, 0, 255]);
        let stream = [
            0xFE,
            0x00,
            0x00, // black literal (value 0)
            0xFF,
            0x00, // run: 1 repeat of the previous pixel
            0xFE,
            0x1F,
            0x00, // blue literal: b5=31 → value 0x001F
            0xF7,
            0x10, // dg=1, dr=dg=1, db=-2 → (1, 1, 253)
            0xFC,
            history_index(blue) as u8, // index → blue again
            0xF6,
            32 + 1, // dr=+1 → (1, 0, 255)
        ];
        let mut lif = b"liff".to_vec();
        lif.extend_from_slice(&1u32.to_be_bytes());
        lif.extend_from_slice(&6u32.to_be_bytes());
        lif.push(LIF_CHANNEL_RGB565);
        lif.extend_from_slice(&stream);
        lif.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);

        let decoded = decoded_image(&lif).expect("decodes");
        assert_eq!(decoded.width(), 1);
        assert_eq!(decoded.height(), 6);
        assert_eq!(decoded.get_pixel(0, 0), &image::Rgb([0, 0, 0]));
        assert_eq!(decoded.get_pixel(0, 1), &image::Rgb([0, 0, 0]));
        assert_eq!(decoded.get_pixel(0, 2), &blue);
        assert_eq!(decoded.get_pixel(0, 3), &image::Rgb([1, 1, 253]));
        assert_eq!(decoded.get_pixel(0, 4), &blue);
        assert_eq!(decoded.get_pixel(0, 5), &image::Rgb([1, 0, 255]));
    }

    #[test]
    fn decodes_a_stream_without_its_end_marker_by_its_pixel_count() {
        let mut lif = encode_flam_thumbnail_lif(&png_of(&corner_case_image())).expect("encodes");
        lif.truncate(lif.len() - 8); // no end marker
        let decoded = decoded_image(&lif).expect("still decodes");
        assert_eq!(decoded.get_pixel(0, 0), &image::Rgb([255, 0, 0]));
    }

    #[test]
    fn the_decoder_refuses_streams_that_do_not_hold_their_shape() {
        let good = encode_flam_thumbnail_lif(&png_of(&corner_case_image())).expect("encodes");

        let mut bad_magic = good.clone();
        bad_magic[0] = b'x';
        assert!(decoded_image(&bad_magic).is_none());

        let mut wrong_channel = good.clone();
        wrong_channel[12] = 0x01;
        assert!(decoded_image(&wrong_channel).is_none());

        let mut zero_width = good.clone();
        zero_width[4..8].copy_from_slice(&0u32.to_be_bytes());
        assert!(decoded_image(&zero_width).is_none());

        // A chunk that overruns the stream (header promises 4 pixels,
        // the body carries two).
        let mut truncated = good.clone();
        truncated.truncate(13 + 6);
        assert!(decoded_image(&truncated).is_none());

        // A stream that OPENS with a run has no previous pixel.
        let mut run_first = b"liff".to_vec();
        run_first.extend_from_slice(&1u32.to_be_bytes());
        run_first.extend_from_slice(&1u32.to_be_bytes());
        run_first.push(LIF_CHANNEL_RGB565);
        run_first.extend_from_slice(&[0xFF, 0x01]);
        assert!(decoded_image(&run_first).is_none());

        // An unknown tag byte.
        let mut unknown_tag = good.clone();
        unknown_tag[13] = 0x55;
        assert!(decoded_image(&unknown_tag).is_none());
    }

    #[test]
    #[ignore = "manual: set RUSTORY_TEST_FLAM_LIF"]
    fn decodes_a_real_flam_thumbnail_when_one_is_provided() {
        // Optional smoke: decode a store-synced `thumbnail.lif` straight
        // off a real FLAM (RUSTORY_TEST_FLAM_LIF). The device reads it, so
        // our decoder must too — and the result must be a sane image.
        let lif =
            std::fs::read(std::env::var("RUSTORY_TEST_FLAM_LIF").expect("RUSTORY_TEST_FLAM_LIF"))
                .expect("read lif");
        let decoded = decoded_image(&lif).expect("the real stream decodes");
        assert!(decoded.width() >= 1 && decoded.width() <= 104);
        assert!(decoded.height() >= 1 && decoded.height() <= 104);
        eprintln!(
            "[lif-smoke] real thumbnail decodes to {}×{} ✓",
            decoded.width(),
            decoded.height()
        );
    }
}
