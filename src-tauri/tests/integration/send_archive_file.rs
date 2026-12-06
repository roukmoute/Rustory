//! A pack archive FILE is sent to a device without entering the library —
//! through the public service, the real scanner and the real pack writer,
//! on scratch volumes carrying the markers of a Lunii V3.
//!
//! The documented archive is read where it is: not a file is written on the
//! computer. An archive of another shape is written as the documented one
//! for the time of the send, and that file is gone once the send settled —
//! sent or refused. Either way the library holds nothing of it.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use rustory_lib::application::device::device_copy::CopyDifference;
use rustory_lib::application::device::send::{HeldProof, SendEffect, SendPhase, SendProgress};
use rustory_lib::application::device::send_file::{
    send_archive_file_to_device, SendArchiveFileRequest, SentArchiveFile,
};
use rustory_lib::application::device::{read_connected_lunii, ConnectedLuniiOutcome};
use rustory_lib::domain::shared::AppError;
use rustory_lib::infrastructure::device::{SystemDeviceScanner, SystemDeviceV3PackWriter};
use rustory_lib::infrastructure::filesystem::resolve_source_archives_dir;
use tempfile::TempDir;

const PACK_UUID: &str = "01a06ed9-2040-77c1-9e03-b8f429f4e954";
const SHORT_ID: &str = "29F4E954";
/// Another pack already on the volume (a `.pi` holds whole 16-byte entries).
const OTHER_PACK: [u8; 16] = [
    0x0b, 0x1c, 0x2d, 0x3e, 0x4f, 0x50, 0x4a, 0x61, 0x8b, 0x72, 0x93, 0xa4, 0xb5, 0xc6, 0xd7, 0xe8,
];
const SOUND: &str = "ca31822c1384c4847d22acfedfb0c2ff8b70753a.mp3";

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

fn scanner(volume: &Path) -> SystemDeviceScanner {
    SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()])
}

/// The identifier a fresh detection gives the volume.
fn detected_identifier(volume: &Path) -> String {
    match read_connected_lunii(&scanner(volume), Duration::from_secs(30)).expect("scan the volume")
    {
        ConnectedLuniiOutcome::Supported(profile) => profile.device_identifier,
        other => panic!("the scratch volume is not a supported device: {other:?}"),
    }
}

/// The files of the documented archive of a one-sound story: its
/// descriptor, and a device sound — the header a reader sniffs, then bytes
/// that depend on their position.
fn documented_entries(title: Option<&str>) -> Vec<(String, Vec<u8>)> {
    let title = title.map_or(String::new(), |title| format!(r#""title":"{title}","#));
    let descriptor = format!(
        r#"{{"format":"v1","version":1,{title}"nightModeAvailable":false,"actionNodes":[],
        "stageNodes":[{{"uuid":"{PACK_UUID}","squareOne":true,"image":null,"audio":"{SOUND}",
          "okTransition":null,"homeTransition":null,
          "controlSettings":{{"wheel":true,"ok":true,"home":false,"pause":false,"autoplay":false}}}}]}}"#
    );
    let mut sound: Vec<u8> = (0..20_000u32).map(|i| (i % 251) as u8).collect();
    sound[..4].copy_from_slice(&[0xFF, 0xFB, 0x90, 0xC0]);
    vec![
        ("story.json".to_string(), descriptor.into_bytes()),
        (format!("assets/{SOUND}"), sound),
    ]
}

fn write_zip(path: &Path, entries: &[(String, Vec<u8>)]) {
    let mut writer = zip::ZipWriter::new(std::fs::File::create(path).expect("create zip"));
    for (name, bytes) in entries {
        writer
            .start_file(name.clone(), zip::write::SimpleFileOptions::default())
            .expect("entry");
        writer.write_all(bytes).expect("bytes");
    }
    writer.finish().expect("finish zip");
}

/// Pack `entries` as a SOLID 7z — the way 7-Zip packs by default.
fn write_solid_7z(path: &Path, entries: &[(String, Vec<u8>)]) {
    let mut writer = sevenz_rust2::ArchiveWriter::create(path).expect("create 7z");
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
    writer.finish().expect("finish 7z");
}

/// Send the archive file at `archive` to `volume`, with `app_data` as the
/// computer's own folder, and the ticks the send reported.
fn send(
    app_data: &Path,
    volume: &Path,
    archive: &Path,
) -> (Result<SentArchiveFile, AppError>, Vec<SendProgress>) {
    let ticks = Mutex::new(Vec::new());
    let outcome = send_archive_file_to_device(
        &scanner(volume),
        &SystemDeviceV3PackWriter,
        app_data,
        &SendArchiveFileRequest {
            device_identifier: detected_identifier(volume),
            archive_path: archive.to_path_buf(),
        },
        Duration::from_secs(30),
        &|tick| ticks.lock().expect("ticks").push(tick),
    );
    (outcome, ticks.into_inner().expect("ticks"))
}

