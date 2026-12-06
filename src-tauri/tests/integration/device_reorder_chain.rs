//! Several moves on the SAME device one after the other — what dragging
//! stories around the wheel does — through the public reorder service, the
//! real scanner and the real index writer, on a scratch volume carrying the
//! markers of a Lunii V3.
//!
//! A device's identifier follows its pack index, which a reorder rewrites.
//! So a reorder returns the identifier the device answers to once the order
//! is written, and the next move presents THAT one — never a stale
//! identifier, never a detection in between.

use std::path::Path;
use std::time::Duration;

use rustory_lib::application::device::reorder::{
    reorder_device_stories, ReorderDeviceStoriesRequest, ReorderedDeviceStories,
};
use rustory_lib::application::device::{read_connected_lunii, ConnectedLuniiOutcome};
use rustory_lib::domain::shared::AppError;
use rustory_lib::domain::transfer::pack_uuid_bytes;
use rustory_lib::infrastructure::device::{SystemDevicePackReorderer, SystemDeviceScanner};
use tempfile::TempDir;

const FIRST: &str = "11111111-1111-1111-1111-1111aaaaaaaa";
const SECOND: &str = "22222222-2222-2222-2222-2222bbbbbbbb";
const THIRD: &str = "33333333-3333-3333-3333-3333cccccccc";

/// A scratch volume carrying the markers of a Lunii V3, listing `packs`.
fn scratch_v3_volume(packs: &[&str]) -> TempDir {
    let dir = TempDir::new().expect("volume");
    let mut md = vec![0u8; 256];
    md[0] = 7;
    md[0x1A..0x28].copy_from_slice(b"0123456789abcd");
    for (i, byte) in md.iter_mut().enumerate().skip(0x40).take(32) {
        *byte = i as u8;
    }
    std::fs::write(dir.path().join(".md"), &md).expect(".md");
    std::fs::write(dir.path().join(".pi"), index_of(packs)).expect(".pi");
    std::fs::write(dir.path().join(".bt"), b"bt").expect(".bt");
    dir
}

fn index_of(packs: &[&str]) -> Vec<u8> {
    packs
        .iter()
        .flat_map(|pack| pack_uuid_bytes(pack).expect("canonical uuid"))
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

fn reorder(
    volume: &Path,
    device_identifier: &str,
    order: &[&str],
) -> Result<ReorderedDeviceStories, AppError> {
    reorder_device_stories(
        &scanner(volume),
        &SystemDevicePackReorderer,
        &ReorderDeviceStoriesRequest {
            device_identifier: device_identifier.to_string(),
            ordered_pack_uuids: order.iter().map(|pack| pack.to_string()).collect(),
        },
        Duration::from_secs(30),
    )
}

#[test]
fn each_move_returns_the_identifier_the_next_move_presents() {
    let volume = scratch_v3_volume(&[FIRST, SECOND, THIRD]);
    // The moves start from ONE detection.
    let detected = detected_identifier(volume.path());

    // First move: the index is rewritten, so the device no longer answers to
    // the identifier it was detected under — the reorder hands back the new
    // one, the very one a fresh detection would give.
    let moved = reorder(volume.path(), &detected, &[SECOND, FIRST, THIRD]).expect("first move");
    assert!(moved.changed);
    let after_first = moved.device_identifier_after.expect("read back");
    assert_ne!(after_first, detected);
    assert_eq!(after_first, detected_identifier(volume.path()));
    assert_eq!(
        std::fs::read(volume.path().join(".pi")).expect(".pi"),
        index_of(&[SECOND, FIRST, THIRD])
    );

    // Second move, presenting what the first returned — no detection in
    // between.
    let moved = reorder(volume.path(), &after_first, &[SECOND, THIRD, FIRST]).expect("second move");
    let after_second = moved.device_identifier_after.expect("read back");
    assert_ne!(after_second, after_first);
    assert_eq!(
        std::fs::read(volume.path().join(".pi")).expect(".pi"),
        index_of(&[SECOND, THIRD, FIRST])
    );

    // The order the device already lists: nothing is written, and the
    // identifier presented still stands.
    let same = reorder(volume.path(), &after_second, &[SECOND, THIRD, FIRST]).expect("no move");
    assert!(!same.changed);
    assert_eq!(
        same.device_identifier_after.as_deref(),
        Some(after_second.as_str())
    );

    // A stale identifier — the one the device answered to BEFORE the moves —
    // is refused before any write.
    let err = reorder(volume.path(), &detected, &[FIRST, SECOND, THIRD])
        .expect_err("a stale identifier is refused");
    assert_eq!(
        err.details.as_ref().expect("details")["source"],
        "device_changed"
    );
    assert_eq!(
        std::fs::read(volume.path().join(".pi")).expect(".pi"),
        index_of(&[SECOND, THIRD, FIRST])
    );
}
