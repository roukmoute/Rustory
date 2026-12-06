//! Several stories sent to the SAME device one after the other — what the
//! batch send of a selection does — through the public send service, the
//! real scanner and the real pack writer.
//!
//! A device's identifier follows its pack index: a pack ADDED to the device
//! changes it. So a send returns the identifier the device answers to once
//! the pack is written, and the next send of the batch presents THAT one —
//! never a stale identifier, never a guess.

use std::path::Path;
use std::time::Duration;

use rustory_lib::application::device::send::{
    send_story_pack_to_device, SendStoryPackRequest, SentToDevice,
};
use rustory_lib::application::device::story_pack::plan_story_pack;
use rustory_lib::application::device::{read_connected_lunii, ConnectedLuniiOutcome};
use rustory_lib::application::story::node::{attach_node_media, AttachNodeMediaInput};
use rustory_lib::application::story::{create_story, CreateStoryInput};
use rustory_lib::domain::shared::{AppError, AppErrorCode};
use rustory_lib::domain::transfer::{pack_uuid_bytes, short_id_from_pack_uuid};
use rustory_lib::infrastructure::db::{self, DbHandle};
use rustory_lib::infrastructure::device::{SystemDeviceScanner, SystemDeviceV3PackWriter};
use rustory_lib::infrastructure::filesystem::{resolve_db_path, resolve_node_media_dir, MediaKind};
use tempfile::TempDir;

/// A library on disk: its app-data directory and its migrated database.
struct Library {
    app_data: TempDir,
    db: DbHandle,
}

fn library() -> Library {
    let app_data = TempDir::new().expect("app data");
    let mut db = db::open_at(&resolve_db_path(app_data.path())).expect("open db");
    db::run_migrations(&mut db).expect("migrate");
    Library { app_data, db }
}

/// A 16-bit PCM mono WAV of a sine tone — real, decodable audio. A distinct
/// duration is a distinct sound.
fn wav(seconds: f64) -> Vec<u8> {
    const RATE: u32 = 44_100;
    let frames = (f64::from(RATE) * seconds) as usize;
    let data_len = frames * 2;
    let mut out = Vec::with_capacity(44 + data_len);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&RATE.to_le_bytes());
    out.extend_from_slice(&(RATE * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_len as u32).to_le_bytes());
    for i in 0..frames {
        let phase = 2.0 * std::f64::consts::PI * 440.0 * i as f64 / f64::from(RATE);
        let sample = (0.4 * phase.sin() * f64::from(i16::MAX)) as i16;
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

/// A one-episode story with its sound — the smallest story a device plays.
fn story(library: &mut Library, title: &str, seconds: f64) -> String {
    let id = create_story(
        &mut library.db,
        CreateStoryInput {
            title: title.into(),
        },
    )
    .expect("create story")
    .id;
    attach_node_media(
        &mut library.db,
        library.app_data.path(),
        AttachNodeMediaInput {
            story_id: id.clone(),
            node_id: "n1".into(),
            kind: MediaKind::Audio,
            bytes: wav(seconds),
        },
    )
    .expect("attach the sound");
    id
}

/// Another pack already on the volume (a `.pi` holds whole 16-byte entries).
const OTHER_PACK: [u8; 16] = [
    0x01, 0xa0, 0x6e, 0xd9, 0x20, 0x40, 0x77, 0xc1, 0x9e, 0x03, 0xb8, 0xf4, 0x29, 0xf4, 0xe9, 0x54,
];

/// A scratch volume carrying the markers of a Lunii V3.
fn scratch_v3_volume() -> TempDir {
    let dir = TempDir::new().expect("volume");
    let mut md = vec![0u8; 256];
    md[0] = 7;
    md[0x1A..0x28].copy_from_slice(b"0123456789abcd");
    for (i, byte) in md.iter_mut().enumerate().skip(0x40).take(32) {
        *byte = i as u8;
    }
    std::fs::write(dir.path().join(".md"), &md).expect(".md");
    std::fs::write(dir.path().join(".pi"), OTHER_PACK).expect(".pi");
    std::fs::write(dir.path().join(".bt"), b"bt").expect(".bt");
    dir
}

/// The identifier a fresh detection gives the volume.
fn detected_identifier(volume: &Path) -> String {
    let scanner = SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()]);
    match read_connected_lunii(&scanner, Duration::from_secs(30)).expect("scan the volume") {
        ConnectedLuniiOutcome::Supported(profile) => profile.device_identifier,
        other => panic!("the scratch volume is not a supported device: {other:?}"),
    }
}

