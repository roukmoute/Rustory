//! What the library remembers of the sends it made — per story AND device
//! (`story_device_sends`) — so a story is not sent twice to a device that
//! already holds it as it is. A send is remembered whenever it leaves the
//! device KNOWN to hold the story: it wrote the pack, or it found it there
//! file for file (see [`device_copy`](super::device_copy)).
//!
//! Best-effort by contract, in both directions:
//!
//! - READING: a record that cannot be read is a record that is not there.
//!   The send then simply goes ahead — it never fails, and never skips, on
//!   the strength of a broken local store.
//! - WRITING: a committed send is never reclassified by a failure to
//!   remember it; the caller ignores the result.
//!
//! The records live in the local library only: a device is named by its
//! stable key (a hash of its metadata marker), which never crosses the wire.

use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

use crate::application::story::now_iso_ms;
use crate::domain::shared::AppError;
use crate::infrastructure::db::DbHandle;
use crate::infrastructure::device::DeviceV3PackWriter;
use crate::infrastructure::filesystem::resolve_source_archive_path;

use super::send::{archive_send_fingerprint, story_pack_send_fingerprint, KnownSend, SendRecord};
use super::story_pack::plan_story_pack;

/// Every send remembered for `story_id`, one per device it went to.
pub fn known_sends(db: &DbHandle, story_id: &str) -> Vec<KnownSend> {
    let read = || -> rusqlite::Result<Vec<KnownSend>> {
        let mut stmt = db.conn().prepare(
            "SELECT device_key, pack_uuid, source_fingerprint, content_manifest \
             FROM story_device_sends WHERE story_id = ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![story_id], |row| {
            Ok(KnownSend {
                device_key: row.get(0)?,
                pack_uuid: row.get(1)?,
                source_fingerprint: row.get(2)?,
                content_manifest: row.get(3)?,
            })
        })?;
        rows.collect()
    };
    read().unwrap_or_default()
}

/// Every send remembered for the device `device_key`, with the story it was
/// a send of — what the device inventory needs to say which of its packs
/// are unchanged since they were sent.
pub fn sends_to_device(db: &DbHandle, device_key: &str) -> Vec<(String, KnownSend)> {
    let read = || -> rusqlite::Result<Vec<(String, KnownSend)>> {
        let mut stmt = db.conn().prepare(
            "SELECT story_id, device_key, pack_uuid, source_fingerprint, content_manifest \
             FROM story_device_sends WHERE device_key = ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![device_key], |row| {
            Ok((
                row.get::<_, String>(0)?,
                KnownSend {
                    device_key: row.get(1)?,
                    pack_uuid: row.get(2)?,
                    source_fingerprint: row.get(3)?,
                    content_manifest: row.get(4)?,
                },
            ))
        })?;
        rows.collect()
    };
    read().unwrap_or_default()
}

/// The sends from this library to the device `device_key` whose story would
/// be sent, now, exactly as it was then: the fingerprint remembered at the
/// send equals the one a send would be built from today. The SOURCE half of
/// "the device already holds this story" — it says nothing of what the
/// device holds (see [`packs_held_as_sent`]).
///
/// Best-effort and fail-closed: a story that cannot be fingerprinted (gone,
/// refused by the pack engine, unreadable archive) or a local store that
/// cannot be read leaves its send OUT — the story is then simply offered
/// for sending, never wrongly withheld.
///
/// Takes the library's mutex rather than a handle: the records and the
/// synthesized packs are read under it (a pure library read), the retained
/// archives AFTER it is released (a file read never runs under the lock).
pub fn unchanged_sends(
    db: &Mutex<DbHandle>,
    app_data_dir: &Path,
    device_key: &str,
) -> Vec<KnownSend> {
    let mut unchanged = Vec::new();
    let mut archived = Vec::new();
    {
        let db = db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for (story_id, known) in sends_to_device(&db, device_key) {
            // The same source the send itself would take: the retained
            // archive when there is one, the story's own pack otherwise.
            let archive_path = resolve_source_archive_path(app_data_dir, &story_id);
            if archive_path.is_file() {
                // The title the send rides onto the archive (the FLAM
                // `info` line) must ride the fingerprint here too, or
                // every archived story with a library title would read as
                // changed since its send.
                archived.push((archive_path, library_story_title(&db, &story_id), known));
                continue;
            }
            let current = plan_story_pack(&db, &story_id)
                .ok()
                .and_then(|pack| story_pack_send_fingerprint(&pack));
            if current.as_deref() == Some(known.source_fingerprint.as_str()) {
                unchanged.push(known);
            }
        }
    }
    for (archive_path, story_title, known) in archived {
        if archive_send_fingerprint(&archive_path, story_title.as_deref()).as_deref()
            == Some(known.source_fingerprint.as_str())
        {
            unchanged.push(known);
        }
    }
    unchanged
}