/// Every file under `root` with its bytes.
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
    if root.exists() {
        walk(root, root, &mut out);
    }
    out
}

/// What the archive store's staging area holds — nothing, once a send
/// settled.
fn staged(app_data: &Path) -> Vec<PathBuf> {
    let staging = resolve_source_archives_dir(app_data).join(".staging");
    if !staging.exists() {
        return Vec::new();
    }
    std::fs::read_dir(staging)
        .expect("staging")
        .map(|entry| entry.expect("entry").path())
        .collect()
}

fn pack_folder(volume: &Path) -> PathBuf {
    volume.join(".content").join(SHORT_ID)
}

#[test]
fn a_documented_archive_is_sent_from_where_it_is_and_nothing_is_written_on_the_computer() {
    let out = TempDir::new().expect("out");
    let archive = out.path().join("Le renard.zip");
    write_zip(&archive, &documented_entries(Some("Le renard et la lune")));
    let archive_bytes = std::fs::read(&archive).expect("archive");
    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();

    let (outcome, ticks) = send(app_data.path(), volume.path(), &archive);
    let file = outcome.expect("the archive is sent");
    assert_eq!(
        file.sent.effect,
        SendEffect::Written {
            instead_of: CopyDifference::Absent
        }
    );
    assert_eq!(file.sent.pack_uuid, PACK_UUID);
    assert_eq!((file.sent.image_count, file.sent.audio_count), (0, 1));
    // The title the story would bear in the library names it on the device.
    assert_eq!(file.title, "Le renard et la lune");
    // The device holds the pack, listed after the one it held.
    assert!(pack_folder(volume.path()).join("ni").is_file());
    let pi = std::fs::read(volume.path().join(".pi")).expect(".pi");
    assert_eq!(pi.len(), 32);
    assert_eq!(&pi[..16], &OTHER_PACK);
    // It answers to another identifier now, and the send says which.
    assert_eq!(
        file.sent.device_identifier_after.as_deref(),
        Some(detected_identifier(volume.path()).as_str())
    );
    // The send went through its preparation then its write, on one scale.
    assert!(ticks.windows(2).all(|w| w[0].percent <= w[1].percent));
    assert_eq!(
        ticks.first().map(|tick| tick.phase),
        Some(SendPhase::Preparing)
    );
    assert_eq!(
        ticks.last().map(|tick| tick.phase),
        Some(SendPhase::Writing)
    );
    // Nothing had to be written first: the scale is the send's own, it
    // does not start behind the share a conversion would have taken.
    assert!(
        ticks.first().is_some_and(|tick| tick.percent < 20),
        "{ticks:?}"
    );

    // Not a file on the computer: no library, no retained archive, no
    // staging area — the folder was never written to.
    assert_eq!(snapshot(app_data.path()).len(), 0);
    assert!(!resolve_source_archives_dir(app_data.path()).exists());
    // The archive itself was only read.
    assert_eq!(std::fs::read(&archive).expect("archive"), archive_bytes);

    // The same file again: the device already holds it, byte for byte —
    // nothing is written, although nothing remembers the first send.
    let on_device = snapshot(volume.path());
    let (again, ticks) = send(app_data.path(), volume.path(), &archive);
    assert_eq!(
        again.expect("the send settles").sent.effect,
        SendEffect::AlreadyThere(HeldProof::DeviceFiles)
    );
    assert_eq!(snapshot(volume.path()), on_device);
    assert!(ticks.iter().all(|tick| tick.phase != SendPhase::Writing));
    assert_eq!(snapshot(app_data.path()).len(), 0);
}

#[test]
fn an_archive_without_a_title_takes_the_name_of_its_file() {
    let out = TempDir::new().expect("out");
    let archive = out.path().join("Le pack du grenier.zip");
    write_zip(&archive, &documented_entries(None));
    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();
    let (outcome, _) = send(app_data.path(), volume.path(), &archive);
    assert_eq!(outcome.expect("sent").title, "Le pack du grenier");
}