/// Send `story_id` to `volume`, presenting `device_identifier`.
fn send(
    library: &Library,
    volume: &Path,
    device_identifier: &str,
    story_id: &str,
) -> Result<SentToDevice, AppError> {
    let pack = plan_story_pack(&library.db, story_id)?;
    let scanner = SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()]);
    send_story_pack_to_device(
        &scanner,
        &SystemDeviceV3PackWriter,
        &SendStoryPackRequest {
            device_identifier: device_identifier.to_string(),
            pack,
            media_dir: resolve_node_media_dir(library.app_data.path()),
        },
        Duration::from_secs(30),
        &|_| {},
    )
}

#[test]
fn each_send_returns_the_identifier_the_next_send_of_a_batch_presents() {
    let mut library = library();
    let first = story(&mut library, "La première", 0.30);
    let second = story(&mut library, "La deuxième", 0.35);
    let third = story(&mut library, "La troisième", 0.40);
    let volume = scratch_v3_volume();
    let pack_folder = |story_id: &str| {
        volume
            .path()
            .join(".content")
            .join(short_id_from_pack_uuid(story_id).expect("a short id"))
    };

    // The batch starts from ONE detection.
    let detected = detected_identifier(volume.path());

    // First story: a pack is ADDED, so the device no longer answers to the
    // identifier it was detected under — the send hands back the new one.
    let sent = send(&library, volume.path(), &detected, &first).expect("first send");
    let after_first = sent.device_identifier_after.expect("read back");
    assert_ne!(after_first, detected);
    assert_eq!(
        after_first,
        detected_identifier(volume.path()),
        "the identifier a fresh detection would give"
    );

    // Second story, presenting what the first send returned — no detection
    // in between.
    let sent = send(&library, volume.path(), &after_first, &second).expect("second send");
    let after_second = sent.device_identifier_after.expect("read back");
    assert_ne!(after_second, after_first);

    // A stale identifier is what the batch must never present: the device
    // refuses it as another device, before anything is written.
    let err = send(&library, volume.path(), &after_first, &third).expect_err("stale identifier");
    assert_eq!(err.code, AppErrorCode::DeviceWriteFailed);
    let wire = serde_json::to_value(&err).expect("serialize");
    assert_eq!(wire["details"]["source"], "device_changed");
    assert_eq!(wire["details"]["cause"], "identifier_mismatch");
    assert!(!pack_folder(&third).exists(), "nothing written");

    // Third story with the right one.
    let sent = send(&library, volume.path(), &after_second, &third).expect("third send");
    let after_third = sent.device_identifier_after.expect("read back");

    // A story sent AGAIN replaces its pack: the index does not move, and
    // neither does the identifier.
    let sent = send(&library, volume.path(), &after_third, &first).expect("send again");
    assert_eq!(
        sent.device_identifier_after.as_deref(),
        Some(after_third.as_str())
    );

    // The device holds the three packs, indexed once each, in the order
    // they were sent, after the one it already held.
    for story_id in [&first, &second, &third] {
        assert!(pack_folder(story_id).join("ni").is_file());
    }
    let pi = std::fs::read(volume.path().join(".pi")).expect(".pi");
    let entry = |story_id: &str| pack_uuid_bytes(story_id).expect("uuid bytes");
    assert_eq!(
        pi,
        [OTHER_PACK, entry(&first), entry(&second), entry(&third)].concat()
    );
}