/// The title the library gives a story, read under the lock this runs in —
/// the line a send rides onto the archive (see
/// [`crate::application::device::send::SendArchiveRequest::story_title`]).
/// A story row that is gone is a title that is not there.
pub(crate) fn library_story_title(db: &DbHandle, story_id: &str) -> Option<String> {
    db.conn()
        .query_row(
            "SELECT title FROM stories WHERE id = ?1",
            rusqlite::params![story_id],
            |row| row.get(0),
        )
        .ok()
}

/// The packs the device mounted at `mount_path` holds EXACTLY as this
/// library sent them: unchanged at the source ([`unchanged_sends`]) and
/// still there file for file ([`DeviceV3PackWriter::holds_pack`]) — the very
/// proofs a send takes before it skips a write. What the device inventory
/// stamps `upToDate`.
///
/// The screen withholds the send of a stamped story, so the stamp must
/// never say more than the send would: a pack the device lost a file of,
/// or that another tool rewrote, is NOT up to date — it is offered for
/// sending, and the send puts it back.
///
/// Costs one directory walk per pack sent from this library and unchanged
/// since (names and sizes, no file content), after the library read.
pub fn packs_held_as_sent(
    db: &Mutex<DbHandle>,
    app_data_dir: &Path,
    device_key: &str,
    writer: &dyn DeviceV3PackWriter,
    mount_path: &Path,
) -> HashSet<String> {
    unchanged_sends(db, app_data_dir, device_key)
        .into_iter()
        .filter(|known| writer.holds_pack(mount_path, &known.pack_uuid, &known.content_manifest))
        .map(|known| known.pack_uuid)
        .collect()
}

/// Remember that a device was just left holding `story_id` as `pack_uuid` —
/// written, or found there as it would be written: the last send to THAT
/// device wins, the sends to other devices stay.
pub fn record_send(
    db: &DbHandle,
    story_id: &str,
    pack_uuid: &str,
    record: &SendRecord,
) -> Result<(), AppError> {
    let now = now_iso_ms()?;
    db.conn()
        .execute(
            "INSERT INTO story_device_sends \
               (story_id, device_key, pack_uuid, source_fingerprint, content_manifest, sent_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
             ON CONFLICT(story_id, device_key) DO UPDATE SET \
               pack_uuid = excluded.pack_uuid, \
               source_fingerprint = excluded.source_fingerprint, \
               content_manifest = excluded.content_manifest, \
               sent_at = excluded.sent_at",
            rusqlite::params![
                story_id,
                record.device_key,
                pack_uuid,
                record.source_fingerprint,
                record.content_manifest,
                now
            ],
        )
        .map_err(|_| {
            AppError::local_storage_unavailable(
                "Mémoire des envois indisponible: vérifie le disque local.",
                "L'histoire est bien sur l'appareil ; elle pourra simplement être renvoyée.",
            )
            .with_details(serde_json::json!({
                "source": "send_record_write",
            }))
        })?;
    Ok(())
}

