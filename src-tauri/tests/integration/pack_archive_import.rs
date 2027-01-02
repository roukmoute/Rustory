//! A pack that left a device IN THE CLEAR, created as a story and sent
//! again — end to end through the public services.
//!
//! A collection presented `Au choix` is sent to a scratch V3 volume by the
//! real pack writer. Its files are then read in the clear — deciphered with
//! THAT volume's own key, as a tool that exports the packs of one's own
//! device reads them — and packed the two ways such a pack travels:
//!
//! - the zip a pack exported in the clear is (`.plain.pk`: `li.plain`,
//!   `rf/000/NAME.bmp`, `uuid.bin`, `_metadata.json`…);
//! - a solid 7z holding the pack's folder as the device lays it out.
//!
//! Another library creates a story from each archive, then sends it to a
//! second volume: the listener meets the same pack, stage for stage.
//!
//! The folder of the pack AS THE VOLUME HOLDS IT — ciphered — is refused
//! with its reason, in either container, and creates nothing.

use std::io::Write;
use std::path::Path;
use std::time::Duration;

use rustory_lib::application::device::send::{
    send_archive_to_device, send_story_pack_to_device, SendArchiveRequest, SendStoryPackRequest,
    SentToDevice,
};
use rustory_lib::application::device::story_pack::plan_story_pack;
use rustory_lib::application::device::{read_connected_lunii, ConnectedLuniiOutcome};
use rustory_lib::application::import_export::archive_creation::CIPHERED_PACK_MESSAGE;
use rustory_lib::application::import_export::{
    accept_structured_archive_creation, analyze_structured_archive,
};
use rustory_lib::application::story::node::{
    attach_node_media, save_node_content, store_node_media, AttachNodeMediaInput,
    SaveNodeContentInput,
};
use rustory_lib::application::story::presentation::{
    attach_recorded_announcement, set_layout, AnnouncementTarget,
};
use rustory_lib::application::story::structure::add_node;
use rustory_lib::application::story::{create_story, CreateStoryInput};
use rustory_lib::domain::device::StoryLayout;
use rustory_lib::domain::import::{RecognitionAspect, RecognitionCategory};
use rustory_lib::domain::shared::AppErrorCode;
use rustory_lib::domain::transfer::pack_uuid_bytes;
use rustory_lib::infrastructure::db::{self, DbHandle};
use rustory_lib::infrastructure::device::{
    audio_is_device_ready, v3_decipher_in_place, v3_story_key_iv, SystemDeviceScanner,
    SystemDeviceV3PackWriter,
};
use rustory_lib::infrastructure::filesystem::{
    resolve_db_path, resolve_node_media_dir, resolve_source_archive_path,
    resolve_source_archives_dir, MediaKind,
};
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
/// duration is a distinct sound (the media store names a file by content).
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