#[test]
fn an_archive_of_another_shape_is_written_for_the_send_and_removed_once_it_settled() {
    let out = TempDir::new().expect("out");
    let entries = documented_entries(Some("Le renard et la lune"));
    // The same pack, packed as a solid 7z: not an archive the send engine
    // reads as it is.
    let sevenz = out.path().join("Le renard.7z");
    write_solid_7z(&sevenz, &entries);
    let zip = out.path().join("Le renard.zip");
    write_zip(&zip, &entries);

    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();
    let (outcome, ticks) = send(app_data.path(), volume.path(), &sevenz);
    let file = outcome.expect("the 7z is sent");
    assert_eq!(
        file.sent.effect,
        SendEffect::Written {
            instead_of: CopyDifference::Absent
        }
    );
    assert_eq!(file.title, "Le renard et la lune");
    assert_eq!(file.sent.pack_uuid, PACK_UUID);

    // The archive written for the send is gone: the staging area is empty,
    // and nothing was retained beside it.
    assert_eq!(staged(app_data.path()), Vec::<PathBuf>::new());
    let kept: Vec<String> = snapshot(app_data.path()).into_keys().collect();
    assert_eq!(
        kept,
        Vec::<String>::new(),
        "nothing is kept on the computer"
    );

    // Writing that archive is part of the preparation, on the one scale of
    // the send: the percent never goes back, and the write comes last.
    assert!(
        ticks.windows(2).all(|w| w[0].percent <= w[1].percent),
        "{ticks:?}"
    );
    // The archive written for the send takes the first 20 % of the scale,
    // and says so as it ends; the send's own ticks fill the rest.
    assert_eq!(
        ticks.first().copied(),
        Some(SendProgress {
            percent: 20,
            phase: SendPhase::Preparing
        })
    );
    assert!(ticks.iter().all(|tick| tick.percent >= 20), "{ticks:?}");
    assert_eq!(
        ticks.last().map(|tick| tick.phase),
        Some(SendPhase::Writing)
    );
    assert_eq!(ticks.last().map(|tick| tick.percent), Some(99));

    // The device holds the very files the documented archive gives: sent
    // to another device of the same key, the zip writes the same pack.
    let twin = scratch_v3_volume();
    let (from_zip, _) = send(app_data.path(), twin.path(), &zip);
    from_zip.expect("the zip is sent");
    assert_eq!(
        snapshot(&pack_folder(volume.path())),
        snapshot(&pack_folder(twin.path()))
    );

    // The 7z again: converted again, compared with the device, not written
    // — and the archive written for THAT send is gone too.
    let on_device = snapshot(volume.path());
    let (again, _) = send(app_data.path(), volume.path(), &sevenz);
    assert_eq!(
        again.expect("the send settles").sent.effect,
        SendEffect::AlreadyThere(HeldProof::DeviceFiles)
    );
    assert_eq!(snapshot(volume.path()), on_device);
    assert_eq!(staged(app_data.path()), Vec::<PathBuf>::new());
}

#[test]
fn the_archive_written_for_a_send_lives_beside_the_retained_archives_while_the_send_runs() {
    let out = TempDir::new().expect("out");
    let sevenz = out.path().join("Le renard.7z");
    write_solid_7z(&sevenz, &documented_entries(Some("Le renard et la lune")));
    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();

    // What the staging area of the archive store holds at each tick: the
    // name of each entry, and whether it holds the archive.
    let seen: Mutex<Vec<Vec<(String, bool)>>> = Mutex::new(Vec::new());
    send_archive_file_to_device(
        &scanner(volume.path()),
        &SystemDeviceV3PackWriter,
        app_data.path(),
        &SendArchiveFileRequest {
            device_identifier: detected_identifier(volume.path()),
            archive_path: sevenz.clone(),
        },
        Duration::from_secs(30),
        &|_| {
            let held = staged(app_data.path())
                .iter()
                .map(|folder| {
                    let name = folder
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    (name, folder.join("pack.zip").is_file())
                })
                .collect();
            seen.lock().expect("seen").push(held);
        },
    )
    .expect("the 7z is sent");

    // A pack can weigh gigabytes: it is written on the volume of the
    // archive store — never in the system's temporary folder —, in ONE
    // folder of its own, from the conversion to the last tick of the send.
    let seen = seen.into_inner().expect("seen");
    assert!(!seen.is_empty());
    for held in &seen {
        assert_eq!(held.len(), 1, "{held:?}");
        let (name, holds_the_archive) = &held[0];
        assert!(name.starts_with("send-"), "{name}");
        assert!(holds_the_archive, "{name}");
    }
    // …and it is gone once the send settled.
    assert_eq!(staged(app_data.path()), Vec::<PathBuf>::new());
}

