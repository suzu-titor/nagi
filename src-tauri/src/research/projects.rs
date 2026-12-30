//! Research projects and their folders.
use super::*;
use crate::{
    notes::{self, Cover, Notebook},
    store::{new_id, now_ms, Store},
};
use rusqlite::Row;
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_QUESTION: usize = 2_000;
const MAX_FOLDER_NAME: usize = 200;
const MAX_FOLDERS: i64 = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResearchStatus {
    Ongoing,
    Done,
}

/// The source someone had open last.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LastRead {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Research {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub question: String,
    pub status: ResearchStatus,
    /// None once the notebook was deleted.
    pub notebook_id: Option<String>,
    pub thread_id: Option<String>,
    pub sources: i64,
    pub unread: i64,
    pub highlights: i64,
    pub last_read: Option<LastRead>,
    pub archived: bool,
    pub favorite: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub opened_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResearchFolder {
    pub id: String,
    pub research_id: String,
    pub name: String,
}

const RESEARCH_SELECT: &str = "SELECT r.id, r.workspace_id, r.title, r.question, r.status = 'done',
        b.id, r.thread_id, r.archived_at IS NOT NULL, r.created_at, r.updated_at, r.opened_at,
        (SELECT COUNT(*) FROM research_sources s
          WHERE s.research_id = r.id AND s.deleted_at IS NULL),
        (SELECT COUNT(*) FROM research_sources s
          WHERE s.research_id = r.id AND s.deleted_at IS NULL AND s.read_at IS NULL),
        (SELECT COUNT(*) FROM research_highlights h
          JOIN research_sources s ON s.id = h.source_id
          WHERE s.research_id = r.id AND s.deleted_at IS NULL AND h.deleted_at IS NULL),
        last.id, last.title, r.favorite
     FROM research r
     LEFT JOIN notebooks b ON b.id = r.notebook_id AND b.deleted_at IS NULL
     LEFT JOIN research_sources last ON last.id = (
        SELECT s.id FROM research_sources s
         WHERE s.research_id = r.id AND s.deleted_at IS NULL AND s.opened_at IS NOT NULL
         ORDER BY s.opened_at DESC, s.id LIMIT 1)";

fn read_research(row: &Row<'_>) -> rusqlite::Result<Research> {
    let last: Option<String> = row.get(14)?;
    let title: Option<String> = row.get(15)?;
    Ok(Research {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        title: row.get(2)?,
        question: row.get(3)?,
        status: if row.get(4)? {
            ResearchStatus::Done
        } else {
            ResearchStatus::Ongoing
        },
        notebook_id: row.get(5)?,
        thread_id: row.get(6)?,
        archived: row.get(7)?,
        favorite: row.get(16)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        opened_at: row.get(10)?,
        sources: row.get(11)?,
        unread: row.get(12)?,
        highlights: row.get(13)?,
        last_read: last.zip(title).map(|(id, title)| LastRead { id, title }),
    })
}

pub(super) fn load(conn: &Connection, workspace_id: &str, id: &str) -> Result<Research> {
    conn.query_row(
        &format!(
            "{RESEARCH_SELECT} WHERE r.id = ?1 AND r.workspace_id = ?2 AND r.deleted_at IS NULL"
        ),
        params![id, workspace_id],
        read_research,
    )
    .optional()?
    .ok_or_else(|| missing("research"))
}

pub(super) fn touch(conn: &Connection, id: &str) -> Result<()> {
    conn.execute(
        "UPDATE research SET updated_at = ?1 WHERE id = ?2",
        params![now_ms(), id],
    )?;
    Ok(())
}

fn check(title: &str, question: &str) -> Result<()> {
    notes::check_title(title)?;
    if title.trim().is_empty() {
        return Err(AppError::Invalid("Give this research a title.".into()));
    }
    if notes::char_len(question) > MAX_QUESTION {
        return Err(AppError::Invalid("This question is too long.".into()));
    }
    Ok(())
}

