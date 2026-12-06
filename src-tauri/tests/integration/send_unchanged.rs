//! A story is not sent twice to a device that already holds it as it is —
//! through the public send service, the real scanner, the real pack writer
//! and the library's own records, on scratch volumes carrying the markers of
//! a Lunii V3.
//!
//! What a send is built from is fingerprinted before any conversion, and
//! remembered per story AND device with the files it wrote. The same story,
//! unchanged, to the same device that still holds those files: nothing is
//! written. Anything else — the story changed, the device lost a file, it is
//! another device — and the send goes ahead.
//!
//! A send the library does NOT remember — made before sends were
//! remembered, or from another computer — is not written again either: the
//! pack is prepared, the device's files are compared with it, and when none
//! differs nothing is written and the send is remembered from then on.

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rustory_lib::application::device::device_copy::CopyDifference;
use rustory_lib::application::device::send::{
    send_story_pack_unless_held, HeldProof, SendEffect, SendStoryPackRequest, SentToDevice,
};
use rustory_lib::application::device::send_record::{
    known_sends, packs_held_as_sent, record_send, unchanged_sends,
};
use rustory_lib::application::device::story_pack::plan_story_pack;
use rustory_lib::application::device::{read_connected_lunii, ConnectedLuniiOutcome};
use rustory_lib::application::story::node::{attach_node_media, AttachNodeMediaInput};
use rustory_lib::application::story::{create_story, CreateStoryInput};
use rustory_lib::domain::transfer::short_id_from_pack_uuid;
use rustory_lib::infrastructure::db::{self, DbHandle};
use rustory_lib::infrastructure::device::{
    compute_device_key, SystemDeviceScanner, SystemDeviceV3PackWriter,
};
use rustory_lib::infrastructure::filesystem::{resolve_db_path, resolve_node_media_dir, MediaKind};
use tempfile::TempDir;

/// A library on disk: its app-data directory and its migrated database,
/// behind the mutex the application holds it by.
struct Library {
    app_data: TempDir,
    db: Mutex<DbHandle>,
}

fn library() -> Library {
    let app_data = TempDir::new().expect("app data");
    let mut db = db::open_at(&resolve_db_path(app_data.path())).expect("open db");
    db::run_migrations(&mut db).expect("migrate");
    Library {
        app_data,
        db: Mutex::new(db),
    }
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

/// Give the story's only episode this sound (replacing the one it had).
fn set_sound(library: &Library, story_id: &str, seconds: f64) {
    let mut db = library.db.lock().expect("db");
    attach_node_media(
        &mut db,
        library.app_data.path(),
        AttachNodeMediaInput {
            story_id: story_id.to_string(),
            node_id: "n1".into(),
            kind: MediaKind::Audio,
            bytes: wav(seconds),
        },
    )
    .expect("attach the sound");
}

/// A one-episode story with its sound — the smallest story a device plays.
fn story(library: &Library, title: &str, seconds: f64) -> String {
    let id = {
        let mut db = library.db.lock().expect("db");
        create_story(
            &mut db,
            CreateStoryInput {
                title: title.into(),
            },
        )
        .expect("create story")
        .id
    };
    set_sound(library, &id, seconds);
    id
}

/// Another pack already on the volume (a `.pi` holds whole 16-byte entries).
const OTHER_PACK: [u8; 16] = [
    0x01, 0xa0, 0x6e, 0xd9, 0x20, 0x40, 0x77, 0xc1, 0x9e, 0x03, 0xb8, 0xf4, 0x29, 0xf4, 0xe9, 0x54,
];

/// A scratch volume carrying the markers of a Lunii V3 whose serial region
/// holds `serial` — two serials, two devices.
fn scratch_v3_volume(serial: &[u8; 14]) -> TempDir {
    let dir = TempDir::new().expect("volume");
    let mut md = vec![0u8; 256];
    md[0] = 7;
    md[0x1A..0x28].copy_from_slice(serial);
    for (i, byte) in md.iter_mut().enumerate().skip(0x40).take(32) {
        *byte = i as u8;
    }
    std::fs::write(dir.path().join(".md"), &md).expect(".md");
    std::fs::write(dir.path().join(".pi"), OTHER_PACK).expect(".pi");
    std::fs::write(dir.path().join(".bt"), b"bt").expect(".bt");
    dir
}

/// The stable key of the device at `volume`, as the application derives it.
fn device_key(volume: &Path) -> String {
    compute_device_key(&std::fs::read(volume.join(".md")).expect(".md"))
}

/// The identifier a fresh detection gives the volume.
fn detected_identifier(volume: &Path) -> String {
    let scanner = SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()]);
    match read_connected_lunii(&scanner, Duration::from_secs(30)).expect("scan the volume") {
        ConnectedLuniiOutcome::Supported(profile) => profile.device_identifier,
        other => panic!("the scratch volume is not a supported device: {other:?}"),
    }
}

