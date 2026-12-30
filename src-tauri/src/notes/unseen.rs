//! Notebooks hidden from AI. Whatever hands words to an assistant asks here first, so that the
//! rule holds in the core and not only in the interface.
use super::*;
use crate::agent::threads::ContextAttachment;

/// Everything that goes with a hidden notebook, by the id it is named by elsewhere: the
/// notebook, its pages (thrown away ones too), its researches, what they have read and what was
/// highlighted there. A page of it that was kept as a source of another research counts as well.
const UNSEEN: &str = "WITH books(id) AS (SELECT id FROM notebooks WHERE hidden_from_ai = 1),
    pages(id) AS (SELECT id FROM notes WHERE notebook_id IN books),
    studies(id) AS (SELECT id FROM research WHERE notebook_id IN books),
    kept(id) AS (SELECT id FROM research_sources
      WHERE research_id IN studies OR note_id IN pages),
    marks(id) AS (SELECT id FROM research_highlights WHERE source_id IN kept),
    unseen(id) AS (SELECT id FROM books UNION SELECT id FROM pages UNION SELECT id FROM studies
      UNION SELECT id FROM kept UNION SELECT id FROM marks)";

/// Whether this notebook, page, research, source or highlight is out of an assistant's sight.
pub(crate) fn unseen(conn: &Connection, id: &str) -> Result<bool> {
    let sql = format!("{UNSEEN} SELECT EXISTS(SELECT 1 FROM unseen WHERE id = ?1)");
    Ok(conn.query_row(&sql, [id], |r| r.get(0))?)
}

/// All of them, for the interface to leave out what an old conversation would send again.
pub fn unseen_ids(store: &Store) -> Result<Vec<String>> {
    let conn = store.conn();
    let mut all = conn.prepare(&format!("{UNSEEN} SELECT id FROM unseen"))?;
    let ids = all
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}

pub(crate) fn refusal(name: &str) -> AppError {
    let name = name.trim();
    let name = if name.is_empty() { "That page" } else { name };
    let name: String = name.chars().take(80).collect();
    AppError::Invalid(format!(
        "“{name}” is hidden from AI; to change that, right-click its notebook and choose “Let AI see it”."
    ))
}

/// The id inside what an attachment calls itself: `notebook:ID`, `highlight:ID`,
/// `research:ID`, `PAGE:part` or the id alone.
fn bare(id: &str) -> &str {
    let id = ["notebook:", "highlight:", "research:"]
        .iter()
        .find_map(|kind| id.strip_prefix(kind))
        .unwrap_or(id);
    id.split(':').next().unwrap_or(id)
}

/// Fails when something of a hidden notebook is among what goes along.
pub(crate) fn check_context(store: &Store, context: &[ContextAttachment]) -> Result<()> {
    let conn = store.conn();
    for item in context {
        let (id, title, url) = match item {
            ContextAttachment::Note { id, title, .. } => (id, title, None),
            ContextAttachment::Page {
                id, title, source, ..
            }
            | ContextAttachment::Selection {
                id, title, source, ..
            } => (id, title, source.url.strip_prefix("nagi:source/")),
            _ => continue,
        };
        // What was said in a conversation stays part of it.
        if id.starts_with("thread:") || id.starts_with("talk:") {
            continue;
        }
        if unseen(&conn, bare(id))?
            || url.is_some_and(|source| unseen(&conn, source).unwrap_or(true))
        {
            return Err(refusal(title));
        }
    }
    Ok(())
}

pub fn set_hidden(store: &Store, workspace_id: &str, id: &str, hidden: bool) -> Result<Notebook> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notebooks SET hidden_from_ai = ?1 WHERE id = ?2 AND workspace_id = ?3",
        params![hidden, id, workspace_id],
    )?;
    load_notebook(&conn, workspace_id, id, false)
}

#[tauri::command(async)]
pub fn notebook_set_hidden_from_ai(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    hidden: bool,
) -> Result<Notebook> {
    set_hidden(&store, &workspace_id, &id, hidden)
}

#[tauri::command(async)]
pub fn ai_unseen(store: State<'_, Store>) -> Result<Vec<String>> {
    unseen_ids(&store)
}

/// For the ways to an assistant that do not pass through this core's own conversations.
#[tauri::command(async)]
pub fn ai_check(store: State<'_, Store>, context: Vec<ContextAttachment>) -> Result<()> {
    check_context(&store, &context)
}

#[cfg(test)]
mod tests;