pub fn list(store: &Store, workspace_id: &str) -> Result<Vec<Research>> {
    let conn = store.conn();
    notes::require_workspace(&conn, workspace_id)?;
    let mut all = conn.prepare(&format!(
        "{RESEARCH_SELECT} WHERE r.workspace_id = ?1 AND r.deleted_at IS NULL
         ORDER BY r.opened_at DESC, r.id"
    ))?;
    let found = all
        .query_map([workspace_id], read_research)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

/// Makes the research together with its notebook, or inside an existing one.
pub fn create(
    store: &Store,
    workspace_id: &str,
    title: &str,
    question: &str,
    cover: Cover<'_>,
) -> Result<Research> {
    create_in(store, workspace_id, title, question, cover, None)
}

/// Makes the research inside `notebook_id` when given, or creates a new notebook for it.
pub fn create_in(
    store: &Store,
    workspace_id: &str,
    title: &str,
    question: &str,
    cover: Cover<'_>,
    notebook_id: Option<&str>,
) -> Result<Research> {
    check(title, question)?;
    notes::check_cover(cover)?;
    let mut conn = store.conn();
    notes::require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let (id, now) = (new_id(), now_ms());
    let book_id = match notebook_id {
        Some(existing) => {
            notes::load_notebook(&tx, workspace_id, existing, false)?;
            existing.to_string()
        }
        None => notes::insert_notebook(&tx, workspace_id, title.trim(), cover, now)?.id,
    };
    tx.execute(
        "INSERT INTO research
            (id, workspace_id, title, question, notebook_id, created_at, updated_at, opened_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6)",
        params![
            id,
            workspace_id,
            title.trim(),
            question.trim(),
            book_id,
            now
        ],
    )?;
    tx.commit()?;
    load(&conn, workspace_id, &id)
}

pub fn update(
    store: &Store,
    workspace_id: &str,
    id: &str,
    title: &str,
    question: &str,
    status: ResearchStatus,
    archived: bool,
) -> Result<Research> {
    check(title, question)?;
    let mut conn = store.conn();
    let before = load(&conn, workspace_id, id)?;
    let tx = conn.transaction()?;
    let now = now_ms();
    tx.execute(
        "UPDATE research SET title = ?1, question = ?2, status = ?3, updated_at = ?4,
            archived_at = CASE WHEN ?5 THEN COALESCE(archived_at, ?4) END
         WHERE id = ?6",
        params![
            title.trim(),
            question.trim(),
            match status {
                ResearchStatus::Ongoing => "ongoing",
                ResearchStatus::Done => "done",
            },
            now,
            archived,
            id
        ],
    )?;
    // A notebook that someone named differently keeps its own name.
    tx.execute(
        "UPDATE notebooks SET title = ?1, updated_at = ?2
         WHERE id = ?3 AND title = ?4 AND title <> ?1",
        params![title.trim(), now, before.notebook_id, before.title],
    )?;
    tx.commit()?;
    load(&conn, workspace_id, id)
}

pub fn open(store: &Store, workspace_id: &str, id: &str) -> Result<Research> {
    let conn = store.conn();
    require_research(&conn, workspace_id, id)?;
    conn.execute(
        "UPDATE research SET opened_at = ?1 WHERE id = ?2",
        params![now_ms(), id],
    )?;
    load(&conn, workspace_id, id)
}

pub fn set_thread(store: &Store, workspace_id: &str, id: &str, thread_id: &str) -> Result<()> {
    let conn = store.conn();
    require_research(&conn, workspace_id, id)?;
    let sql = "SELECT 1 FROM threads
         WHERE id = ?1 AND workspace_id = ?2 AND parent_thread_id IS NULL";
    require(&conn, sql, thread_id, workspace_id, "conversation")?;
    conn.execute(
        "UPDATE research SET thread_id = ?1 WHERE id = ?2",
        params![thread_id, id],
    )?;
    Ok(())
}

/// The research's notebook. Makes a new one when the old one was deleted.
pub fn notebook(store: &Store, workspace_id: &str, id: &str) -> Result<Notebook> {
    let mut conn = store.conn();
    let research = load(&conn, workspace_id, id)?;
    if let Some(book) = research.notebook_id {
        return notes::load_notebook(&conn, workspace_id, &book, false);
    }
    let tx = conn.transaction()?;
    let cover = Cover::cloth("slate", "book");
    let book = notes::insert_notebook(&tx, workspace_id, &research.title, cover, now_ms())?;
    tx.execute(
        "UPDATE research SET notebook_id = ?1 WHERE id = ?2",
        params![book.id, id],
    )?;
    tx.commit()?;
    Ok(book)
}

/// Its sources and highlights go out of sight with it. Its notebook stays.
pub fn delete(store: &Store, workspace_id: &str, id: &str) -> Result<()> {
    let conn = store.conn();
    require_research(&conn, workspace_id, id)?;
    mark_deleted(&conn, "research", id, Some(now_ms()))?;
    Ok(())
}

pub fn restore(store: &Store, workspace_id: &str, id: &str) -> Result<Research> {
    let conn = store.conn();
    let sql =
        "SELECT 1 FROM research WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NOT NULL";
    require(&conn, sql, id, workspace_id, "research")?;
    mark_deleted(&conn, "research", id, None)?;
    load(&conn, workspace_id, id)
}

fn read_folder(row: &Row<'_>) -> rusqlite::Result<ResearchFolder> {
    Ok(ResearchFolder {
        id: row.get(0)?,
        research_id: row.get(1)?,
        name: row.get(2)?,
    })
}

fn check_folder(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || notes::char_len(name) > MAX_FOLDER_NAME {
        return Err(AppError::Invalid(
            "Give the folder a name of up to 200 characters.".into(),
        ));
    }
    Ok(name)
}

pub fn folders(
    store: &Store,
    workspace_id: &str,
    research_id: &str,
) -> Result<Vec<ResearchFolder>> {
    let conn = store.conn();
    require_research(&conn, workspace_id, research_id)?;
    let mut all = conn.prepare(
        "SELECT id, research_id, name FROM research_folders
         WHERE research_id = ?1 AND deleted_at IS NULL ORDER BY position, id",
    )?;
    let found = all
        .query_map([research_id], read_folder)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn create_folder(
    store: &Store,
    workspace_id: &str,
    research_id: &str,
    name: &str,
) -> Result<ResearchFolder> {
    let name = check_folder(name)?;
    let conn = store.conn();
    require_research(&conn, workspace_id, research_id)?;
    let last: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position) + 1, 0) FROM research_folders WHERE research_id = ?1",
        [research_id],
        |row| row.get(0),
    )?;
    if last >= MAX_FOLDERS {
        return Err(AppError::Invalid(
            "This research has too many folders.".into(),
        ));
    }
    let folder = ResearchFolder {
        id: new_id(),
        research_id: research_id.into(),
        name: name.into(),
    };
    conn.execute(
        "INSERT INTO research_folders (id, research_id, name, position) VALUES (?1, ?2, ?3, ?4)",
        params![folder.id, research_id, name, last],
    )?;
    Ok(folder)
}