/// Send `story_id` to `volume` the way the command does: with the sends the
/// library remembers for the story, and remembering this one when it wrote
/// the pack or found it on the device.
fn send(library: &Library, volume: &Path, story_id: &str) -> SentToDevice {
    let (pack, known) = {
        let db = library.db.lock().expect("db");
        (
            plan_story_pack(&db, story_id).expect("plan the pack"),
            known_sends(&db, story_id),
        )
    };
    let scanner = SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()]);
    let sent = send_story_pack_unless_held(
        &scanner,
        &SystemDeviceV3PackWriter,
        &SendStoryPackRequest {
            device_identifier: detected_identifier(volume),
            pack,
            media_dir: resolve_node_media_dir(library.app_data.path()),
        },
        &known,
        Duration::from_secs(30),
        &|_| {},
    )
    .expect("the send settles");
    if let Some(record) = &sent.record {
        let db = library.db.lock().expect("db");
        record_send(&db, story_id, &sent.pack_uuid, record).expect("remember the send");
    }
    sent
}

/// The packs the inventory of `volume` stamps `upToDate`: unchanged at the
/// source AND still held by the device, file for file.
fn stamped(library: &Library, volume: &Path) -> std::collections::HashSet<String> {
    packs_held_as_sent(
        &library.db,
        library.app_data.path(),
        &device_key(volume),
        &SystemDeviceV3PackWriter,
        volume,
    )
}

/// Every file under `root` with its bytes, to prove a volume was not touched.
fn snapshot(root: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, dir: &Path, out: &mut std::collections::BTreeMap<String, Vec<u8>>) {
        for entry in std::fs::read_dir(dir).expect("read dir") {
            let path = entry.expect("entry").path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                let rel = path
                    .strip_prefix(root)
                    .expect("under root")
                    .to_string_lossy()
                    .into_owned();
                out.insert(rel, std::fs::read(&path).expect("read file"));
            }
        }
    }
    let mut out = std::collections::BTreeMap::new();
    walk(root, root, &mut out);
    out
}

