//! SQLite storage. Migrations are append-only: never edit one that has shipped.
use crate::error::{AppError, Result};
use rusqlite::Connection;
use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

pub(crate) const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_core.sql"),
    include_str!("../../migrations/0002_recovery.sql"),
    include_str!("../../migrations/0003_agent_runs.sql"),
    include_str!("../../migrations/0004_preview_tabs.sql"),
    include_str!("../../migrations/0005_threads.sql"),
    include_str!("../../migrations/0006_notebooks.sql"),
    include_str!("../../migrations/0007_thread_states.sql"),
    include_str!("../../migrations/0008_research.sql"),
    include_str!("../../migrations/0009_browsing.sql"),
    include_str!("../../migrations/0010_page_tools.sql"),
    include_str!("../../migrations/0011_origins.sql"),
    include_str!("../../migrations/0012_research_home.sql"),
    include_str!("../../migrations/0013_shield.sql"),
    include_str!("../../migrations/0014_bookmark_folders.sql"),
    include_str!("../../migrations/0015_brought_over.sql"),
    include_str!("../../migrations/0016_handoffs.sql"),
    include_str!("../../migrations/0017_more_helpers.sql"),
    include_str!("../../migrations/0018_linked_pages.sql"),
    include_str!("../../migrations/0019_tab_groups.sql"),
    include_str!("../../migrations/0020_permissions.sql"),
    include_str!("../../migrations/0021_mist.sql"),
    include_str!("../../migrations/0022_sticky_notes.sql"),
    include_str!("../../migrations/0023_thread_rail.sql"),
    include_str!("../../migrations/0024_work.sql"),
    include_str!("../../migrations/0025_sessions.sql"),
    include_str!("../../migrations/0026_scripts.sql"),
    include_str!("../../migrations/0027_tasks_and_tools.sql"),
    include_str!("../../migrations/0029_build_small.sql"),
    include_str!("../../migrations/0030_spaces.sql"),
    include_str!("../../migrations/0031_modes.sql"),
    include_str!("../../migrations/0032_bag.sql"),
    include_str!("../../migrations/0036_handoffs_elsewhere.sql"),
    include_str!("../../migrations/0037_hide_from_ai.sql"),
    include_str!("../../migrations/0038_brought_from.sql"),
];

pub struct Store(
    Mutex<Connection>,
    pub std::path::PathBuf,
    pub Option<&'static str>,
);

fn healthy(path: &Path) -> Result<bool> {
    let check = Connection::open(path)
        .and_then(|c| c.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)));
    match check {
        Ok(result) => Ok(result == "ok"),
        Err(e)
            if matches!(
                e.sqlite_error_code(),
                Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
            ) =>
        {
            Ok(false)
        }
        Err(e) => Err(e.into()),
    }
}

fn user_version(conn: &Connection) -> Result<usize> {
    let raw: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    usize::try_from(raw)
        .map_err(|_| AppError::Unavailable("This database has an invalid version.".into()))
}

fn backup_database(conn: &Connection, path: &Path, backup: &Path) -> Result<()> {
    let temp = path.with_added_extension(new_id());
    let saved = conn
        .backup("main", &temp, None::<fn(rusqlite::backup::Progress)>)
        .map_err(AppError::from)
        .and_then(|()| std::fs::rename(&temp, backup).map_err(AppError::from));
    if let Err(e) = saved {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
    }
    Ok(())
}

