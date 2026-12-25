//! The list of all conversations: what the person has marked, and how projects
//! look in it.
use super::{
    schedule::Agents,
    threads::{self, ThreadSummary},
};
use crate::{
    error::{AppError, Result},
    git,
    store::{now_ms, Store},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::State;

const DAY: i64 = 24 * 60 * 60 * 1000;
/// The interface makes a picture small before it sends it.
const MAX_LOGO: usize = 256 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLook {
    pub workspace_id: String,
    pub branch: Option<String>,
    /// A `data:` address, so that no page can ever ask for the file.
    pub logo: Option<String>,
    pub folded: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rail {
    pub projects: Vec<ProjectLook>,
    pub threads: Vec<ThreadSummary>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mark {
    Pin,
    Unpin,
    /// The person is done with it for now.
    Settle,
    /// Out of the list. Search and the archive still find it.
    Archive,
    /// Back from either of the two.
    Restore,
    Seen,
    Unread,
}

fn logo_file(store: &Store, workspace_id: &str) -> PathBuf {
    store.1.join("logos").join(format!("{workspace_id}.png"))
}

pub fn load(store: &Store, agents: &Agents) -> Result<Rail> {
    settle_quiet_ones(store, agents.choices().settle_after_days)?;
    type Row = (String, String, bool, bool);
    let (rows, threads) = {
        let conn = store.conn();
        let rows: Vec<Row> = conn
            .prepare(
                "SELECT w.id, w.path, COALESCE(l.logo, 0), COALESCE(l.folded, 0)
                 FROM workspaces w LEFT JOIN project_looks l ON l.workspace_id = w.id
                 WHERE w.path IS NOT NULL ORDER BY w.last_opened_at DESC",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<rusqlite::Result<_>>()?;
        (rows, threads::summaries(&conn, agents, None)?)
    };
    let projects = rows
        .into_iter()
        .map(|(id, path, logo, folded)| ProjectLook {
            branch: git::branch_name(Path::new(&path)),
            // Without its file a project shows its letters again.
            logo: logo
                .then(|| std::fs::read(logo_file(store, &id)).ok())
                .flatten()
                .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(png))),
            workspace_id: id,
            folded,
        })
        .collect();
    Ok(Rail { projects, threads })
}

/// Settles what had no activity for this many days. Never what is pinned, new to
/// the person, still working or waiting for a decision.
fn settle_quiet_ones(store: &Store, days: i64) -> Result<()> {
    if days < 1 {
        return Ok(());
    }
    let now = now_ms();
    store.conn().execute(
        "UPDATE threads SET settled_at = ?1
         WHERE parent_thread_id IS NULL AND settled_at IS NULL AND archived_at IS NULL
           AND pinned_at IS NULL AND max(updated_at, COALESCE(restored_at, 0)) < ?2
           AND EXISTS (SELECT 1 FROM agent_runs r WHERE r.thread_id = threads.id)
           AND NOT EXISTS (
             SELECT 1 FROM agent_runs r JOIN threads f ON f.id = r.thread_id
             WHERE (f.id = threads.id OR f.parent_thread_id = threads.id)
               AND (r.review = 'open' OR r.ended_at IS NULL OR r.ended_at >= ?2
                 OR (f.id = threads.id AND r.ended_at > threads.seen_at)))",
        params![now, now - days * DAY],
    )?;
    Ok(())
}

pub fn mark(store: &Store, agents: &Agents, thread_id: &str, mark: Mark) -> Result<String> {
    let conn = store.conn();
    let thread = threads::find(&conn, thread_id)?;
    if thread.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation. Mark that one instead.".into(),
        ));
    }
    if matches!(mark, Mark::Settle | Mark::Archive) {
        threads::require_quiet(&conn, agents, thread_id)?;
        if threads::has_open_review(&conn, thread_id)? {
            return Err(AppError::Invalid(
                "Accept or discard the open changes in this conversation first.".into(),
            ));
        }
    }
    let change = match mark {
        Mark::Pin => "pinned_at = ?2, settled_at = NULL, archived_at = NULL",
        Mark::Unpin => "pinned_at = NULL, restored_at = ?2",
        Mark::Settle => "settled_at = ?2, archived_at = NULL, pinned_at = NULL, seen_at = ?2",
        Mark::Archive => "archived_at = ?2, pinned_at = NULL, seen_at = ?2",
        Mark::Restore => "settled_at = NULL, archived_at = NULL, restored_at = ?2",
        Mark::Seen => "seen_at = ?2",
        // The time is bound either way.
        Mark::Unread => "seen_at = 0 * ?2",
    };
    conn.execute(
        &format!("UPDATE threads SET {change} WHERE id = ?1"),
        params![thread_id, now_ms()],
    )?;
    Ok(thread.workspace_id)
}

fn look(store: &Store, workspace_id: &str, column: &str, value: bool) -> Result<()> {
    let conn = store.conn();
    let there = conn
        .query_row(
            "SELECT 1 FROM workspaces WHERE id = ?1 AND path IS NOT NULL",
            [workspace_id],
            |_| Ok(()),
        )
        .optional()?;
    there.ok_or_else(|| AppError::NotFound("That project no longer exists.".into()))?;
    conn.execute(
        &format!(
            "INSERT INTO project_looks (workspace_id, {column}) VALUES (?1, ?2)
             ON CONFLICT (workspace_id) DO UPDATE SET {column} = ?2"
        ),
        params![workspace_id, value],
    )?;
    Ok(())
}

/// Keeps a picture, or goes back to the letters without one.
pub fn set_logo(store: &Store, workspace_id: &str, png: Option<&str>) -> Result<()> {
    let Some(png) = png else {
        look(store, workspace_id, "logo", false)?;
        remove_logo(store, workspace_id);
        return Ok(());
    };
    let unusable = || AppError::Invalid("Choose another picture. This one can't be used.".into());
    if png.len() > MAX_LOGO * 4 / 3 + 4 {
        return Err(unusable());
    }
    let bytes = STANDARD.decode(png).map_err(|_| unusable())?;
    if !bytes.starts_with(PNG) {
        return Err(unusable());
    }
    // This also checks the id, which becomes the name of a file.
    look(store, workspace_id, "logo", false)?;
    let file = logo_file(store, workspace_id);
    std::fs::create_dir_all(store.1.join("logos"))?;
    std::fs::write(file, bytes)?;
    look(store, workspace_id, "logo", true)
}

pub fn remove_logo(store: &Store, workspace_id: &str) {
    let _ = std::fs::remove_file(logo_file(store, workspace_id));
}

#[tauri::command(async)]
pub fn rail_load(store: State<'_, Store>, agents: State<'_, Agents>) -> Result<Rail> {
    load(&store, &agents)
}

#[tauri::command(async)]
pub fn thread_mark(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    mark: Mark,
) -> Result<()> {
    let workspace_id = self::mark(&store, &agents, &thread_id, mark)?;
    agents.changed(&workspace_id, &thread_id);
    Ok(())
}

#[tauri::command(async)]
pub fn project_fold(store: State<'_, Store>, workspace_id: String, folded: bool) -> Result<()> {
    look(&store, &workspace_id, "folded", folded)
}

#[tauri::command(async)]
pub fn project_set_logo(
    store: State<'_, Store>,
    workspace_id: String,
    png: Option<String>,
) -> Result<()> {
    set_logo(&store, &workspace_id, png.as_deref())
}
