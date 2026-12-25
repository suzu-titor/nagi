//! What the home of Research keeps: favourites, and the question being written.
use super::*;
use crate::{
    notes,
    store::{now_ms, Store},
};
use tauri::State;

/// A question with the texts that go along. A message carries 200,000 characters at most.
const MAX_DRAFT: usize = 8_000_000;

/// Not a change to the research, so its times stay.
pub fn set_favorite(store: &Store, workspace_id: &str, id: &str, favorite: bool) -> Result<()> {
    let conn = store.conn();
    require_research(&conn, workspace_id, id)?;
    conn.execute(
        "UPDATE research SET favorite = ?1 WHERE id = ?2",
        params![favorite, id],
    )?;
    Ok(())
}

/// None when nothing is being written.
pub fn draft(store: &Store, workspace_id: &str) -> Result<Option<serde_json::Value>> {
    let conn = store.conn();
    notes::require_workspace(&conn, workspace_id)?;
    let kept: Option<String> = conn
        .query_row(
            "SELECT value FROM research_drafts WHERE workspace_id = ?1",
            [workspace_id],
            |row| row.get(0),
        )
        .optional()?;
    // One that can no longer be read is not worth an error where someone wants to write.
    Ok(kept.and_then(|text| serde_json::from_str(&text).ok()))
}

pub fn save_draft(
    store: &Store,
    workspace_id: &str,
    value: Option<&serde_json::Value>,
) -> Result<()> {
    let conn = store.conn();
    notes::require_workspace(&conn, workspace_id)?;
    let Some(value) = value else {
        conn.execute(
            "DELETE FROM research_drafts WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        return Ok(());
    };
    let text = value.to_string();
    if text.len() > MAX_DRAFT {
        return Err(AppError::Invalid(
            "This is too much to keep. Take something out.".into(),
        ));
    }
    conn.execute(
        "INSERT INTO research_drafts (workspace_id, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (workspace_id) DO UPDATE SET value = ?2, updated_at = ?3",
        params![workspace_id, text, now_ms()],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn research_set_favorite(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    favorite: bool,
) -> Result<()> {
    set_favorite(&store, &workspace_id, &id, favorite)
}

#[tauri::command(async)]
pub fn research_draft(
    store: State<'_, Store>,
    workspace_id: String,
) -> Result<Option<serde_json::Value>> {
    draft(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn research_save_draft(
    store: State<'_, Store>,
    workspace_id: String,
    draft: Option<serde_json::Value>,
) -> Result<()> {
    save_draft(&store, &workspace_id, draft.as_ref())
}