#[test]
fn an_unchanged_story_is_sent_once_and_a_changed_one_again() {
    let library = library();
    let id = story(&library, "Le soleil", 0.30);
    let volume = scratch_v3_volume(b"0123456789abcd");
    let unchanged = || stamped(&library, volume.path());

    // Never sent: nothing to remember, nothing up to date.
    assert!(unchanged().is_empty());

    // First send: written, and remembered for THIS device.
    let first = send(&library, volume.path(), &id);
    assert!(!first.already_up_to_date());
    assert_eq!(first.pack_uuid, id);
    assert_eq!(unchanged(), [id.clone()].into());
    let after_first = snapshot(volume.path());
    let identifier_after_first = detected_identifier(volume.path());

    // The same story again: nothing is written — not a byte of the volume
    // moved, and the device answers to the same identifier.
    let second = send(&library, volume.path(), &id);
    assert!(second.already_up_to_date());
    assert!(second.record.is_none());
    assert_eq!(second.pack_uuid, id);
    assert_eq!(
        second.device_identifier_after.as_deref(),
        Some(identifier_after_first.as_str())
    );
    assert_eq!(snapshot(volume.path()), after_first);
    assert_eq!(unchanged(), [id.clone()].into());

    // The story gets another sound: it is no longer what the device holds.
    set_sound(&library, &id, 0.45);
    assert!(unchanged().is_empty(), "a changed story is not up to date");
    let third = send(&library, volume.path(), &id);
    assert!(!third.already_up_to_date());
    assert_ne!(
        snapshot(volume.path()),
        after_first,
        "the pack was replaced"
    );
    // …and once sent, it is up to date again.
    assert_eq!(unchanged(), [id.clone()].into());
    assert!(send(&library, volume.path(), &id).already_up_to_date());
}

#[test]
fn a_story_is_sent_again_to_a_device_that_lost_part_of_it() {
    let library = library();
    let id = story(&library, "La lune", 0.30);
    let volume = scratch_v3_volume(b"0123456789abcd");
    let key = device_key(volume.path());
    send(&library, volume.path(), &id);
    let whole = snapshot(volume.path());
    assert_eq!(stamped(&library, volume.path()), [id.clone()].into());

    // One file of the pack disappears from the device.
    let folder = volume
        .path()
        .join(".content")
        .join(short_id_from_pack_uuid(&id).expect("short id"));
    std::fs::remove_file(folder.join("ni")).expect("remove a file of the pack");

    // The library still remembers the send of the unchanged story…
    assert_eq!(
        unchanged_sends(&library.db, library.app_data.path(), &key)
            .into_iter()
            .map(|known| known.pack_uuid)
            .collect::<Vec<_>>(),
        vec![id.clone()]
    );
    // …but the device no longer holds what it wrote: the inventory does NOT
    // stamp the story up to date — the screen would otherwise withhold the
    // very send that repairs it — and the send goes ahead: the pack is
    // whole again, and stamped again.
    assert!(stamped(&library, volume.path()).is_empty());
    let again = send(&library, volume.path(), &id);
    assert!(!again.already_up_to_date());
    assert_eq!(snapshot(volume.path()), whole);
    assert_eq!(stamped(&library, volume.path()), [id.clone()].into());

    // A file that changed size (truncated, or rewritten by another tool) is
    // not the file that was sent either.
    let before = std::fs::read(folder.join("ni")).expect("read a file of the pack");
    std::fs::write(folder.join("ni"), &before[..before.len() - 1]).expect("truncate it");
    assert!(stamped(&library, volume.path()).is_empty());
    assert!(!send(&library, volume.path(), &id).already_up_to_date());
    assert_eq!(snapshot(volume.path()), whole);

    // A file the send never wrote, added to the pack's folder: the folder
    // is no longer the one the library remembers, so the story is offered
    // again — and the send, looking at the device, finds every file of the
    // story as it would write it. Nothing is written (the device ignores
    // the stray file, a whole rewrite to drop it would be a waste), and the
    // story is up to date again, stray file and all.
    std::fs::write(folder.join("stray"), b"x").expect("add a stray file");
    assert!(stamped(&library, volume.path()).is_empty());
    let with_stray = snapshot(volume.path());
    let found = send(&library, volume.path(), &id);
    assert_eq!(
        found.effect,
        SendEffect::AlreadyThere(HeldProof::DeviceFiles)
    );
    assert_eq!(snapshot(volume.path()), with_stray);
    assert_eq!(stamped(&library, volume.path()), [id.clone()].into());
    assert_eq!(
        send(&library, volume.path(), &id).effect,
        SendEffect::AlreadyThere(HeldProof::RememberedSend)
    );

    // Delisted from the wheel: for the device the story is gone, whatever
    // its folder still holds.
    std::fs::write(volume.path().join(".pi"), OTHER_PACK).expect("delist the pack");
    assert!(stamped(&library, volume.path()).is_empty());
    assert_eq!(
        send(&library, volume.path(), &id).effect,
        SendEffect::Written {
            instead_of: CopyDifference::Absent
        }
    );
    assert_eq!(
        snapshot(volume.path()),
        whole,
        "written anew, the stray gone"
    );
}