#[test]
fn the_archive_written_for_a_send_is_removed_when_the_device_refuses_the_write() {
    let out = TempDir::new().expect("out");
    let sevenz = out.path().join("Le renard.7z");
    write_solid_7z(&sevenz, &documented_entries(Some("Le renard et la lune")));
    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();
    // Where the packs go is a FILE on this volume: the write is refused
    // AFTER the archive was converted and the pack prepared.
    std::fs::write(volume.path().join(".content"), b"not a folder").expect(".content");
    let before = snapshot(volume.path());

    let (outcome, _) = send(app_data.path(), volume.path(), &sevenz);
    let err = outcome.expect_err("the device refuses the write");
    let v = serde_json::to_value(&err).expect("ser");
    assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
    assert_eq!(v["details"]["source"], "device_write");
    // The device kept what it held, and the computer keeps nothing.
    assert_eq!(snapshot(volume.path()), before);
    assert_eq!(staged(app_data.path()), Vec::<PathBuf>::new());
    assert_eq!(snapshot(app_data.path()).len(), 0);
}

#[test]
fn a_device_that_is_gone_is_known_before_the_archive_is_converted() {
    let out = TempDir::new().expect("out");
    let sevenz = out.path().join("Le renard.7z");
    write_solid_7z(&sevenz, &documented_entries(Some("Le renard et la lune")));
    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();
    let identifier = detected_identifier(volume.path());
    // Unplugged: the volume no longer carries a device.
    let gone = TempDir::new().expect("nothing mounted");

    let err = send_archive_file_to_device(
        &scanner(gone.path()),
        &SystemDeviceV3PackWriter,
        app_data.path(),
        &SendArchiveFileRequest {
            device_identifier: identifier,
            archive_path: sevenz,
        },
        Duration::from_secs(30),
        &|_| {},
    )
    .expect_err("no device, no send");
    let v = serde_json::to_value(&err).expect("ser");
    assert_eq!(v["details"]["source"], "device_changed");
    // Nothing was prepared for a send that could not happen.
    assert!(!resolve_source_archives_dir(app_data.path()).exists());
}

#[test]
fn a_file_that_holds_no_pack_is_refused_and_the_device_is_not_touched() {
    let out = TempDir::new().expect("out");
    let app_data = TempDir::new().expect("app data");
    let volume = scratch_v3_volume();
    let before = snapshot(volume.path());

    // A zip that carries no pack.
    let photos = out.path().join("photos.zip");
    write_zip(&photos, &[("vacances.txt".to_string(), b"rien".to_vec())]);
    // A file that is no archive at all, under an archive's name.
    let fake = out.path().join("fausse.7z");
    std::fs::write(&fake, b"pas une archive").expect("fake");

    for archive in [&photos, &fake] {
        let (outcome, ticks) = send(app_data.path(), volume.path(), archive);
        let err = outcome.expect_err("no pack, no send");
        let v = serde_json::to_value(&err).expect("ser");
        assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
        assert_eq!(
            v["message"],
            "Envoi impossible: cette archive ne contient pas une histoire que Rustory sait lire."
        );
        assert_eq!(v["details"]["source"], "archive");
        assert_eq!(v["details"]["cause"], "not_a_pack");
        assert!(ticks.is_empty(), "nothing was prepared");
    }
    assert_eq!(snapshot(volume.path()), before);
    assert_eq!(snapshot(app_data.path()).len(), 0);

    // A file that is gone by the time its turn comes is said to be gone,
    // not to hold no pack.
    let gone = out.path().join("partie.zip");
    let (outcome, ticks) = send(app_data.path(), volume.path(), &gone);
    let err = outcome.expect_err("no file, no send");
    let v = serde_json::to_value(&err).expect("ser");
    assert_eq!(v["code"], "DEVICE_WRITE_FAILED");
    assert_eq!(
        v["message"],
        "Envoi impossible: le fichier de l'archive est introuvable."
    );
    assert_eq!(
        v["userAction"],
        "Vérifie que le fichier est toujours à sa place puis dépose-le à nouveau."
    );
    assert_eq!(v["details"]["source"], "archive");
    assert_eq!(v["details"]["cause"], "missing_file");
    assert!(ticks.is_empty(), "nothing was prepared");
    assert_eq!(snapshot(volume.path()), before);
    assert_eq!(snapshot(app_data.path()).len(), 0);

    // A pointer that is no absolute path is refused before anything is read.
    let err = send_archive_file_to_device(
        &scanner(volume.path()),
        &SystemDeviceV3PackWriter,
        app_data.path(),
        &SendArchiveFileRequest {
            device_identifier: detected_identifier(volume.path()),
            archive_path: PathBuf::from("Le renard.zip"),
        },
        Duration::from_secs(30),
        &|_| {},
    )
    .expect_err("a relative path is no pointer");
    let v = serde_json::to_value(&err).expect("ser");
    assert_eq!(v["details"]["cause"], "invalid_path");
    assert_eq!(snapshot(volume.path()), before);
}