/// A real PNG picture.
fn png() -> Vec<u8> {
    let img = image::RgbaImage::from_fn(96, 64, |x, y| {
        image::Rgba([(x * 2) as u8, (y * 3) as u8, 120, 255])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .expect("encode png");
    out.into_inner()
}

/// A collection presented `Au choix`, written the way the editor writes it:
/// three stories with their sound, a picture on the first, a spoken
/// question and one spoken announcement per story. Its id.
fn collection(library: &mut Library) -> String {
    let id = create_story(
        &mut library.db,
        CreateStoryInput {
            title: "La Collection".into(),
        },
    )
    .expect("create story")
    .id;
    let mut episodes = vec!["n1".to_string()];
    for _ in 0..2 {
        let added = add_node(&mut library.db, &id, None).expect("add an episode");
        episodes.push(added.structure.nodes.last().expect("a node").id.clone());
    }
    for (index, node) in episodes.iter().enumerate() {
        save_node_content(
            &mut library.db,
            library.app_data.path(),
            SaveNodeContentInput {
                story_id: id.clone(),
                node_id: node.clone(),
                text: String::new(),
                label: format!("Histoire {}", index + 1),
            },
        )
        .expect("label the node");
        attach_node_media(
            &mut library.db,
            library.app_data.path(),
            AttachNodeMediaInput {
                story_id: id.clone(),
                node_id: node.clone(),
                kind: MediaKind::Audio,
                bytes: wav(0.30 + 0.05 * index as f64),
            },
        )
        .expect("attach the sound");
    }
    attach_node_media(
        &mut library.db,
        library.app_data.path(),
        AttachNodeMediaInput {
            story_id: id.clone(),
            node_id: "n1".into(),
            kind: MediaKind::Image,
            bytes: png(),
        },
    )
    .expect("attach the picture");
    set_layout(&library.db, &id, StoryLayout::Menu).expect("present it `Au choix`");
    let mut announce = |target: AnnouncementTarget, seconds: f64| {
        let prepared = store_node_media(library.app_data.path(), MediaKind::Audio, &wav(seconds))
            .expect("store the recording");
        attach_recorded_announcement(&mut library.db, &id, &target, prepared)
            .expect("attach the announcement");
    };
    announce(AnnouncementTarget::Question, 0.50);
    for (index, node) in episodes.iter().enumerate() {
        let target = AnnouncementTarget::Chapter {
            node_id: node.clone(),
        };
        announce(target, 0.55 + 0.05 * index as f64);
    }
    id
}

/// Another pack already on the volume (a `.pi` holds whole 16-byte entries).
const OTHER_PACK: [u8; 16] = [
    0x01, 0xa0, 0x6e, 0xd9, 0x20, 0x40, 0x77, 0xc1, 0x9e, 0x03, 0xb8, 0xf4, 0x29, 0xf4, 0xe9, 0x54,
];

/// A scratch volume carrying the markers of a Lunii V3: a `.md` of the V3
/// metadata version with a serial and a content key, a `.pi`, a `.bt`. Every
/// volume of these tests carries the SAME key — a fixture of the test.
fn scratch_v3_volume() -> (TempDir, Vec<u8>) {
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
    (dir, md)
}

/// The identifier the device panel holds, read from the volume itself.
fn device_identifier(scanner: &SystemDeviceScanner) -> String {
    match read_connected_lunii(scanner, Duration::from_secs(30)).expect("scan the volume") {
        ConnectedLuniiOutcome::Supported(profile) => profile.device_identifier,
        other => panic!("the scratch volume is not a supported device: {other:?}"),
    }
}

/// Send the library's own story `story_id` to `volume`, laid out from its
/// structure.
fn send_story(library: &Library, volume: &Path, story_id: &str) -> SentToDevice {
    let pack = plan_story_pack(&library.db, story_id).expect("plan the pack");
    let scanner = SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()]);
    send_story_pack_to_device(
        &scanner,
        &SystemDeviceV3PackWriter,
        &SendStoryPackRequest {
            device_identifier: device_identifier(&scanner),
            pack,
            media_dir: resolve_node_media_dir(library.app_data.path()),
        },
        Duration::from_secs(30),
        &|_| {},
    )
    .expect("send the story")
}

/// Send the pack archive the library kept for `story_id` to `volume` — what
/// "Envoyer vers la Lunii" does for a story created from a pack archive.
fn send_retained_archive(library: &Library, volume: &Path, story_id: &str) -> SentToDevice {
    let scanner = SystemDeviceScanner::with_explicit_mount_roots(vec![volume.to_path_buf()]);
    send_archive_to_device(
        &scanner,
        &SystemDeviceV3PackWriter,
        &SendArchiveRequest {
            device_identifier: device_identifier(&scanner),
            archive_path: resolve_source_archive_path(library.app_data.path(), story_id),
            story_title: None,
        },
        Duration::from_secs(30),
        &|_| {},
    )
    .expect("send the retained archive")
}

/// The files of one pack of a volume, each under its path in the pack
/// (`ni`, `li`, `rf/000/NAME`…), in a stable order.
fn pack_files(content: &Path) -> Vec<(String, Vec<u8>)> {
    fn walk(root: &Path, dir: &Path, files: &mut Vec<(String, Vec<u8>)>) {
        let mut entries: Vec<_> = std::fs::read_dir(dir)
            .expect("a folder of the pack")
            .map(|entry| entry.expect("an entry").path())
            .collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                walk(root, &path, files);
            } else {
                let relative = path
                    .strip_prefix(root)
                    .expect("under the pack")
                    .components()
                    .map(|part| part.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/");
                files.push((relative, std::fs::read(&path).expect("a file of the pack")));
            }
        }
    }
    let mut files = Vec::new();
    walk(content, content, &mut files);
    files
}

