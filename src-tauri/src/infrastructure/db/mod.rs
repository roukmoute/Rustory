use std::path::Path;

use rusqlite::Connection;

use crate::domain::shared::AppError;
use crate::domain::story::{
    canonical_structure_json, content_checksum, validate_canonical, CanonicalStoryFacts,
    LegacyStructureV2, Severity,
};

/// The Rust step of a migration, executed inside the SAME `BEGIN IMMEDIATE`
/// transaction as the migration's SQL, before the ledger INSERT. Needed when
/// a data migration cannot be expressed in SQL — e.g. a per-row checksum
/// recompute over varied payloads.
pub type MigrationHook = fn(&rusqlite::Transaction<'_>) -> Result<(), MigrationHookError>;

/// Failure raised by a [`MigrationHook`]. Split so non-SQLite failures (a
/// canonical payload the hook cannot read or re-stamp) keep a dedicated,
/// PII-safe stage marker instead of being forced through the rusqlite-only
/// error mapper.
#[derive(Debug)]
pub enum MigrationHookError {
    /// A SQLite-level failure inside the hook (SELECT / UPDATE).
    Sqlite {
        stage: &'static str,
        err: rusqlite::Error,
    },
    /// A non-SQLite failure: a row whose canonical payload cannot be read or
    /// promoted (corrupt bytes, unmappable shape). Fail-closed — the whole
    /// transaction rolls back and the base stays intact.
    Payload { stage: &'static str },
}

/// Registry of canonical migrations, embedded at compile time so a binary
/// shipped without the repository can still bring up a fresh database.
///
/// The tuple layout is `(version, sql, hook)`. Versions must be strictly
/// ascending and unique — `run_migrations` asserts that invariant at runtime.
/// The optional hook runs AFTER the SQL, in the same transaction.
pub const MIGRATIONS: &[(u32, &str, Option<MigrationHook>)] = &[
    (1, include_str!("../../../migrations/0001_init.sql"), None),
    (
        2,
        include_str!("../../../migrations/0002_story_drafts.sql"),
        None,
    ),
    (
        3,
        include_str!("../../../migrations/0003_story_imports.sql"),
        None,
    ),
    (
        4,
        include_str!("../../../migrations/0004_pack_metadata.sql"),
        None,
    ),
    (
        5,
        include_str!("../../../migrations/0005_transfer_jobs.sql"),
        None,
    ),
    (
        6,
        include_str!("../../../migrations/0006_story_local_imports.sql"),
        None,
    ),
    (
        7,
        include_str!("../../../migrations/0007_node_content_and_media.sql"),
        None,
    ),
    (
        8,
        include_str!("../../../migrations/0008_assets_content_hash_index.sql"),
        None,
    ),
    (
        9,
        include_str!("../../../migrations/0009_multi_node_structure.sql"),
        Some(restamp_v2_to_v3),
    ),
    (
        10,
        include_str!("../../../migrations/0010_import_review_resolution.sql"),
        None,
    ),
    (
        11,
        include_str!("../../../migrations/0011_structured_folder_provenance.sql"),
        None,
    ),
    (
        12,
        include_str!("../../../migrations/0012_story_imports_source_family.sql"),
        None,
    ),
    (
        13,
        include_str!("../../../migrations/0013_rss_provenance.sql"),
        None,
    ),
    (
        14,
        include_str!("../../../migrations/0014_structured_archive_provenance.sql"),
        None,
    ),
    (
        15,
        include_str!("../../../migrations/0015_source_archive_retained.sql"),
        None,
    ),
    (
        16,
        include_str!("../../../migrations/0016_web_provenance.sql"),
        None,
    ),
    (
        17,
        include_str!("../../../migrations/0017_media_m4a.sql"),
        None,
    ),
    (
        18,
        include_str!("../../../migrations/0018_story_presentation_and_settings.sql"),
        None,
    ),
    (
        19,
        include_str!("../../../migrations/0019_story_layout_auto_continue.sql"),
        None,
    ),
    (
        20,
        include_str!("../../../migrations/0020_story_device_packs.sql"),
        None,
    ),
    (
        21,
        include_str!("../../../migrations/0021_story_device_sends.sql"),
        None,
    ),
];

/// Migration 0009 hook: re-stamp every v2 story to the v3 graph shape.
///
/// v2 rows carry VARIED content (text / label / media references set by the
/// node editor), so the `schemaVersion` bump changes each row's bytes
/// differently and the SHA-256 `content_checksum` must be recomputed PER ROW
/// — impossible in pure SQL (0007 could hardcode ONE checksum only because
/// every v1 row was byte-identical).
///
/// Promotion is LOSSLESS: the node content is carried as-is, the single
/// node's id becomes `startNodeId` (NOT necessarily "n1" — an imported
/// artifact may carry another id) and the node gains empty `options`.
/// Idempotent by construction (`WHERE schema_version = 2`; the ledger
/// prevents a re-run anyway), forward-only, fail-closed: a v2 row that does
/// not parse or cannot be promoted aborts the whole transaction and leaves
/// the base intact — never guessed, never repaired silently.
fn restamp_v2_to_v3(tx: &rusqlite::Transaction<'_>) -> Result<(), MigrationHookError> {
    let sqlite =
        |stage: &'static str| move |err: rusqlite::Error| MigrationHookError::Sqlite { stage, err };

    let mut stmt = tx
        .prepare(
            "SELECT id, title, structure_json, content_checksum FROM stories \
             WHERE schema_version = 2",
        )
        .map_err(sqlite("restamp_select"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(sqlite("restamp_select"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sqlite("restamp_select"))?;
    drop(stmt);

    for (story_id, title, structure_json, stored_checksum) in rows {
        // Integrity FIRST: a v2 row whose stored checksum already diverges
        // from its bytes is corrupt. Promoting it and recomputing a fresh
        // checksum would ERASE that integrity signal — fail closed instead.
        if content_checksum(&structure_json) != stored_checksum {
            return Err(MigrationHookError::Payload {
                stage: "restamp_checksum",
            });
        }
        let legacy: LegacyStructureV2 =
            serde_json::from_str(&structure_json).map_err(|_| MigrationHookError::Payload {
                stage: "restamp_parse",
            })?;
        let promoted = legacy.promote_to_v3().ok_or(MigrationHookError::Payload {
            stage: "restamp_promote",
        })?;
        let json = canonical_structure_json(&promoted);
        let checksum = content_checksum(&json);
        // Re-validate the PROMOTED graph with the canonical invariants before
        // committing it: a v2 payload that promotes mechanically but lands
        // blocked (e.g. a blank node id ⇒ StructureCorrupt + StartNodeInvalid)
        // must abort the migration rather than enter the ledger as "done"
        // with a row the app will refuse to project. Fixable-only outcomes
        // (an invalid TITLE is Fixable and none of the migration's business)
        // pass — the gate is Blocking, mirroring the write path.
        let promoted_facts = CanonicalStoryFacts {
            title,
            schema_version: 3,
            structure_json: json.clone(),
            content_checksum: checksum.clone(),
        };
        let has_blocking = validate_canonical(&promoted_facts)
            .iter()
            .any(|b| b.severity == Severity::Blocking);
        if has_blocking {
            return Err(MigrationHookError::Payload {
                stage: "restamp_invalid",
            });
        }
        tx.execute(
            "UPDATE stories SET structure_json = ?1, schema_version = 3, content_checksum = ?2 \
             WHERE id = ?3",
            rusqlite::params![json, checksum, story_id],
        )
        .map_err(sqlite("restamp_update"))?;
    }

    Ok(())
}

/// Thin wrapper over a [`rusqlite::Connection`]. Exposes only the operations
/// application services need, so the rest of the codebase never mixes raw
/// `rusqlite` calls with orchestration logic.
#[derive(Debug)]
pub struct DbHandle {
    conn: Connection,
}

impl DbHandle {
    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }
}

/// Open or create a SQLite database at `path`. Applies the PRAGMAs required
/// for Rustory's durability model (foreign keys on, WAL journal, normal
/// sync) before returning, and verifies the effective journal mode is
/// really `wal` so a silent fallback to e.g. `delete` on a read-only or
/// networked mount is caught at boot rather than at write time.
pub fn open_at(path: &Path) -> Result<DbHandle, AppError> {
    let conn = Connection::open(path).map_err(|err| map_open_error(&err, "sqlite_open"))?;
    apply_foreign_keys(&conn)?;
    apply_wal_enforced(&conn)?;
    apply_synchronous(&conn)?;
    Ok(DbHandle { conn })
}

/// Open a fresh in-memory database. Used exclusively by tests — two calls
/// return two disjoint databases. WAL is not applicable to `:memory:`
/// databases (they report journal mode `memory`), so it is deliberately
/// not enforced here.
pub fn open_in_memory() -> Result<DbHandle, AppError> {
    let conn = Connection::open_in_memory()
        .map_err(|err| map_open_error(&err, "sqlite_open_in_memory"))?;
    apply_foreign_keys(&conn)?;
    apply_synchronous(&conn)?;
    Ok(DbHandle { conn })
}

fn apply_foreign_keys(conn: &Connection) -> Result<(), AppError> {
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|err| map_pragma_error(&err, "foreign_keys"))
}

fn apply_synchronous(conn: &Connection) -> Result<(), AppError> {
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|err| map_pragma_error(&err, "synchronous"))
}

/// Ask SQLite for WAL and verify the engine actually honored the request.
///
/// `PRAGMA journal_mode=WAL` can silently fall back to another mode on
/// read-only filesystems, some networked mounts, or cloud-sync folders.
/// Verify the effective mode so the runbook's WAL durability guarantee is
/// not merely aspirational — boot fails closed if WAL is unavailable.
fn apply_wal_enforced(conn: &Connection) -> Result<(), AppError> {
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|err| map_pragma_error(&err, "journal_mode"))?;
    let effective_mode: String = conn
        .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
        .map_err(|err| map_pragma_error(&err, "journal_mode_verify"))?;
    if !effective_mode.eq_ignore_ascii_case("wal") {
        return Err(AppError::local_storage_unavailable(
            "Rustory ne peut pas activer le journal WAL sur cet emplacement.",
            "Déplace le dossier de données sur un disque local en écriture puis relance.",
        )
        .with_details(serde_json::json!({
            "source": "sqlite_pragma",
            "pragma": "journal_mode",
            "effective": effective_mode,
        })));
    }
    Ok(())
}

fn map_open_error(_err: &rusqlite::Error, source: &'static str) -> AppError {
    // Intentionally drop the raw rusqlite message from the wire payload: it
    // may embed the absolute path or a locale-specific string. The stable
    // `source` marker is enough for support while staying PII-free, per the
    // diagnostics rules inherited from `ensure_dir_writable`.
    AppError::local_storage_unavailable(
        "Rustory n'a pas pu ouvrir sa base locale.",
        "Vérifie les permissions d'écriture puis relance l'application.",
    )
    .with_details(serde_json::json!({ "source": source }))
}

fn map_pragma_error(_err: &rusqlite::Error, pragma: &'static str) -> AppError {
    AppError::local_storage_unavailable(
        "Rustory n'a pas pu initialiser sa base locale.",
        "Supprime manuellement le fichier de base local puis relance l'application.",
    )
    .with_details(serde_json::json!({ "source": "sqlite_pragma", "pragma": pragma }))
}

fn map_migration_error(_err: &rusqlite::Error, stage: &'static str, version: u32) -> AppError {
    map_migration_stage_error(stage, version)
}

/// Shared PII-safe mapper for migration failures. Non-SQLite hook failures
/// (a serde parse of a corrupt canonical payload, an unpromotable shape) go
/// through this directly — same `sqlite_migration` family, with the failing
/// hook step as `stage`.
fn map_migration_stage_error(stage: &'static str, version: u32) -> AppError {
    AppError::local_storage_unavailable(
        "Rustory n'a pas pu préparer sa base locale.",
        "Relance Rustory ; si le problème persiste, réinstalle l'application.",
    )
    .with_details(serde_json::json!({
        "source": "sqlite_migration",
        "stage": stage,
        "version": version,
    }))
}

/// Apply every migration in [`MIGRATIONS`] whose version has not yet been
/// recorded in `schema_migrations`. Idempotent: calling twice is a no-op
/// after the first successful run.
///
/// Each migration is wrapped in a single `BEGIN IMMEDIATE` transaction that
/// covers both the "already applied?" check and the DDL + ledger INSERT, so
/// two processes racing to initialize the database can never both decide a
/// version is pending and apply it twice.
pub fn run_migrations(db: &mut DbHandle) -> Result<(), AppError> {
    // `schema_migrations` is created outside of any user migration so that
    // the ledger itself survives a partially-rolled-back attempt.
    db.conn()
        .execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations ( \
               version INTEGER PRIMARY KEY, \
               applied_at TEXT NOT NULL \
             )",
            [],
        )
        .map_err(|err| map_migration_error(&err, "ensure_ledger", 0))?;

    let mut prev: Option<u32> = None;
    for (version, sql, hook) in MIGRATIONS {
        if let Some(previous) = prev {
            assert!(
                *version > previous,
                "migration versions must be strictly ascending"
            );
        }
        prev = Some(*version);

        // `BEGIN IMMEDIATE` acquires the write lock up-front: a second
        // process running the same routine will either block here until the
        // first commits or fail fast with SQLITE_BUSY, which keeps the
        // "already applied?" check consistent with the INSERT in the same
        // transaction. A plain `DEFERRED` transaction would allow two
        // readers to concurrently miss the row and both try to apply.
        let tx = db
            .conn_mut()
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|err| map_migration_error(&err, "begin_transaction", *version))?;

        let already_applied: bool = tx
            .query_row(
                "SELECT 1 FROM schema_migrations WHERE version = ?1",
                [version],
                |_| Ok(true),
            )
            .unwrap_or(false);

        if already_applied {
            // Release the write lock without side effects; nothing to do.
            tx.rollback()
                .map_err(|err| map_migration_error(&err, "rollback_noop", *version))?;
            continue;
        }

        tx.execute_batch(sql)
            .map_err(|err| map_migration_error(&err, "apply_sql", *version))?;
        if let Some(hook) = hook {
            hook(&tx).map_err(|err| match err {
                MigrationHookError::Sqlite { stage, err } => {
                    map_migration_error(&err, stage, *version)
                }
                MigrationHookError::Payload { stage } => map_migration_stage_error(stage, *version),
            })?;
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            rusqlite::params![version, now_iso()],
        )
        .map_err(|err| map_migration_error(&err, "record_ledger", *version))?;
        tx.commit()
            .map_err(|err| map_migration_error(&err, "commit", *version))?;
    }

    Ok(())
}