pub fn rename_folder(
    store: &Store,
    workspace_id: &str,
    research_id: &str,
    id: &str,
    name: &str,
) -> Result<()> {
    let name = check_folder(name)?;
    let conn = store.conn();
    require_research(&conn, workspace_id, research_id)?;
    require_folder(&conn, research_id, id)?;
    conn.execute(
        "UPDATE research_folders SET name = ?1 WHERE id = ?2",
        params![name, id],
    )?;
    Ok(())
}

/// The sources in it stay, outside any folder. Restoring it takes them back in,
/// except those that were moved since.
pub fn delete_folder(
    store: &Store,
    workspace_id: &str,
    research_id: &str,
    id: &str,
    deleted: bool,
) -> Result<()> {
    let conn = store.conn();
    require_research(&conn, workspace_id, research_id)?;
    let sql = "SELECT 1 FROM research_folders WHERE id = ?1 AND research_id = ?2";
    require(&conn, sql, id, research_id, "folder")?;
    mark_deleted(&conn, "research_folders", id, deleted.then(now_ms))?;
    Ok(())
}

#[tauri::command(async)]
pub fn research_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<Research>> {
    list(&store, &workspace_id)
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn research_create(
    store: State<'_, Store>,
    workspace_id: String,
    title: String,
    question: String,
    color: String,
    symbol: String,
    texture: String,
    notebook_id: Option<String>,
) -> Result<Research> {
    let cover = Cover {
        color: &color,
        symbol: &symbol,
        texture: &texture,
    };
    create_in(
        &store,
        &workspace_id,
        &title,
        &question,
        cover,
        notebook_id.as_deref(),
    )
}

#[tauri::command(async)]
pub fn research_update(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    title: String,
    question: String,
    status: ResearchStatus,
    archived: bool,
) -> Result<Research> {
    update(
        &store,
        &workspace_id,
        &id,
        &title,
        &question,
        status,
        archived,
    )
}

#[tauri::command(async)]
pub fn research_open(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Research> {
    open(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_set_thread(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    thread_id: String,
) -> Result<()> {
    set_thread(&store, &workspace_id, &id, &thread_id)
}

#[tauri::command(async)]
pub fn research_notebook(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Notebook> {
    notebook(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_delete(store: State<'_, Store>, workspace_id: String, id: String) -> Result<()> {
    delete(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_restore(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Research> {
    restore(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_folder_list(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
) -> Result<Vec<ResearchFolder>> {
    folders(&store, &workspace_id, &research_id)
}

#[tauri::command(async)]
pub fn research_folder_create(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
    name: String,
) -> Result<ResearchFolder> {
    create_folder(&store, &workspace_id, &research_id, &name)
}

#[tauri::command(async)]
pub fn research_folder_rename(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
    id: String,
    name: String,
) -> Result<()> {
    rename_folder(&store, &workspace_id, &research_id, &id, &name)
}

#[tauri::command(async)]
pub fn research_folder_delete(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
    id: String,
) -> Result<()> {
    delete_folder(&store, &workspace_id, &research_id, &id, true)
}

#[tauri::command(async)]
pub fn research_folder_restore(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
    id: String,
) -> Result<()> {
    delete_folder(&store, &workspace_id, &research_id, &id, false)
}