/// The same files IN THE CLEAR: everything but the node index (which a
/// device keeps in the clear) and the authorization file deciphered with the
/// volume's own key.
fn in_the_clear(files: &[(String, Vec<u8>)], md: &[u8]) -> Vec<(String, Vec<u8>)> {
    let (key, iv) = v3_story_key_iv(md).expect("the volume's key");
    files
        .iter()
        .filter(|(path, _)| path != "bt")
        .map(|(path, bytes)| {
            let mut bytes = bytes.clone();
            if path != "ni" {
                v3_decipher_in_place(&mut bytes, &key, &iv);
            }
            (path.clone(), bytes)
        })
        .collect()
}

fn file<'a>(files: &'a [(String, Vec<u8>)], path: &str) -> &'a [u8] {
    &files
        .iter()
        .find(|(name, _)| name == path)
        .unwrap_or_else(|| panic!("the pack has no {path}"))
        .1
}

/// One stage as the listener meets it on the device: what it shows and
/// plays, and where OK and HOME lead — the stages of the wheel entered and
/// the entry it is entered on.
struct PlayedStage {
    image: Option<Vec<u8>>,
    audio: Option<Vec<u8>>,
    ok: Option<(Vec<i32>, i32)>,
    home: Option<(Vec<i32>, i32)>,
    /// wheel, ok, home, pause, autoplay.
    controls: [bool; 5],
}