#[tauri::command]
pub fn storage_recovery(store: tauri::State<'_, Store>) -> Option<&'static str> {
    store.2
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let backup = path.with_added_extension("backup");
        let mut notice = None;
        let mut existing = path.try_exists()? && path.metadata()?.len() > 0;
        if existing && !healthy(path)? {
            let damaged = path.with_added_extension(format!("damaged-{}", new_id()));
            for suffix in ["-wal", "-shm", "-journal", ""] {
                let side = |p: &Path| {
                    let mut name = p.as_os_str().to_owned();
                    name.push(suffix);
                    std::path::PathBuf::from(name)
                };
                if side(path).try_exists()? {
                    std::fs::rename(side(path), side(&damaged))?;
                }
            }
            existing = backup.try_exists()? && backup.metadata()?.len() > 0 && healthy(&backup)?;
            notice = Some(if existing {
                std::fs::copy(&backup, path)?;
                "Nagi saved the damaged database separately and restored a backup."
            } else {
                "Nagi saved the damaged database separately and started with empty storage."
            });
        }
        let conn = Connection::open(path)?;
        let version = user_version(&conn)?;
        if existing && version < MIGRATIONS.len() && notice.is_none() {
            backup_database(&conn, path, &backup)?;
        }
        let mut store = Self::prepare(conn)?;
        store.1 = path.parent().unwrap_or(Path::new(".")).to_owned();
        store.2 = notice;
        Ok(store)
    }

    pub fn in_memory() -> Result<Self> {
        Self::prepare(Connection::open_in_memory()?)
    }

    fn prepare(mut conn: Connection) -> Result<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 3000;",
        )?;
        let version = user_version(&conn)?;
        // A retry must back up the original database, never a half-finished upgrade.
        if version != MIGRATIONS.len() {
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let start = user_version(&tx)?;
            if start > MIGRATIONS.len() {
                return Err(AppError::Unavailable(
                    "This data was saved by a newer version of Nagi.".into(),
                ));
            }
            for sql in &MIGRATIONS[start..] {
                tx.execute_batch(sql)?;
            }
            tx.pragma_update(None, "user_version", MIGRATIONS.len() as i64)?;
            tx.commit()?;
        }
        Ok(Self(Mutex::new(conn), Default::default(), None))
    }

    /// A panic elsewhere must not lock people out of their data, so a poisoned
    /// lock is recovered. SQLite transactions roll back on drop.
    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// How long something may take in a test. The promise is for the finished program; a debug