#[test]
fn a_story_the_library_does_not_remember_sending_is_found_on_the_device() {
    let library = library();
    let id = story(&library, "Le vent", 0.30);
    let volume = scratch_v3_volume(b"0123456789abcd");
    assert!(!send(&library, volume.path(), &id).already_up_to_date());
    let on_device = snapshot(volume.path());

    // The library forgets the send: the state of a story sent before sends
    // were remembered. Nothing vouches for it, so it is offered for sending.
    library
        .db
        .lock()
        .expect("db")
        .conn()
        .execute("DELETE FROM story_device_sends", [])
        .expect("forget the send");
    assert!(stamped(&library, volume.path()).is_empty());

    // The send looks at the device before it writes: every file of the
    // story is there as it would be written. Not a byte of the volume
    // moves, and the device answers to the same identifier.
    let identifier = detected_identifier(volume.path());
    let found = send(&library, volume.path(), &id);
    assert_eq!(
        found.effect,
        SendEffect::AlreadyThere(HeldProof::DeviceFiles)
    );
    assert_eq!(found.pack_uuid, id);
    assert_eq!(
        found.device_identifier_after.as_deref(),
        Some(identifier.as_str())
    );
    assert_eq!(snapshot(volume.path()), on_device);

    // The library remembers it from then on: the story is stamped up to
    // date, and its next send settles without preparing anything.
    assert_eq!(stamped(&library, volume.path()), [id.clone()].into());
    assert_eq!(
        send(&library, volume.path(), &id).effect,
        SendEffect::AlreadyThere(HeldProof::RememberedSend)
    );

    // A story that changed since is still written, record or not.
    library
        .db
        .lock()
        .expect("db")
        .conn()
        .execute("DELETE FROM story_device_sends", [])
        .expect("forget the send");
    set_sound(&library, &id, 0.45);
    let changed = send(&library, volume.path(), &id);
    assert!(!changed.already_up_to_date());
    assert_ne!(snapshot(volume.path()), on_device, "the pack was replaced");
}

#[test]
fn a_story_sent_to_one_device_is_still_sent_to_another() {
    let library = library();
    let id = story(&library, "La rivière", 0.30);
    let first_device = scratch_v3_volume(b"0123456789abcd");
    let second_device = scratch_v3_volume(b"dcba9876543210");
    let first_key = device_key(first_device.path());
    let second_key = device_key(second_device.path());
    assert_ne!(first_key, second_key);

    assert!(!send(&library, first_device.path(), &id).already_up_to_date());
    // Up to date on the first device only.
    assert_eq!(stamped(&library, first_device.path()), [id.clone()].into());
    assert!(stamped(&library, second_device.path()).is_empty());

    // The second device is written, and remembered beside the first.
    assert!(!send(&library, second_device.path(), &id).already_up_to_date());
    assert!(send(&library, second_device.path(), &id).already_up_to_date());
    assert!(send(&library, first_device.path(), &id).already_up_to_date());

    // The story changes and goes to the FIRST device only: the second one
    // still holds the old story, and is not said to be up to date.
    set_sound(&library, &id, 0.45);
    assert!(!send(&library, first_device.path(), &id).already_up_to_date());
    assert_eq!(stamped(&library, first_device.path()), [id.clone()].into());
    assert!(stamped(&library, second_device.path()).is_empty());
    assert!(!send(&library, second_device.path(), &id).already_up_to_date());
}