/// Forget every send the library remembers of `pack_uuid` to the device
/// `device_key` — except the one of `keep_story`, when the write that calls
/// for it was a send of that story.
///
/// A record says "this device holds this pack as THAT story was sent". It
/// stops being true the moment the pack is WRITTEN there from anything
/// else: a pack archive file sent without a story, another story bearing
/// the same pack. The manifest a record keeps (names and sizes) would not
/// tell the rewritten pack from the one it replaced, so the record goes —
/// and the next send of that story looks at the device itself again.
pub fn forget_sends_of_pack(
    db: &DbHandle,
    device_key: &str,
    pack_uuid: &str,
    keep_story: Option<&str>,
) -> Result<(), AppError> {
    db.conn()
        .execute(
            "DELETE FROM story_device_sends              WHERE device_key = ?1 AND pack_uuid = ?2                AND (?3 IS NULL OR story_id <> ?3)",
            rusqlite::params![device_key, pack_uuid, keep_story],
        )
        .map_err(|_| {
            AppError::local_storage_unavailable(
                "Mémoire des envois indisponible: vérifie le disque local.",
                "L'histoire est bien sur l'appareil ; elle pourra simplement être renvoyée.",
            )
            .with_details(serde_json::json!({
                "source": "send_record_forget",
            }))
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::story::{create_story, CreateStoryInput};
    use crate::infrastructure::db;

    const KEY_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const KEY_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const PACK: &str = "abababab-abab-abab-abab-ababfac5562d";

    fn hex(byte: char) -> String {
        std::iter::repeat_n(byte, 64).collect()
    }

    fn record(device_key: &str, fingerprint: char) -> SendRecord {
        SendRecord {
            device_key: device_key.to_string(),
            source_fingerprint: hex(fingerprint),
            content_manifest: hex('c'),
        }
    }

    fn library_with_a_story() -> (tempfile::TempDir, db::DbHandle, String) {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut handle = db::open_at(&dir.path().join("rustory.sqlite")).expect("open");
        db::run_migrations(&mut handle).expect("migrate");
        let story = create_story(
            &mut handle,
            CreateStoryInput {
                title: "Le soleil".into(),
            },
        )
        .expect("create")
        .id;
        (dir, handle, story)
    }

    #[test]
    fn a_story_never_sent_has_no_known_send() {
        let (_dir, db, story) = library_with_a_story();
        assert!(known_sends(&db, &story).is_empty());
        assert!(sends_to_device(&db, KEY_A).is_empty());
    }

    #[test]
    fn remembers_one_send_per_device_and_the_last_one_to_each() {
        let (_dir, db, story) = library_with_a_story();
        record_send(&db, &story, PACK, &record(KEY_A, '1')).expect("first device");
        record_send(&db, &story, PACK, &record(KEY_B, '1')).expect("second device");
        // The story changed, and went to the first device only.
        record_send(&db, &story, PACK, &record(KEY_A, '2')).expect("first device again");

        let mut known = known_sends(&db, &story);
        known.sort_by(|a, b| a.device_key.cmp(&b.device_key));
        assert_eq!(known.len(), 2, "one record per device, never one per send");
        assert_eq!(known[0].device_key, KEY_A);
        assert_eq!(known[0].source_fingerprint, hex('2'));
        // The second device still holds the story as it was before.
        assert_eq!(known[1].device_key, KEY_B);
        assert_eq!(known[1].source_fingerprint, hex('1'));
        assert_eq!(known[1].pack_uuid, PACK);

        let to_first = sends_to_device(&db, KEY_A);
        assert_eq!(to_first.len(), 1);
        assert_eq!(to_first[0].0, story);
        assert_eq!(to_first[0].1.source_fingerprint, hex('2'));
    }

    #[test]
    fn the_records_go_with_the_story() {
        let (_dir, db, story) = library_with_a_story();
        record_send(&db, &story, PACK, &record(KEY_A, '1')).expect("record");
        db.conn()
            .execute(
                "DELETE FROM stories WHERE id = ?1",
                rusqlite::params![story],
            )
            .expect("delete the story");
        assert!(sends_to_device(&db, KEY_A).is_empty());
    }

    fn another_story(db: &mut db::DbHandle, title: &str) -> String {
        create_story(
            db,
            CreateStoryInput {
                title: title.into(),
            },
        )
        .expect("create")
        .id
    }

    #[test]
    fn a_pack_written_from_elsewhere_is_forgotten_for_every_story_on_that_device_only() {
        const OTHER_PACK: &str = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdfac5562d";
        let (_dir, mut db, first) = library_with_a_story();
        let second = another_story(&mut db, "La lune");
        let third = another_story(&mut db, "La mer");
        // Two stories bear the same pack and went to the first device; one
        // of them went to the second device too; a third story is another
        // pack on the first device.
        record_send(&db, &first, PACK, &record(KEY_A, '1')).expect("first");
        record_send(&db, &second, PACK, &record(KEY_A, '2')).expect("second");
        record_send(&db, &first, PACK, &record(KEY_B, '1')).expect("first, other device");
        record_send(&db, &third, OTHER_PACK, &record(KEY_A, '3')).expect("third");

        // The pack is written on the first device from a file: no story's
        // record describes that device's pack any more.
        forget_sends_of_pack(&db, KEY_A, PACK, None).expect("forget");
        let left: Vec<(String, String)> = sends_to_device(&db, KEY_A)
            .into_iter()
            .map(|(story, known)| (story, known.pack_uuid))
            .collect();
        assert_eq!(left, vec![(third.clone(), OTHER_PACK.to_string())]);
        // The other device still holds what it was sent.
        assert_eq!(sends_to_device(&db, KEY_B).len(), 1);
        assert_eq!(known_sends(&db, &first).len(), 1);
    }

    #[test]
    fn the_story_a_pack_was_written_from_keeps_its_own_record() {
        let (_dir, mut db, first) = library_with_a_story();
        let second = another_story(&mut db, "La lune");
        record_send(&db, &first, PACK, &record(KEY_A, '1')).expect("first");
        record_send(&db, &second, PACK, &record(KEY_A, '2')).expect("second");

        // The second story was just written on the device: the first one's
        // record goes, its own stays.
        forget_sends_of_pack(&db, KEY_A, PACK, Some(&second)).expect("forget");
        let left: Vec<String> = sends_to_device(&db, KEY_A)
            .into_iter()
            .map(|(story, _)| story)
            .collect();
        assert_eq!(left, vec![second]);
    }

    #[test]
    fn a_broken_store_reads_as_no_record_and_refuses_to_write_one() {
        let (_dir, db, story) = library_with_a_story();
        db.conn()
            .execute("DROP TABLE story_device_sends", [])
            .expect("drop");
        assert!(known_sends(&db, &story).is_empty());
        assert!(sends_to_device(&db, KEY_A).is_empty());
        let err =
            record_send(&db, &story, PACK, &record(KEY_A, '1')).expect_err("no table, no record");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["details"]["source"],
            "send_record_write"
        );
        let err = forget_sends_of_pack(&db, KEY_A, PACK, None).expect_err("no table");
        assert_eq!(
            serde_json::to_value(&err).unwrap()["details"]["source"],
            "send_record_forget"
        );
    }
}