/// Read a pack in the clear the way a device walks it — independently of
/// the application's own reader.
fn played_stages(plain: &[(String, Vec<u8>)]) -> Vec<PlayedStage> {
    let ni = file(plain, "ni");
    let u32_at = |at: usize| u32::from_le_bytes(ni[at..at + 4].try_into().expect("u32")) as usize;
    let i32_at = |at: usize| i32::from_le_bytes(ni[at..at + 4].try_into().expect("i32"));
    let flag_at = |at: usize| i16::from_le_bytes(ni[at..at + 2].try_into().expect("i16")) != 0;
    let (offset, record, count) = (u32_at(4), u32_at(8), u32_at(12));
    assert_eq!((offset, record), (512, 44), "the node index layout");
    assert_eq!(ni.len(), offset + record * count);
    let names = |table: &str, count: usize| -> Vec<String> {
        file(plain, table)
            .chunks_exact(12)
            .take(count)
            .map(|entry| {
                assert_eq!(&entry[..4], b"000\\");
                String::from_utf8(entry[4..].to_vec()).expect("an ascii name")
            })
            .collect()
    };
    let pictures = names("ri", u32_at(16));
    let sounds = names("si", u32_at(20));
    let option_lists: Vec<i32> = file(plain, "li")
        .chunks_exact(4)
        .map(|entry| i32::from_le_bytes(entry.try_into().expect("i32")))
        .collect();
    let media = |tree: &str, names: &[String], index: i32| -> Option<Vec<u8>> {
        let name = names.get(usize::try_from(index).ok()?)?;
        Some(file(plain, &format!("{tree}/000/{name}")).to_vec())
    };
    let wheel = |at: usize| -> Option<(Vec<i32>, i32)> {
        let first = usize::try_from(i32_at(at)).ok()?;
        let entries = option_lists[first..first + i32_at(at + 4) as usize].to_vec();
        Some((entries, i32_at(at + 8)))
    };
    (0..count)
        .map(|index| {
            let at = offset + index * record;
            PlayedStage {
                image: media("rf", &pictures, i32_at(at)),
                audio: media("sf", &sounds, i32_at(at + 4)),
                ok: wheel(at + 8),
                home: wheel(at + 20),
                controls: [
                    flag_at(at + 32),
                    flag_at(at + 34),
                    flag_at(at + 36),
                    flag_at(at + 38),
                    flag_at(at + 40),
                ],
            }
        })
        .collect()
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

/// Pack `entries` as a SOLID 7z — one compression block for every entry,
/// the way 7-Zip packs by default.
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

/// `files` under the folder `folder` of an archive.
fn under(folder: &str, files: &[(String, Vec<u8>)]) -> Vec<(String, Vec<u8>)> {
    files
        .iter()
        .map(|(path, bytes)| (format!("{folder}/{path}"), bytes.clone()))
        .collect()
}

/// The canonical structure of story `id`.
fn structure_of(db: &DbHandle, id: &str) -> serde_json::Value {
    let json: String = db
        .conn()
        .query_row(
            "SELECT structure_json FROM stories WHERE id = ?1",
            rusqlite::params![id],
            |row| row.get(0),
        )
        .expect("structure");
    serde_json::from_str(&json).expect("json")
}

#[test]
fn a_pack_read_in_the_clear_from_a_device_is_created_as_a_story_and_sent_as_the_same_pack() {
    // Another library sends its collection to a device.
    let mut other = library();
    let source = collection(&mut other);
    let (origin, md) = scratch_v3_volume();
    let sent = send_story(&other, origin.path(), &source);
    assert_eq!(sent.pack_uuid, source);
    let content = |root: &Path| root.join(".content").join(&sent.short_id);

    // The pack, read in the clear from that device. A cover, the spoken
    // question, three wheel entries and their three stories.
    let stored = pack_files(&content(origin.path()));
    let plain = in_the_clear(&stored, &md);
    let reference = played_stages(&plain);
    assert_eq!(reference.len(), 8);
    assert_eq!(reference[1].ok, Some((vec![2, 3, 4], 0)));
    assert!(reference.iter().all(|stage| stage.audio.is_some()));

    let out = TempDir::new().expect("out");
    // The zip a pack exported in the clear is: the index files under their
    // `.plain` names, each media under its extension, the pack identity and
    // what the exporting tool knows of the pack.
    let exported: Vec<(String, Vec<u8>)> = plain
        .iter()
        .map(|(path, bytes)| {
            let name = match path.as_str() {
                "ni" => "ni".to_string(),
                "li" | "ri" | "si" => format!("{path}.plain"),
                picture if picture.starts_with("rf/") => format!("{picture}.bmp"),
                sound => format!("{sound}.mp3"),
            };
            (name, bytes.clone())
        })
        .chain([
            (
                "uuid.bin".to_string(),
                pack_uuid_bytes(&source).expect("uuid bytes").to_vec(),
            ),
            (
                "_metadata.json".to_string(),
                serde_json::json!({
                    "uuid": source,
                    "title": "La Collection",
                    "description": "Trois histoires au choix."
                })
                .to_string()
                .into_bytes(),
            ),
        ])
        .collect();
    let plain_export = out
        .path()
        .join(format!("La Collection.{}.plain.pk", sent.short_id));
    write_zip(&plain_export, &exported);
    // The pack's folder as the device lays it out, in the clear, under the
    // pack's name without its hyphens — in a solid 7z, beside a file that
    // has nothing to do with it.
    let folder = source.replace('-', "").to_uppercase();
    let mut in_its_folder = under(&folder, &plain);
    in_its_folder.push(("LISEZ-MOI.txt".to_string(), b"Un pack du grenier.".to_vec()));
    let sevenz = out.path().join("Le pack du grenier.7z");
    write_solid_7z(&sevenz, &in_its_folder);

    for (archive, title, reviewed) in [
        // The export names its pack: nothing to review.
        (&plain_export, "La Collection", false),
        // The bare folder carries no title: the story takes the archive's,
        // and the card says so.
        (&sevenz, "Le pack du grenier", true),
    ] {
        let mut here = library();
        let card = accept_structured_archive_creation(&mut here.db, here.app_data.path(), archive)
            .unwrap_or_else(|err| panic!("{title}: {err:?}"));
        assert_eq!(card.title, title);
        assert_eq!(card.import_report.is_some(), reviewed, "{title}");
        assert!(card.sendable, "{title}: sendable from the archive kept");

        // The story: one node per stage, the pack's own identity on the
        // first, and the wheels of the pack as the options of its nodes.
        let structure = structure_of(&here.db, &card.id);
        let nodes = structure["nodes"].as_array().expect("nodes");
        assert_eq!(nodes.len(), 8, "{title}");
        assert_eq!(structure["startNodeId"], source.as_str());
        let id = |index: usize| nodes[index]["id"].as_str().expect("id").to_string();
        let targets = |index: usize| -> Vec<String> {
            nodes[index]["options"]
                .as_array()
                .expect("options")
                .iter()
                .map(|option| option["target"].as_str().expect("target").to_string())
                .collect()
        };
        assert_eq!(targets(0), vec![id(1)], "the cover leads to the question");
        assert_eq!(targets(1), vec![id(2), id(3), id(4)], "the wheel");
        assert_eq!(targets(2), vec![id(5)], "an entry plays its story");
        assert_eq!(
            targets(5),
            vec![id(2), id(3), id(4)],
            "a story returns to the wheel"
        );
        assert!(nodes.iter().all(|node| node["audioAssetId"].is_string()));
        assert!(nodes[0]["imageAssetId"].is_string());

        // Sent to another device of the same key: the listener meets the
        // same pack, stage for stage.
        let (volume, same_md) = scratch_v3_volume();
        assert_eq!(same_md, md);
        let again = send_retained_archive(&here, volume.path(), &card.id);
        assert_eq!(
            again.pack_uuid, source,
            "{title}: the pack keeps its identity"
        );
        assert_eq!(again.short_id, sent.short_id);
        assert_eq!(
            (again.image_count, again.audio_count),
            (sent.image_count, sent.audio_count)
        );
        let replayed_files = in_the_clear(&pack_files(&content(volume.path())), &md);
        let replayed = played_stages(&replayed_files);
        assert_eq!(replayed.len(), reference.len());
        for (index, (replayed, reference)) in replayed.iter().zip(&reference).enumerate() {
            assert!(
                replayed.image == reference.image,
                "{title}, stage {index}: the picture"
            );
            assert!(
                replayed.audio == reference.audio,
                "{title}, stage {index}: the sound"
            );
            assert_eq!(replayed.ok, reference.ok, "{title}, stage {index}: OK");
            assert_eq!(
                replayed.home, reference.home,
                "{title}, stage {index}: HOME"
            );
            assert_eq!(
                replayed.controls, reference.controls,
                "{title}, stage {index}: the controls"
            );
        }
        // The node index is the very same file, and every sound is still a
        // device sound.
        assert_eq!(file(&replayed_files, "ni"), file(&plain, "ni"), "{title}");
        for stage in &replayed {
            let sound = stage.audio.as_ref().expect("a sound");
            assert!(audio_is_device_ready(sound), "{title}");
        }
        // The pack is indexed once on that device, after the one it held.
        let pi = std::fs::read(volume.path().join(".pi")).expect(".pi");
        let entry = pack_uuid_bytes(&source).expect("uuid bytes");
        assert_eq!(pi, [OTHER_PACK, entry].concat(), "{title}");
    }
}

#[test]
fn the_folder_of_a_pack_as_a_device_stores_it_is_refused_with_its_reason() {
    let mut other = library();
    let source = collection(&mut other);
    let (origin, _md) = scratch_v3_volume();
    let sent = send_story(&other, origin.path(), &source);
    // The pack's folder copied off the volume, as it is: ciphered.
    let stored = pack_files(&origin.path().join(".content").join(&sent.short_id));
    let out = TempDir::new().expect("out");
    let sevenz = out.path().join("Copie du pack.7z");
    write_solid_7z(&sevenz, &under(&source, &stored));
    let zipped = out.path().join("Copie du pack.zip");
    write_zip(&zipped, &stored);

    let mut here = library();
    for archive in [&sevenz, &zipped] {
        // The review names what the archive is, and offers nothing to
        // create.
        let outcome = analyze_structured_archive(archive).expect("analyze");
        assert!(outcome.analysis.creatable.is_none());
        assert_eq!(outcome.analysis.findings.len(), 1);
        let finding = &outcome.analysis.findings[0];
        assert_eq!(finding.aspect, RecognitionAspect::Envelope);
        assert_eq!(finding.category, RecognitionCategory::Blocking);
        assert_eq!(finding.message.as_deref(), Some(CIPHERED_PACK_MESSAGE));

        // Accepting it anyway is refused the same.
        let err = accept_structured_archive_creation(&mut here.db, here.app_data.path(), archive)
            .expect_err("refused");
        assert_eq!(err.code, AppErrorCode::ImportFailed);
    }
    let stories: i64 = here
        .db
        .conn()
        .query_row("SELECT COUNT(*) FROM stories", [], |row| row.get(0))
        .expect("count");
    assert_eq!(stories, 0);
    assert!(!resolve_source_archives_dir(here.app_data.path()).exists());
    assert!(!resolve_node_media_dir(here.app_data.path()).exists());
}
