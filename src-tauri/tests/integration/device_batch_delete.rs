//! Several stories deleted from the SAME device in one gesture, through the
//! public delete service, the real scanner and the real pack deleter, on a
//! scratch volume carrying the markers of a Lunii V3.
//!
//! A device's identifier follows its pack index: a pack delisted from the
//! device changes it. A batch is therefore ONE engagement — detected and
//! gated once, then deleted pack after pack on the mount that detection
//! resolved — and what it leaves behind is checked on the volume itself.

use std::path::Path;
use std::time::Duration;

use rustory_lib::application::device::delete::{
    delete_device_stories, DeleteDeviceStoriesRequest, DeviceStoryDeletion,
};
use rustory_lib::application::device::{read_connected_lunii, ConnectedLuniiOutcome};
use rustory_lib::domain::shared::AppErrorCode;
use rustory_lib::domain::transfer::{pack_uuid_bytes, short_id_from_pack_uuid};
use rustory_lib::infrastructure::device::{SystemDevicePackDeleter, SystemDeviceScanner};
use tempfile::TempDir;

const FIRST: &str = "11111111-1111-1111-1111-1111aaaaaaaa";
const SECOND: &str = "22222222-2222-2222-2222-2222bbbbbbbb";
const THIRD: &str = "33333333-3333-3333-3333-3333cccccccc";
const FOURTH: &str = "44444444-4444-4444-4444-4444dddddddd";
/// A canonical pack the volume never held.
const NEVER_THERE: &str = "99999999-9999-9999-9999-9999eeeeeeee";

/// A scratch volume carrying the markers of a Lunii V3, listing `packs` in
/// that order, each with a content folder holding two files.
fn scratch_v3_volume(packs: &[&str]) -> TempDir {
    let dir = TempDir::new().expect("volume");
    let mut md = vec![0u8; 256];
    md[0] = 7;
    md[0x1A..0x28].copy_from_slice(b"0123456789abcd");
    for (i, byte) in md.iter_mut().enumerate().skip(0x40).take(32) {
        *byte = i as u8;
    }
    std::fs::write(dir.path().join(".md"), &md).expect(".md");
    let mut pi = Vec::new();
    for pack in packs {
        pi.extend_from_slice(&pack_uuid_bytes(pack).expect("canonical uuid"));
    }
    std::fs::write(dir.path().join(".pi"), &pi).expect(".pi");
    std::fs::write(dir.path().join(".bt"), b"bt").expect(".bt");
    for pack in packs {
        let content = content_dir(dir.path(), pack);
        std::fs::create_dir_all(content.join("rf").join("000")).expect("content dir");
        std::fs::write(content.join("ni"), b"node index").expect("ni");
        std::fs::write(content.join("rf").join("000").join("00000000"), b"image").expect("rf");
    }
    dir
}

fn content_dir(volume: &Path, pack: &str) -> std::path::PathBuf {
    volume
        .join(".content")
        .join(short_id_from_pack_uuid(pack).expect("short id"))
}

/// The packs the volume's index lists, in order.
fn listed(volume: &Path) -> Vec<[u8; 16]> {
    std::fs::read(volume.join(".pi"))
        .expect("read .pi")
        .chunks_exact(16)
        .map(|chunk| <[u8; 16]>::try_from(chunk).expect("16 bytes"))
        .collect()
}

