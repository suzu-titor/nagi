//! Work that a conversation handed on. The interface does the work and keeps here how far it
//! got, so both the conversation and the research can show it, also after a restart.
use super::*;
use crate::store::{now_ms, Store};
use rusqlite::Row;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

const MAX_TEXT: usize = 20_000;
const MAX_DETAIL: usize = 200_000;
const MOST: usize = 300;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    pub id: String,
    pub kind: String,
    pub from_thread_id: Option<String>,
    pub workspace_id: String,
    /// None for a build of the Build service, which has its conversations itself.
    pub thread_id: Option<String>,
    pub research_id: Option<String>,
    pub text: String,
    pub state: String,
    pub detail: Value,
    pub created_at: i64,
}

fn from_row(r: &Row) -> rusqlite::Result<Handoff> {
    let detail: String = r.get("detail")?;
    Ok(Handoff {
        id: r.get("id")?,
        kind: r.get("kind")?,
        from_thread_id: r.get("from_thread_id")?,
        workspace_id: r.get("workspace_id")?,
        thread_id: r.get("thread_id")?,
        research_id: r.get("research_id")?,
        text: r.get("text")?,
        state: r.get("state")?,
        detail: serde_json::from_str(&detail).unwrap_or_default(),
        created_at: r.get("created_at")?,
    })
}

/// Adds one, or says how far a known one is. What it is about never changes.
pub(super) fn keep_handoff(store: &Store, item: &Handoff) -> Result<()> {
    let detail = item.detail.to_string();
    if item.text.len() > MAX_TEXT || detail.len() > MAX_DETAIL {
        return Err(AppError::Invalid("That is too much to keep.".into()));
    }
    let conn = store.conn();
    let within = |table: &str, id: &str, what: &str| {
        let sql = format!("SELECT 1 FROM {table} WHERE id = ?1 AND workspace_id = ?2");
        require(&conn, &sql, id, &item.workspace_id, what)
    };
    match &item.thread_id {
        Some(thread) => within("threads", thread, "conversation")?,
        None if item.kind == "build" => {}
        None => return Err(AppError::Invalid("A research needs a conversation.".into())),
    }
    if let Some(research) = &item.research_id {
        within("research", research, "research")?;
    }
    conn.execute(
        "INSERT INTO handoffs(id, kind, from_thread_id, workspace_id, thread_id, research_id, text,
           state, detail, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state, detail = excluded.detail, updated_at = excluded.updated_at",
        params![
            item.id,
            item.kind,
            item.from_thread_id,
            item.workspace_id,
            item.thread_id,
            item.research_id,
            item.text,
            item.state,
            detail,
            item.created_at,
            now_ms()
        ],
    )?;
    Ok(())
}

/// The newest ones, oldest first.
pub(crate) fn handed_on(store: &Store) -> Result<Vec<Handoff>> {
    let conn = store.conn();
    let mut ask = conn.prepare(
        "SELECT h.* FROM handoffs h LEFT JOIN research r ON r.id = h.research_id
         WHERE r.deleted_at IS NULL ORDER BY h.created_at DESC, h.rowid DESC LIMIT ?1",
    )?;
    let mut all: Vec<Handoff> = ask
        .query_map([MOST as i64], from_row)?
        .collect::<rusqlite::Result<_>>()?;
    all.reverse();
    Ok(all)
}

/// Nothing goes on by itself after Nagi was closed.
pub fn stop_unfinished(store: &Store) -> Result<()> {
    store.conn().execute(
        "UPDATE handoffs SET state = 'stopped' WHERE state = 'working'",
        [],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn handoff_save(store: State<'_, Store>, item: Handoff) -> Result<()> {
    keep_handoff(&store, &item)
}

#[tauri::command(async)]
pub fn handoff_list(store: State<'_, Store>) -> Result<Vec<Handoff>> {
    handed_on(&store)
}