fn now_iso() -> String {
    use time::format_description::well_known::Iso8601;
    use time::OffsetDateTime;
    // The ledger does not need millisecond precision — any ISO-8601 UTC
    // representation is enough to tell apart two runs on the same day.
    OffsetDateTime::now_utc()
        .format(&Iso8601::DEFAULT)
        .unwrap_or_else(|_| String::from("unknown"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::shared::AppErrorCode;
    use tempfile::TempDir;

    #[test]
    fn open_at_creates_schema_migrations_table() {
        let tmp = TempDir::new().expect("tempdir");
        let path = tmp.path().join("db.sqlite");
        let mut db = open_at(&path).expect("open");

        run_migrations(&mut db).expect("migrate");

        let count: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = 1",
                [],
                |row| row.get(0),
            )
            .expect("query ledger");
        assert_eq!(count, 1);
    }

    #[test]
    fn run_migrations_is_idempotent() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("first apply");
        run_migrations(&mut db).expect("second apply");

        // Each migration version must be recorded exactly once, regardless
        // of how many times `run_migrations` is invoked. A second pass over
        // the same `MIGRATIONS` slice must skip every already-applied row.
        let total: u32 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("count ledger");
        let distinct: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(DISTINCT version) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .expect("count distinct");
        assert_eq!(
            total, distinct,
            "ledger must not double-record any migration version"
        );
        assert_eq!(
            total as usize,
            MIGRATIONS.len(),
            "ledger must contain exactly one row per declared migration"
        );
    }

    #[test]
    fn open_in_memory_returns_isolated_handles() {
        let mut a = open_in_memory().expect("a");
        let mut b = open_in_memory().expect("b");
        run_migrations(&mut a).expect("migrate a");
        run_migrations(&mut b).expect("migrate b");

        a.conn()
            .execute(
                "INSERT INTO stories (id, title, schema_version, structure_json, content_checksum, created_at, updated_at) \
                 VALUES ('id-a', 'A', 1, '{}', '0000000000000000000000000000000000000000000000000000000000000000', '2026-04-22T00:00:00.000Z', '2026-04-22T00:00:00.000Z')",
                [],
            )
            .expect("insert into a");

        let count_in_b: u32 = b
            .conn()
            .query_row("SELECT COUNT(*) FROM stories", [], |row| row.get(0))
            .expect("count stories in b");
        assert_eq!(count_in_b, 0, "in-memory dbs must be disjoint");
    }

    #[test]
    fn open_at_fails_with_localstorage_unavailable_on_invalid_path() {
        let tmp = TempDir::new().expect("tempdir");
        let blocker = tmp.path().join("blocker");
        std::fs::write(&blocker, b"not-a-dir").expect("seed blocker file");
        // Target a SQLite path beneath a regular file — impossible to open.
        let target = blocker.join("db.sqlite");

        let err = open_at(&target).expect_err("must fail");
        assert_eq!(err.code, AppErrorCode::LocalStorageUnavailable);
        let details = err.details.as_ref().expect("details populated");
        assert_eq!(details["source"], "sqlite_open");
        // PII guardrail: neither the raw path nor the OS error message
        // must leak across the boundary.
        assert!(details.get("path").is_none());
        assert!(details.get("cause").is_none());
    }

    #[test]
    fn stories_table_enforces_check_constraints() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let err = db
            .conn()
            .execute(
                "INSERT INTO stories (id, title, schema_version, structure_json, content_checksum, created_at, updated_at) \
                 VALUES ('id-empty', '   ', 1, '{}', '0000000000000000000000000000000000000000000000000000000000000000', '2026-04-22T00:00:00.000Z', '2026-04-22T00:00:00.000Z')",
                [],
            )
            .expect_err("blank title must trip CHECK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("check"),
            "expected CHECK constraint failure, got: {message}"
        );
    }

    /// Helper for the v2-migration tests: insert a minimal valid `stories`
    /// row so `story_drafts` foreign-key checks have a valid parent.
    fn insert_dummy_story(db: &DbHandle, id: &str) {
        db.conn()
            .execute(
                "INSERT INTO stories (id, title, schema_version, structure_json, content_checksum, created_at, updated_at) \
                 VALUES (?1, 'Dummy', 1, '{\"schemaVersion\":1,\"nodes\":[]}', \
                 '0000000000000000000000000000000000000000000000000000000000000000', \
                 '2026-04-22T00:00:00.000Z', '2026-04-22T00:00:00.000Z')",
                rusqlite::params![id],
            )
            .expect("insert parent story");
    }

    #[test]
    fn migration_v2_creates_story_drafts_table() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        // PRAGMA table_info returns one row per column. Capture them so the
        // assertion proves the schema, not just "table exists".
        let mut stmt = db
            .conn()
            .prepare("PRAGMA table_info(story_drafts)")
            .expect("prepare");
        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect");
        assert_eq!(
            columns,
            vec!["story_id", "draft_title", "draft_at"],
            "schema must match the canonical column set"
        );
    }

    #[test]
    fn story_drafts_primary_key_is_story_id() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        insert_dummy_story(&db, "story-1");

        db.conn()
            .execute(
                "INSERT INTO story_drafts (story_id, draft_title, draft_at) VALUES ('story-1', 'A', '2026-04-25T00:00:00.000Z')",
                [],
            )
            .expect("first insert");
        let err = db
            .conn()
            .execute(
                "INSERT INTO story_drafts (story_id, draft_title, draft_at) VALUES ('story-1', 'B', '2026-04-25T00:00:01.000Z')",
                [],
            )
            .expect_err("second insert with same PK must fail");
        // SQLite reports primary-key collisions as constraint violations.
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("unique") || message.contains("primary"),
            "expected primary-key conflict, got: {message}"
        );
    }

    #[test]
    fn story_drafts_check_max_length_4096() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        insert_dummy_story(&db, "story-too-long");

        let too_long = "a".repeat(4097);
        let err = db
            .conn()
            .execute(
                "INSERT INTO story_drafts (story_id, draft_title, draft_at) VALUES (?1, ?2, '2026-04-25T00:00:00.000Z')",
                rusqlite::params!["story-too-long", &too_long],
            )
            .expect_err("draft_title > 4096 must trip CHECK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("check"),
            "expected CHECK constraint failure, got: {message}"
        );
    }

    #[test]
    fn story_drafts_cascade_delete_on_story_removal() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        insert_dummy_story(&db, "story-cascade");
        db.conn()
            .execute(
                "INSERT INTO story_drafts (story_id, draft_title, draft_at) VALUES ('story-cascade', 'D', '2026-04-25T00:00:00.000Z')",
                [],
            )
            .expect("insert draft");

        db.conn()
            .execute("DELETE FROM stories WHERE id = 'story-cascade'", [])
            .expect("delete parent");

        let count: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM story_drafts WHERE story_id = 'story-cascade'",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(
            count, 0,
            "FK ON DELETE CASCADE must remove the draft when the story is deleted"
        );
    }

    #[test]
    fn story_drafts_idx_draft_at_exists() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let count: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_story_drafts__draft_at'",
                [],
                |row| row.get(0),
            )
            .expect("query sqlite_master");
        assert_eq!(count, 1, "draft_at index must exist after v2 migration");
    }

    #[test]
    fn migration_v4_creates_pack_metadata_table() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let mut stmt = db
            .conn()
            .prepare("PRAGMA table_info(pack_metadata)")
            .expect("prepare");
        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect");
        assert_eq!(
            columns,
            vec!["pack_uuid", "source", "title", "thumbnail", "updated_at"],
            "schema must match the canonical column set"
        );
    }

    #[test]
    fn pack_metadata_allows_user_and_official_rows_for_the_same_uuid() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        let uuid = "abababab-abab-abab-abab-ababfac5562d";

        for source in ["user", "official"] {
            db.conn()
                .execute(
                    "INSERT INTO pack_metadata (pack_uuid, source, title, thumbnail, updated_at) \
                     VALUES (?1, ?2, 'Titre', NULL, '2026-06-16T00:00:00.000Z')",
                    rusqlite::params![uuid, source],
                )
                .unwrap_or_else(|err| panic!("insert {source} must succeed: {err}"));
        }

        // The SAME (pack_uuid, source) pair must collide on the PK.
        let err = db
            .conn()
            .execute(
                "INSERT INTO pack_metadata (pack_uuid, source, title, thumbnail, updated_at) \
                 VALUES (?1, 'user', 'Autre', NULL, '2026-06-16T00:00:01.000Z')",
                rusqlite::params![uuid],
            )
            .expect_err("duplicate (uuid, source) must trip the PK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("unique") || message.contains("primary"),
            "expected primary-key conflict, got: {message}"
        );
    }

    #[test]
    fn pack_metadata_rejects_unknown_source_and_blank_title() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        let uuid = "abababab-abab-abab-abab-ababfac5562d";

        let bad_source = db.conn().execute(
            "INSERT INTO pack_metadata (pack_uuid, source, title, thumbnail, updated_at) \
             VALUES (?1, 'community', 'Titre', NULL, '2026-06-16T00:00:00.000Z')",
            rusqlite::params![uuid],
        );
        assert!(bad_source.is_err(), "unknown source must trip the CHECK");

        let blank_title = db.conn().execute(
            "INSERT INTO pack_metadata (pack_uuid, source, title, thumbnail, updated_at) \
             VALUES (?1, 'user', '   ', NULL, '2026-06-16T00:00:00.000Z')",
            rusqlite::params![uuid],
        );
        assert!(blank_title.is_err(), "blank title must trip the CHECK");
    }

    #[test]
    fn pack_metadata_source_index_exists() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        let count: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_pack_metadata__source'",
                [],
                |row| row.get(0),
            )
            .expect("query sqlite_master");
        assert_eq!(count, 1, "source index must exist after v4 migration");
    }

    #[test]
    fn story_drafts_rejects_orphan_story_id_via_fk() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        // Do NOT insert a parent story — this row should be rejected.
        let err = db
            .conn()
            .execute(
                "INSERT INTO story_drafts (story_id, draft_title, draft_at) VALUES ('orphan', 'D', '2026-04-25T00:00:00.000Z')",
                [],
            )
            .expect_err("orphan story_id must be rejected by FK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("foreign key") || message.contains("foreignkey"),
            "expected FK constraint failure, got: {message}"
        );
    }

    #[test]
    fn migration_v5_creates_transfer_jobs_table() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let mut stmt = db
            .conn()
            .prepare("PRAGMA table_info(transfer_jobs)")
            .expect("prepare");
        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect");
        assert_eq!(
            columns,
            vec![
                "story_id",
                "job_id",
                "device_identifier",
                "terminal_kind",
                "cause",
                "completeness",
                "verify_verdict",
                "message",
                "user_action",
                "summary_changed",
                "summary_unchanged",
                "recorded_at",
            ],
            "schema must match the canonical column set"
        );
    }

    #[test]
    fn transfer_jobs_primary_key_is_story_id() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        insert_dummy_story(&db, "story-1");

        db.conn()
            .execute(
                "INSERT INTO transfer_jobs (story_id, job_id, terminal_kind, message, user_action, recorded_at) \
                 VALUES ('story-1', 'job-a', 'verified', 'm', 'a', '2026-06-23T00:00:00.000Z')",
                [],
            )
            .expect("first insert");
        let err = db
            .conn()
            .execute(
                "INSERT INTO transfer_jobs (story_id, job_id, terminal_kind, message, user_action, recorded_at) \
                 VALUES ('story-1', 'job-b', 'retryable', 'm', 'a', '2026-06-23T00:00:01.000Z')",
                [],
            )
            .expect_err("second insert with same PK must fail");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("unique") || message.contains("primary"),
            "expected primary-key conflict, got: {message}"
        );
    }

    #[test]
    fn transfer_jobs_check_rejects_unknown_terminal_kind() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        insert_dummy_story(&db, "story-kind");

        let err = db
            .conn()
            .execute(
                "INSERT INTO transfer_jobs (story_id, job_id, terminal_kind, message, user_action, recorded_at) \
                 VALUES ('story-kind', 'job-a', 'transferring', 'm', 'a', '2026-06-23T00:00:00.000Z')",
                [],
            )
            .expect_err("an in-flight terminal_kind must trip the CHECK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("check"),
            "expected CHECK constraint failure, got: {message}"
        );
    }

    #[test]
    fn transfer_jobs_cascade_delete_on_story_removal() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        insert_dummy_story(&db, "story-cascade");
        db.conn()
            .execute(
                "INSERT INTO transfer_jobs (story_id, job_id, terminal_kind, message, user_action, recorded_at) \
                 VALUES ('story-cascade', 'job-a', 'verified', 'm', 'a', '2026-06-23T00:00:00.000Z')",
                [],
            )
            .expect("insert outcome");

        db.conn()
            .execute("DELETE FROM stories WHERE id = 'story-cascade'", [])
            .expect("delete parent");

        let count: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM transfer_jobs WHERE story_id = 'story-cascade'",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(
            count, 0,
            "FK ON DELETE CASCADE must remove the outcome when the story is deleted"
        );
    }

    #[test]
    fn transfer_jobs_idx_recorded_at_exists() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let count: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_transfer_jobs__recorded_at'",
                [],
                |row| row.get(0),
            )
            .expect("query sqlite_master");
        assert_eq!(count, 1, "recorded_at index must exist after v5 migration");
    }

    #[test]
    fn transfer_jobs_rejects_orphan_story_id_via_fk() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");
        // Do NOT insert a parent story — this row should be rejected.
        let err = db
            .conn()
            .execute(
                "INSERT INTO transfer_jobs (story_id, job_id, terminal_kind, message, user_action, recorded_at) \
                 VALUES ('orphan', 'job-a', 'verified', 'm', 'a', '2026-06-23T00:00:00.000Z')",
                [],
            )
            .expect_err("orphan story_id must be rejected by FK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("foreign key") || message.contains("foreignkey"),
            "expected FK constraint failure, got: {message}"
        );
    }

    #[test]
    fn migration_0016_allows_web_provenance_and_refuses_unknown_formats() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let conn = db.conn();
        conn.execute(
            "INSERT INTO stories (id, title, schema_version, structure_json, content_checksum, created_at, updated_at) \
             VALUES ('story-web-prov', 'Web prov', 3, '{\"schemaVersion\":3,\"nodes\":[]}', \
             '0000000000000000000000000000000000000000000000000000000000000000', \
             '2026-04-22T00:00:00.000Z', '2026-04-22T00:00:00.000Z')",
            [],
        )
        .expect("insert parent story");

        // 'web' with a `needs_review` import must carry a findings summary
        // (marker invariant: recognized <=> findings_summary IS NULL).
        conn.execute(
            "INSERT INTO story_local_imports \
             (story_id, source_format, source_format_version, source_name, artifact_checksum, import_state, findings_summary, imported_at) \
             VALUES ('story-web-prov', 'web', 1, '127.0.0.1', \
             '0000000000000000000000000000000000000000000000000000000000000000', \
             'needs_review', '[\"Structure:recognized\"]', '2026-04-22T00:00:00.000Z')",
            [],
        )
        .expect("'web' provenance must be accepted");

        conn.execute(
            "INSERT INTO stories (id, title, schema_version, structure_json, content_checksum, created_at, updated_at) \
             VALUES ('story-web-unknown', 'Web unknown', 3, '{\"schemaVersion\":3,\"nodes\":[]}', \
             '0000000000000000000000000000000000000000000000000000000000000000', \
             '2026-04-22T00:00:00.000Z', '2026-04-22T00:00:00.000Z')",
            [],
        )
        .expect("insert second parent story");

        let err = conn
            .execute(
                "INSERT INTO story_local_imports \
                 (story_id, source_format, source_format_version, source_name, artifact_checksum, import_state, imported_at) \
                 VALUES ('story-web-unknown', 'web-unknown', 1, '127.0.0.1', \
                 '0000000000000000000000000000000000000000000000000000000000000000', \
                 'recognized', '2026-04-22T00:00:00.000Z')",
                [],
            )
            .expect_err("unknown source_format must trip CHECK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("check"),
            "expected CHECK constraint failure, got: {message}"
        );
    }

    #[test]
    fn migration_0017_allows_m4a_assets_and_refuses_unknown_formats() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let conn = db.conn();
        conn.execute(
            "INSERT INTO stories (id, title, schema_version, structure_json, content_checksum, created_at, updated_at) \
             VALUES ('story-m4a', 'M4A', 3, '{\"schemaVersion\":3,\"nodes\":[]}', \
             '0000000000000000000000000000000000000000000000000000000000000000', \
             '2026-04-22T00:00:00.000Z', '2026-04-22T00:00:00.000Z')",
            [],
        )
        .expect("insert parent story");

        conn.execute(
            "INSERT INTO assets (id, story_id, content_hash, media_type, media_format, byte_size, file_name, created_at) \
             VALUES ('asset-m4a-1', 'story-m4a', \
             'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', \
             'audio', 'm4a', 12, \
             'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.m4a', \
             '2026-04-22T00:00:00.000Z')",
            [],
        )
        .expect("'m4a' asset must be accepted");

        let err = conn
            .execute(
                "INSERT INTO assets (id, story_id, content_hash, media_type, media_format, byte_size, file_name, created_at) \
                 VALUES ('asset-m4a-2', 'story-m4a', \
                 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', \
                 'audio', 'm4a2', 12, \
                 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.m4a2', \
                 '2026-04-22T00:00:00.000Z')",
                [],
            )
            .expect_err("unknown media_format must trip CHECK");
        let message = err.to_string().to_lowercase();
        assert!(
            message.contains("check"),
            "expected CHECK constraint failure, got: {message}"
        );
    }

    #[test]
    fn migration_0017_keeps_asset_indexes() {
        let mut db = open_in_memory().expect("open");
        run_migrations(&mut db).expect("migrate");

        let mut names: Vec<String> = db
            .conn()
            .prepare(
                "SELECT name FROM sqlite_master \
                 WHERE type = 'index' AND name IN ('idx_assets__story_id', 'idx_assets__content_hash') \
                 ORDER BY name",
            )
            .expect("prepare")
            .query_map([], |row| row.get::<_, String>(0))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect");
        names.sort();
        assert_eq!(
            names,
            vec!["idx_assets__content_hash", "idx_assets__story_id"],
            "both pre-existing asset indexes must survive the 0017 rebuild"
        );
    }
}