fn bytes_of(packs: &[&str]) -> Vec<[u8; 16]> {
    packs
        .iter()
        .map(|pack| pack_uuid_bytes(pack).expect("canonical uuid"))
        .collect()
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

fn request(device_identifier: &str, packs: &[&str]) -> DeleteDeviceStoriesRequest {
    DeleteDeviceStoriesRequest {
        device_identifier: device_identifier.to_string(),
        pack_uuids: packs.iter().map(|pack| pack.to_string()).collect(),
    }
}

#[test]
fn a_batch_delists_its_packs_and_removes_their_content_leaving_the_others() {
    let volume = scratch_v3_volume(&[FIRST, SECOND, THIRD, FOURTH]);
    let before = detected_identifier(volume.path());
    let mut settled = Vec::new();

    // Not in index order, and with a pack the device never held: the order
    // is the caller's, and an absent pack is a no-op that stops nothing.
    let out = delete_device_stories(
        &scanner(volume.path()),
        &SystemDevicePackDeleter,
        &request(&before, &[THIRD, NEVER_THERE, FIRST]),
        Duration::from_secs(30),
        &mut |n| settled.push(n),
    )
    .expect("the batch settles");

    assert_eq!(
        out.results,
        vec![
            (THIRD.to_string(), DeviceStoryDeletion::Deleted),
            (NEVER_THERE.to_string(), DeviceStoryDeletion::NotPresent),
            (FIRST.to_string(), DeviceStoryDeletion::Deleted),
        ]
    );
    assert!(out.failure.is_none());
    assert_eq!(settled, vec![1, 2, 3]);

    // The index keeps the other packs, in their order; the deleted packs'
    // content is gone, the others' is untouched.
    assert_eq!(listed(volume.path()), bytes_of(&[SECOND, FOURTH]));
    assert!(!content_dir(volume.path(), FIRST).exists());
    assert!(!content_dir(volume.path(), THIRD).exists());
    for kept in [SECOND, FOURTH] {
        let content = content_dir(volume.path(), kept);
        assert_eq!(
            std::fs::read(content.join("ni")).expect("ni"),
            b"node index"
        );
        assert!(content.join("rf").join("000").join("00000000").is_file());
    }

    // The device answers to another identifier once its index changed: the
    // one the batch was engaged with is now stale, and a batch that presents
    // it is refused BEFORE any write.
    let after = detected_identifier(volume.path());
    assert_ne!(after, before);
    let err = delete_device_stories(
        &scanner(volume.path()),
        &SystemDevicePackDeleter,
        &request(&before, &[SECOND]),
        Duration::from_secs(30),
        &mut |_| panic!("nothing may settle on a refused batch"),
    )
    .expect_err("a stale identifier is refused");
    assert_eq!(err.code, AppErrorCode::DeviceDeleteFailed);
    assert_eq!(
        err.details.as_ref().expect("details")["cause"],
        "identifier_mismatch"
    );
    assert_eq!(listed(volume.path()), bytes_of(&[SECOND, FOURTH]));
    assert!(content_dir(volume.path(), SECOND).exists());
}

#[test]
fn a_batch_of_every_story_keeps_the_last_one_so_the_device_stays_a_device() {
    let volume = scratch_v3_volume(&[FIRST, SECOND, THIRD]);
    let identifier = detected_identifier(volume.path());

    let out = delete_device_stories(
        &scanner(volume.path()),
        &SystemDevicePackDeleter,
        &request(&identifier, &[FIRST, SECOND, THIRD]),
        Duration::from_secs(30),
        &mut |_| {},
    )
    .expect("the batch settles");

    // The index is never emptied: the last story of the batch stays, whole.
    assert_eq!(
        out.results,
        vec![
            (FIRST.to_string(), DeviceStoryDeletion::Deleted),
            (SECOND.to_string(), DeviceStoryDeletion::Deleted),
            (THIRD.to_string(), DeviceStoryDeletion::Failed),
        ]
    );
    let failure = out
        .failure
        .as_ref()
        .expect("the refusal that stopped the batch");
    assert_eq!(failure.code, AppErrorCode::DeviceDeleteFailed);
    assert_eq!(
        failure.details.as_ref().expect("details")["source"],
        "last_story"
    );
    assert_eq!(listed(volume.path()), bytes_of(&[THIRD]));
    assert!(!content_dir(volume.path(), FIRST).exists());
    assert!(!content_dir(volume.path(), SECOND).exists());
    assert_eq!(
        std::fs::read(content_dir(volume.path(), THIRD).join("ni")).expect("ni"),
        b"node index"
    );

    // An emptied index would read as a volume whose markers are incomplete.
    // The device is still detected, so a story can be added to it — or this
    // last one deleted once another is there.
    assert!(!detected_identifier(volume.path()).is_empty());
}