/// build on a busy computer gets ten times as long, which still catches a missing index.
#[cfg(test)]
pub(crate) const fn within_ms(ms: u128) -> u128 {
    if cfg!(debug_assertions) {
        ms * 10
    } else {
        ms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_once_and_reopens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nagi.db");
        drop(Store::open(&path).unwrap());
        let store = Store::open(&path).unwrap();
        let v: i64 = store
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v as usize, MIGRATIONS.len());
    }

    #[test]
    fn a_failed_upgrade_keeps_the_original_version_and_backup_on_retry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let old = Connection::open(&path).unwrap();
        let start = MIGRATIONS
            .iter()
            .position(|sql| *sql == include_str!("../../migrations/0031_modes.sql"))
            .unwrap();
        for sql in &MIGRATIONS[..start] {
            old.execute_batch(sql).unwrap();
        }
        old.pragma_update(None, "user_version", start as i64)
            .unwrap();
        // Fail late, after the mode and notebook changes have run.
        old.execute_batch("CREATE TABLE handoffs_new (id TEXT)")
            .unwrap();
        drop(old);
        assert!(Store::open(&path).is_err());
        let old = Connection::open(&path).unwrap();
        assert_eq!(user_version(&old).unwrap(), start);
        old.execute_batch("DROP TABLE handoffs_new").unwrap();
        drop(old);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(user_version(&upgraded.conn()).unwrap(), MIGRATIONS.len());
        let backup = Connection::open(path.with_added_extension("backup")).unwrap();
        assert_eq!(user_version(&backup).unwrap(), start);
    }

    #[test]
    fn refuses_data_from_a_newer_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nagi.db");
        let raw = Connection::open(&path).unwrap();
        raw.pragma_update(None, "user_version", 999).unwrap();
        drop(raw);
        assert!(matches!(Store::open(&path), Err(AppError::Unavailable(_))));
    }

    #[test]
    fn refuses_negative_user_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nagi.db");
        let raw = Connection::open(&path).unwrap();
        raw.pragma_update(None, "user_version", -1).unwrap();
        drop(raw);
        assert!(matches!(Store::open(&path), Err(AppError::Unavailable(_))));
    }

    #[test]
    fn restores_pre_migration_backup_and_preserves_damage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let raw = Connection::open(&path).unwrap();
        raw.execute_batch(MIGRATIONS[0]).unwrap();
        raw.execute_batch("PRAGMA user_version=1; INSERT INTO settings VALUES('test','saved')")
            .unwrap();
        drop(raw);
        drop(Store::open(&path).unwrap());
        std::fs::write(&path, b"damaged").unwrap();
        let store = Store::open(&path).unwrap();
        assert!(store.2.unwrap().contains("restored"));
        assert_eq!(
            store
                .conn()
                .query_row("select value from settings", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "saved"
        );
        assert!(std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains("damaged")));
    }

    #[test]
    fn removes_backup_temp_file_when_backup_fails() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let raw = Connection::open(&path).unwrap();
        raw.execute_batch(MIGRATIONS[0]).unwrap();
        raw.pragma_update(None, "user_version", 1).unwrap();
        drop(raw);
        // A directory at the backup path makes the rename fail after backup writes the temp file.
        std::fs::create_dir(path.with_added_extension("backup")).unwrap();
        assert!(Store::open(&path).is_err());
        let mut names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["test.db", "test.db.backup"]);
    }

    #[test]
    fn a_saved_limit_that_was_only_the_usual_gives_way_and_any_other_stays() {
        let ask = "SELECT json_extract(value, '$.ai.helpersAtOnce') FROM settings";
        for (saved, kept) in [(2, None), (3, Some(3)), (5, None)] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("nagi.db");
            let old = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..16] {
                old.execute_batch(sql).unwrap();
            }
            old.pragma_update(None, "user_version", 16).unwrap();
            let value = format!(r#"{{"theme":"dark","ai":{{"helpersAtOnce":{saved}}}}}"#);
            old.execute("INSERT INTO settings VALUES('preferences', ?1)", [value])
                .unwrap();
            drop(old);
            let store = Store::open(&path).unwrap();
            let now: Option<i64> = store.conn().query_row(ask, [], |r| r.get(0)).unwrap();
            assert_eq!(now, kept);
        }
    }

    #[test]
    fn a_cycle_2_database_opens_at_the_newest_schema_with_its_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nagi.db");
        let old = Connection::open(&path).unwrap();
        old.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for sql in &MIGRATIONS[..6] {
            old.execute_batch(sql).unwrap();
        }
        old.pragma_update(None, "user_version", 6).unwrap();
        old.execute_batch(
            "INSERT INTO workspaces VALUES ('w', 'Sea', NULL, 0, 1, 1);
             INSERT INTO notebooks (id, workspace_id, title, color, symbol, created_at, updated_at, deleted_at)
             VALUES ('b1', 'w', 'Tides', 'blue', 'wave', 1, 5, NULL);
             INSERT INTO notes (id, workspace_id, notebook_id, title, body, position, created_at, updated_at, deleted_at)
             VALUES ('n1', 'w', 'b1', 'Page', 'Said.', 0, 1, 5, NULL);
             INSERT INTO threads (id, workspace_id, title, draft, created_at, updated_at)
             VALUES ('t', 'w', 'Old one', '{}', 5, 10);",
        )
        .unwrap();
        drop(old);
        let store = Store::open(&path).unwrap();
        let version: i64 = store
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version as usize, MIGRATIONS.len());
        let title: String = store
            .conn()
            .query_row("SELECT title FROM notebooks WHERE id = 'b1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(title, "Tides");
        let texture: String = store
            .conn()
            .query_row("SELECT texture FROM notebooks WHERE id = 'b1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(texture, "cloth");
        let thread: (String, Option<String>) = store
            .conn()
            .query_row(
                "SELECT title, origin FROM threads WHERE id = 't'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(thread.0, "Old one");
        assert_eq!(thread.1, None);
        let favorite: i64 = store
            .conn()
            .query_row("SELECT favorite FROM notebooks WHERE id = 'b1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(favorite, 0);
        store
            .conn()
            .query_row("SELECT COUNT(*) FROM research", [], |r| r.get::<_, i64>(0))
            .unwrap();
        store
            .conn()
            .query_row("SELECT COUNT(*) FROM history", [], |r| r.get::<_, i64>(0))
            .unwrap();
    }
}
