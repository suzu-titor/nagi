//! The reading list: what was collected, and the text that was kept of it.
use super::{highlights::reanchor, projects::touch, *};
use crate::{
    browser::{PageBlock, PageOmitted},
    notes::{self, clean_source_url},
    store::{new_id, now_ms, Store},
};
use rusqlite::Row;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Component, Path},
};
use tauri::State;

const MAX_BLOCKS: usize = 5_000;
const MAX_CHARACTERS: usize = 500_000;
const MAX_TITLE: usize = 500;
const MAX_TAGS: usize = 20;
const MAX_TAG: usize = 40;
const MAX_SOURCES: usize = 1_000;
const MAX_QUERY: usize = 500;
/// How many sources the home gets, newest first.
const RECENT: i64 = 60;
/// How much text is shown around a match, on each side.
const AROUND: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Page,
    Selection,
    File,
    Note,
}

impl SourceKind {
    fn name(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::Selection => "selection",
            Self::File => "file",
            Self::Note => "note",
        }
    }
    fn parse(name: &str) -> Self {
        match name {
            "selection" => Self::Selection,
            "file" => Self::File,
            "note" => Self::Note,
            _ => Self::Page,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResearchSource {
    pub id: String,
    pub research_id: String,
    pub kind: SourceKind,
    pub url: Option<String>,
    /// Relative to the project folder.
    pub path: Option<String>,
    pub note_id: Option<String>,
    pub title: String,
    pub captured_at: i64,
    /// None were kept when this is 0.
    pub characters: i64,
    pub omitted: PageOmitted,
    pub folder_id: Option<String>,
    pub tags: Vec<String>,
    pub read: bool,
    pub opened_at: Option<i64>,
    pub created_at: i64,
    pub highlights: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSource {
    pub kind: SourceKind,
    pub url: Option<String>,
    pub path: Option<String>,
    pub note_id: Option<String>,
    pub title: String,
    pub text: SourceText,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceText {
    pub captured_at: i64,
    pub blocks: Vec<PageBlock>,
    pub omitted: PageOmitted,
}

#[derive(Debug, Clone, Serialize)]
pub struct AddedSource {
    pub source: ResearchSource,
    /// False when this research already had it.
    pub added: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMatch {
    pub source_id: String,
    /// The words around the match, when it is in the kept text.
    pub passage: Option<String>,
    pub block_id: Option<String>,
}

// A source in a deleted folder is shown outside any folder.
const SOURCE_SELECT: &str = "SELECT s.id, s.research_id, s.kind, s.url, s.path, s.note_id, s.title,
        s.captured_at, s.characters, s.omitted, f.id, s.tags, s.read_at IS NOT NULL, s.opened_at,
        s.created_at,
        (SELECT COUNT(*) FROM research_highlights h
          WHERE h.source_id = s.id AND h.deleted_at IS NULL)
     FROM research_sources s
     JOIN research r ON r.id = s.research_id AND r.deleted_at IS NULL
     LEFT JOIN research_folders f ON f.id = s.folder_id AND f.deleted_at IS NULL";

fn read_source(row: &Row<'_>) -> rusqlite::Result<ResearchSource> {
    let kind: String = row.get(2)?;
    let omitted: String = row.get(9)?;
    let tags: String = row.get(11)?;
    Ok(ResearchSource {
        id: row.get(0)?,
        research_id: row.get(1)?,
        kind: SourceKind::parse(&kind),
        url: row.get(3)?,
        path: row.get(4)?,
        note_id: row.get(5)?,
        title: row.get(6)?,
        captured_at: row.get(7)?,
        characters: row.get(8)?,
        omitted: serde_json::from_str(&omitted).unwrap_or(PageOmitted {
            truncated: false,
            frames: 0,
            fields: 0,
            scans: None,
            transcript: None,
        }),
        folder_id: row.get(10)?,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        read: row.get(12)?,
        opened_at: row.get(13)?,
        created_at: row.get(14)?,
        highlights: row.get(15)?,
    })
}

fn load(conn: &Connection, workspace_id: &str, id: &str) -> Result<ResearchSource> {
    conn.query_row(
        &format!(
            "{SOURCE_SELECT} WHERE s.id = ?1 AND r.workspace_id = ?2 AND s.deleted_at IS NULL"
        ),
        params![id, workspace_id],
        read_source,
    )
    .optional()?
    .ok_or_else(|| missing("source"))
}

pub(super) fn load_blocks(conn: &Connection, source_id: &str) -> Result<Vec<PageBlock>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT blocks FROM research_texts WHERE source_id = ?1",
            [source_id],
            |row| row.get(0),
        )
        .optional()?;
    match raw {
        Some(raw) => serde_json::from_str(&raw)
            .map_err(|_| AppError::Invalid("The kept text of this source is damaged.".into())),
        None => Ok(Vec::new()),
    }
}

fn characters(blocks: &[PageBlock]) -> usize {
    blocks.iter().map(|b| b.text.chars().count()).sum()
}

fn check_text(text: &SourceText) -> Result<()> {
    if text.blocks.len() > MAX_BLOCKS || characters(&text.blocks) > MAX_CHARACTERS {
        return Err(AppError::Invalid(
            "This text is too long to keep as a source.".into(),
        ));
    }
    let mut seen = HashSet::new();
    let sound = |b: &PageBlock| {
        (1..=12).contains(&b.id.len()) && b.id.bytes().all(|c| c.is_ascii_alphanumeric())
    };
    if text.captured_at < 0 || !text.blocks.iter().all(|b| sound(b) && seen.insert(&b.id)) {
        return Err(AppError::Invalid(
            "This text cannot be kept as a source.".into(),
        ));
    }
    Ok(())
}

/// Written the same way every time, so that one file is one source.
fn check_path(path: &str) -> Result<String> {
    let refused = || AppError::Forbidden("That file is outside the project.".into());
    if path.contains([':', '\0']) {
        return Err(refused());
    }
    let mut parts = Vec::new();
    for part in Path::new(path).components() {
        match part {
            Component::Normal(name) => parts.push(name.to_string_lossy()),
            Component::CurDir => {}
            _ => return Err(refused()),
        }
    }
    if parts.is_empty() {
        return Err(refused());
    }
    Ok(parts.join("/"))
}

fn short_title(title: &str) -> String {
    title.trim().chars().take(MAX_TITLE).collect()
}

/// Where the source comes from: an address, a file or a page of a notebook.
type Origin = (Option<String>, Option<String>, Option<String>);

fn origin(conn: &Connection, workspace_id: &str, new: &NewSource) -> Result<Origin> {
    let needed = || AppError::Invalid("That cannot be kept as a source.".into());
    match new.kind {
        SourceKind::Page | SourceKind::Selection => {
            let url = clean_source_url(new.url.as_deref().ok_or_else(needed)?)?;
            Ok((Some(url), None, None))
        }
        SourceKind::File => {
            let path = check_path(new.path.as_deref().ok_or_else(needed)?)?;
            Ok((None, Some(path), None))
        }
        SourceKind::Note => {
            let note = new.note_id.as_deref().ok_or_else(needed)?;
            let sql =
                "SELECT 1 FROM notes WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL";
            require(conn, sql, note, workspace_id, "note")?;
            Ok((None, None, Some(note.into())))
        }
    }
}

/// The same page, file or note, if this research has it. Two passages of one
/// page are two sources.
fn existing(
    conn: &Connection,
    research_id: &str,
    kind: SourceKind,
    from: &Origin,
) -> Result<Option<String>> {
    if kind == SourceKind::Selection {
        return Ok(None);
    }
    Ok(conn
        .query_row(
            "SELECT id FROM research_sources
             WHERE research_id = ?1 AND kind = ?2 AND deleted_at IS NULL
               AND url IS ?3 AND path IS ?4 AND note_id IS ?5 LIMIT 1",
            params![research_id, kind.name(), from.0, from.1, from.2],
            |row| row.get(0),
        )
        .optional()?)
}

pub fn sources(
    store: &Store,
    workspace_id: &str,
    research_id: Option<&str>,
) -> Result<Vec<ResearchSource>> {
    let conn = store.conn();
    notes::require_workspace(&conn, workspace_id)?;
    let (rule, limit) = match research_id {
        Some(id) => {
            require_research(&conn, workspace_id, id)?;
            ("r.id = ?2 ORDER BY s.position, s.id", MAX_SOURCES as i64)
        }
        None => (
            "?2 IS NULL AND r.archived_at IS NULL ORDER BY s.created_at DESC, s.rowid DESC",
            RECENT,
        ),
    };
    let mut all = conn.prepare(&format!(
        "{SOURCE_SELECT} WHERE r.workspace_id = ?1 AND s.deleted_at IS NULL AND {rule} LIMIT ?3"
    ))?;
    let found = all
        .query_map(params![workspace_id, research_id, limit], read_source)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn add_source(
    store: &Store,
    workspace_id: &str,
    research_id: &str,
    new: NewSource,
) -> Result<AddedSource> {
    check_text(&new.text)?;
    let mut conn = store.conn();
    require_research(&conn, workspace_id, research_id)?;
    let from = origin(&conn, workspace_id, &new)?;
    // A copy of a hidden page would be read with a research that is not hidden.
    if let Some(note) = from.2.as_deref() {
        if notes::unseen::unseen(&conn, note)? && !notes::unseen::unseen(&conn, research_id)? {
            return Err(notes::unseen::refusal(&new.title));
        }
    }
    if let Some(id) = existing(&conn, research_id, new.kind, &from)? {
        return Ok(AddedSource {
            source: load(&conn, workspace_id, &id)?,
            added: false,
        });
    }
    let tx = conn.transaction()?;
    let (count, position): (i64, i64) = tx.query_row(
        "SELECT COUNT(*), COALESCE(MAX(position) + 1, 0) FROM research_sources
         WHERE research_id = ?1 AND deleted_at IS NULL",
        [research_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if count as usize >= MAX_SOURCES {
        return Err(AppError::Invalid(
            "This research has as many sources as it can hold.".into(),
        ));
    }
    let id = new_id();
    tx.execute(
        "INSERT INTO research_sources (id, research_id, kind, url, path, note_id, title,
            captured_at, characters, omitted, position, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id,
            research_id,
            new.kind.name(),
            from.0,
            from.1,
            from.2,
            short_title(&new.title),
            new.text.captured_at,
            characters(&new.text.blocks) as i64,
            serde_json::to_string(&new.text.omitted)?,
            position,
            now_ms(),
        ],
    )?;
    tx.execute(
        "INSERT INTO research_texts (source_id, blocks) VALUES (?1, ?2)",
        params![id, serde_json::to_string(&new.text.blocks)?],
    )?;
    touch(&tx, research_id)?;
    tx.commit()?;
    Ok(AddedSource {
        source: load(&conn, workspace_id, &id)?,
        added: true,
    })
}

/// Reading a source again replaces its text. Highlights move to where their
/// words are now.
pub fn set_text(
    store: &Store,
    workspace_id: &str,
    id: &str,
    title: &str,
    text: SourceText,
) -> Result<ResearchSource> {
    check_text(&text)?;
    let mut conn = store.conn();
    let research_id = research_of(&conn, workspace_id, id)?;
    let tx = conn.transaction()?;
    // Text that cannot be read any more has nothing to compare with.
    let before = load_blocks(&tx, id).unwrap_or_default();
    tx.execute(
        "UPDATE research_sources SET title = CASE WHEN ?1 = '' THEN title ELSE ?1 END,
            captured_at = ?2, characters = ?3, omitted = ?4 WHERE id = ?5",
        params![
            short_title(title),
            text.captured_at,
            characters(&text.blocks) as i64,
            serde_json::to_string(&text.omitted)?,
            id
        ],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO research_texts (source_id, blocks) VALUES (?1, ?2)",
        params![id, serde_json::to_string(&text.blocks)?],
    )?;
    reanchor(&tx, id, &before, &text.blocks)?;
    touch(&tx, &research_id)?;
    tx.commit()?;
    load(&conn, workspace_id, id)
}

/// The kept text. `opened` also remembers that someone read it.
pub fn text(store: &Store, workspace_id: &str, id: &str, opened: bool) -> Result<Vec<PageBlock>> {
    let conn = store.conn();
    let research_id = research_of(&conn, workspace_id, id)?;
    if opened {
        let now = now_ms();
        conn.execute(
            "UPDATE research_sources SET opened_at = ?1, read_at = COALESCE(read_at, ?1)
             WHERE id = ?2",
            params![now, id],
        )?;
        conn.execute(
            "UPDATE research SET opened_at = ?1 WHERE id = ?2",
            params![now, research_id],
        )?;
    }
    load_blocks(&conn, id)
}

fn clean_tags(tags: &[String]) -> Result<Vec<String>> {
    let mut seen = HashSet::new();
    let tags: Vec<String> = tags
        .iter()
        .map(|tag| tag.trim().to_string())
        .filter(|tag| !tag.is_empty() && seen.insert(tag.to_lowercase()))
        .collect();
    if tags.len() > MAX_TAGS || tags.iter().any(|tag| notes::char_len(tag) > MAX_TAG) {
        return Err(AppError::Invalid(
            "A source can have up to 20 tags of 40 characters.".into(),
        ));
    }
    Ok(tags)
}

pub fn update_source(
    store: &Store,
    workspace_id: &str,
    id: &str,
    title: &str,
    tags: &[String],
    read: bool,
) -> Result<ResearchSource> {
    let tags = clean_tags(tags)?;
    let title = short_title(title);
    let conn = store.conn();
    research_of(&conn, workspace_id, id)?;
    conn.execute(
        "UPDATE research_sources SET title = ?1, tags = ?2,
            read_at = CASE WHEN ?3 THEN COALESCE(read_at, ?4) END WHERE id = ?5",
        params![title, serde_json::to_string(&tags)?, read, now_ms(), id],
    )?;
    load(&conn, workspace_id, id)
}

/// Puts a source into a folder, or outside all of them, at a place among the
/// sources that are there. No place means last.
pub fn move_source(
    store: &Store,
    workspace_id: &str,
    id: &str,
    folder_id: Option<&str>,
    position: Option<usize>,
) -> Result<()> {
    let mut conn = store.conn();
    let research_id = research_of(&conn, workspace_id, id)?;
    if let Some(folder) = folder_id {
        require_folder(&conn, &research_id, folder)?;
    }
    let tx = conn.transaction()?;
    let mut order: Vec<String> = tx
        .prepare(
            "SELECT s.id FROM research_sources s
             LEFT JOIN research_folders f ON f.id = s.folder_id AND f.deleted_at IS NULL
             WHERE s.research_id = ?1 AND s.deleted_at IS NULL AND f.id IS ?2 AND s.id <> ?3
             ORDER BY s.position, s.id",
        )?
        .query_map(params![research_id, folder_id, id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let at = position.unwrap_or(order.len()).min(order.len());
    order.insert(at, id.into());
    tx.execute(
        "UPDATE research_sources SET folder_id = ?1 WHERE id = ?2",
        params![folder_id, id],
    )?;
    for (position, id) in order.iter().enumerate() {
        tx.execute(
            "UPDATE research_sources SET position = ?1 WHERE id = ?2",
            params![position as i64, id],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn delete_source(store: &Store, workspace_id: &str, id: &str) -> Result<()> {
    let conn = store.conn();
    let research_id = research_of(&conn, workspace_id, id)?;
    mark_deleted(&conn, "research_sources", id, Some(now_ms()))?;
    touch(&conn, &research_id)
}

pub fn restore_source(store: &Store, workspace_id: &str, id: &str) -> Result<ResearchSource> {
    let conn = store.conn();
    let sql = "SELECT 1 FROM research_sources s JOIN research r ON r.id = s.research_id
         WHERE s.id = ?1 AND r.workspace_id = ?2
           AND s.deleted_at IS NOT NULL AND r.deleted_at IS NULL";
    require(&conn, sql, id, workspace_id, "source")?;
    mark_deleted(&conn, "research_sources", id, None)?;
    load(&conn, workspace_id, id)
}

/// The words around the first match in a text, on one line.
fn around(text: &str, query: &str) -> String {
    let words = |part: &str| part.split_whitespace().collect::<Vec<_>>().join(" ");
    let found = text.to_lowercase().find(&query.to_lowercase());
    // Lower case can change how long a text is, so the place may be off a little.
    let at = found.map_or(0, |byte| text.to_lowercase()[..byte].chars().count());
    let from = at.saturating_sub(AROUND);
    let length = query.chars().count() + 2 * AROUND;
    let part: String = text.chars().skip(from).take(length).collect();
    let before = if from > 0 { "…" } else { "" };
    let after = if from + length < text.chars().count() {
        "…"
    } else {
        ""
    };
    format!("{before}{}{after}", words(&part))
}

pub fn search(
    store: &Store,
    workspace_id: &str,
    research_id: &str,
    query: &str,
) -> Result<Vec<SourceMatch>> {
    let query = query.trim();
    if notes::char_len(query) > MAX_QUERY {
        return Err(AppError::Invalid("That search is too long.".into()));
    }
    let all = sources(store, workspace_id, Some(research_id))?;
    let conn = store.conn();
    let mut found = Vec::new();
    for source in all {
        let named = std::iter::once(&source.title)
            .chain(&source.url)
            .chain(&source.path)
            .chain(&source.tags)
            .any(|text| notes::contains_unicode(text, query));
        let block = load_blocks(&conn, &source.id)?
            .into_iter()
            .find(|block| notes::contains_unicode(&block.text, query));
        if named || block.is_some() {
            found.push(SourceMatch {
                source_id: source.id,
                passage: block.as_ref().map(|block| around(&block.text, query)),
                block_id: block.map(|block| block.id),
            });
        }
    }
    Ok(found)
}

#[tauri::command(async)]
pub fn research_source_list(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: Option<String>,
) -> Result<Vec<ResearchSource>> {
    sources(&store, &workspace_id, research_id.as_deref())
}

#[tauri::command(async)]
pub fn research_source_add(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
    source: NewSource,
) -> Result<AddedSource> {
    add_source(&store, &workspace_id, &research_id, source)
}

#[tauri::command(async)]
pub fn research_source_set_text(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    title: String,
    text: SourceText,
) -> Result<ResearchSource> {
    set_text(&store, &workspace_id, &id, &title, text)
}

#[tauri::command(async)]
pub fn research_source_text(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    opened: bool,
) -> Result<Vec<PageBlock>> {
    text(&store, &workspace_id, &id, opened)
}

#[tauri::command(async)]
pub fn research_source_update(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    title: String,
    tags: Vec<String>,
    read: bool,
) -> Result<ResearchSource> {
    update_source(&store, &workspace_id, &id, &title, &tags, read)
}

#[tauri::command(async)]
pub fn research_source_move(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    folder_id: Option<String>,
    position: Option<usize>,
) -> Result<()> {
    move_source(&store, &workspace_id, &id, folder_id.as_deref(), position)
}

#[tauri::command(async)]
pub fn research_source_delete(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<()> {
    delete_source(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_source_restore(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<ResearchSource> {
    restore_source(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_source_search(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
    query: String,
) -> Result<Vec<SourceMatch>> {
    search(&store, &workspace_id, &research_id, &query)
}
