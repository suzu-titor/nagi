//! Notebooks and pages. Every query is scoped to a workspace so one project
//! can never read, change or delete another's notes.
pub mod bag;
pub mod covers;
mod export;
mod import;
mod linked;
mod previews;
mod sticky;
mod unpack;
pub(crate) mod unseen;
mod url;

pub use bag::*;
pub(crate) use covers::sweep;
pub use export::ExportSources;
pub use import::*;
pub use linked::*;
pub use previews::*;
pub use sticky::*;
pub use unseen::*;
pub use url::{clean_kept_url, clean_source_url, drop_secrets};

use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use export::{export_markdown, valid_source_id, Exported};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use tauri::State;

const MAX_TITLE: usize = 500;
const MAX_BODY: usize = 1_000_000;
const MAX_SOURCE_TITLE: usize = 500;
const MAX_EXCERPT: usize = 2_000;
const MAX_SOURCES: usize = 200;
const MAX_QUERY: usize = 500;
const MAX_NOTES_EXPORT: usize = 5_000;
const MAX_FILENAME: usize = 80;

const COVER_COLORS: &[&str] = &[
    "sand", "blue", "rose", "green", "violet", "amber", "slate", "teal",
];
const COVER_SYMBOLS: &[&str] = &[
    "wave", "leaf", "lamp", "compass", "flask", "book", "gear", "star", "house", "pencil", "code",
    "globe", "coin", "heart", "note", "camera", "plane", "cup", "people", "paw",
];
const COVER_TEXTURES: &[&str] = &["cloth", "paper"];

const RESERVED_STEMS: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSource {
    pub url: String,
    pub title: String,
    pub captured_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSource {
    pub url: String,
    pub title: String,
    pub captured_at: i64,
    pub id: String,
    pub excerpt: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notebook {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub color: String,
    pub symbol: String,
    pub texture: String,
    /// Names the picture, so that the interface knows when it changed.
    pub picture: Option<String>,
    pub pages: i64,
    pub favorite: bool,
    pub pinned: bool,
    pub archived: bool,
    pub position: Option<i64>,
    pub sources: i64,
    pub research_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// What every page in it has a value for.
    pub fields: Vec<Field>,
    /// How its pages are shown. Only the interface reads it.
    pub arrangement: serde_json::Value,
    /// The one that holds the page of each day.
    pub daily: bool,
    /// No assistant is given anything of it.
    pub hidden_from_ai: bool,
}

/// What a cover is made of, apart from its picture.
#[derive(Debug, Clone, Copy)]
pub struct Cover<'a> {
    pub color: &'a str,
    pub symbol: &'a str,
    pub texture: &'a str,
}

impl<'a> Cover<'a> {
    pub fn cloth(color: &'a str, symbol: &'a str) -> Self {
        Self {
            color,
            symbol,
            texture: "cloth",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub workspace_id: String,
    pub notebook_id: String,
    pub title: String,
    pub body: String,
    pub sources: Vec<PageSource>,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

fn missing_workspace() -> AppError {
    AppError::NotFound("That workspace no longer exists.".into())
}

fn missing_note() -> AppError {
    AppError::NotFound("That note is not in this project.".into())
}

pub(crate) fn missing_notebook() -> AppError {
    AppError::NotFound("That notebook is not in this project.".into())
}

pub(crate) fn require_workspace(conn: &Connection, workspace_id: &str) -> Result<()> {
    if workspace_id.is_empty() {
        return Err(AppError::Invalid("Choose a project first.".into()));
    }
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    found.map(|_| ()).ok_or_else(missing_workspace)
}

pub(crate) fn char_len(text: &str) -> usize {
    text.chars().count()
}

pub(crate) fn check_title(title: &str) -> Result<()> {
    if char_len(title) > MAX_TITLE {
        return Err(AppError::Invalid("This title is too long to save.".into()));
    }
    Ok(())
}

fn check_body(body: &str) -> Result<()> {
    if char_len(body) > MAX_BODY {
        return Err(AppError::Invalid("This note is too long to save.".into()));
    }
    Ok(())
}

pub(crate) fn check_cover(cover: Cover<'_>) -> Result<()> {
    if !COVER_COLORS.contains(&cover.color) {
        return Err(AppError::Invalid(
            "Choose a cover colour from the list.".into(),
        ));
    }
    if !COVER_SYMBOLS.contains(&cover.symbol) {
        return Err(AppError::Invalid(
            "Choose a cover symbol from the list.".into(),
        ));
    }
    if !COVER_TEXTURES.contains(&cover.texture) {
        return Err(AppError::Invalid(
            "Choose cloth or paper for the cover.".into(),
        ));
    }
    Ok(())
}

fn clean_page_source(source: PageSource) -> Result<PageSource> {
    if !valid_source_id(&source.id) {
        return Err(AppError::Invalid(
            "That source cannot be saved with a note.".into(),
        ));
    }
    Ok(PageSource {
        url: clean_kept_url(&source.url)?,
        title: source.title.chars().take(MAX_SOURCE_TITLE).collect(),
        captured_at: source.captured_at,
        id: source.id,
        excerpt: source
            .excerpt
            .map(|excerpt| excerpt.chars().take(MAX_EXCERPT).collect()),
    })
}

fn clean_sources(sources: Vec<PageSource>) -> Result<Vec<PageSource>> {
    if sources.len() > MAX_SOURCES {
        return Err(AppError::Invalid(
            "This page already has as many sources as it can hold.".into(),
        ));
    }
    let mut seen = HashSet::new();
    let mut cleaned = Vec::with_capacity(sources.len());
    for source in sources {
        let source = clean_page_source(source)?;
        if !seen.insert(source.id.clone()) {
            return Err(AppError::Invalid(
                "Each source on a page needs its own id.".into(),
            ));
        }
        cleaned.push(source);
    }
    Ok(cleaned)
}

fn read_notebook(row: &rusqlite::Row<'_>) -> rusqlite::Result<Notebook> {
    Ok(Notebook {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        title: row.get(2)?,
        color: row.get(3)?,
        symbol: row.get(4)?,
        texture: row.get(5)?,
        picture: row.get(6)?,
        pages: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        favorite: row.get(10)?,
        fields: serde_json::from_str(&row.get::<_, String>(11)?).unwrap_or_default(),
        arrangement: object(&row.get::<_, String>(12)?),
        daily: row.get(13)?,
        pinned: row.get(14)?,
        archived: row.get(15)?,
        position: row.get(16)?,
        sources: row.get(17)?,
        research_count: row.get(18)?,
        hidden_from_ai: row.get(19)?,
    })
}

const NOTEBOOK_SELECT: &str =
    "SELECT n.id, n.workspace_id, n.title, n.color, n.symbol, n.texture, n.picture,
        (SELECT COUNT(*) FROM notes p WHERE p.notebook_id = n.id AND p.deleted_at IS NULL),
        n.created_at, n.updated_at, n.favorite, n.fields, n.arrangement, n.daily,
        n.pinned, n.archived_at IS NOT NULL, n.position,
        (SELECT COUNT(*) FROM research_sources rs
          JOIN research r ON r.id = rs.research_id
          WHERE r.notebook_id = n.id AND r.deleted_at IS NULL AND rs.deleted_at IS NULL)
        + (SELECT COUNT(DISTINCT ns.url) FROM note_sources ns
          JOIN notes p ON p.id = ns.note_id
          WHERE p.notebook_id = n.id AND p.deleted_at IS NULL
            AND ns.url NOT LIKE 'nagi:source/%'
            AND NOT EXISTS (
              SELECT 1 FROM research_sources rs
              JOIN research r ON r.id = rs.research_id
              WHERE r.notebook_id = n.id AND r.deleted_at IS NULL AND rs.deleted_at IS NULL
                AND rs.url = ns.url
            )),
        (SELECT COUNT(*) FROM research r
          WHERE r.notebook_id = n.id AND r.deleted_at IS NULL),
        n.hidden_from_ai
     FROM notebooks n";

pub(crate) fn load_notebook(
    conn: &Connection,
    workspace_id: &str,
    id: &str,
    deleted: bool,
) -> Result<Notebook> {
    let sql = if deleted {
        format!("{NOTEBOOK_SELECT} WHERE n.id = ?1 AND n.workspace_id = ?2 AND n.deleted_at IS NOT NULL")
    } else {
        format!(
            "{NOTEBOOK_SELECT} WHERE n.id = ?1 AND n.workspace_id = ?2 AND n.deleted_at IS NULL"
        )
    };
    conn.query_row(&sql, params![id, workspace_id], read_notebook)
        .optional()?
        .ok_or_else(missing_notebook)
}

fn load_sources(conn: &Connection, note_id: &str) -> Result<Vec<PageSource>> {
    let mut stmt = conn.prepare(
        "SELECT id, url, title, captured_at, excerpt FROM note_sources
         WHERE note_id = ?1 ORDER BY position, id",
    )?;
    let sources = stmt
        .query_map([note_id], |row| {
            Ok(PageSource {
                id: row.get(0)?,
                url: row.get(1)?,
                title: row.get(2)?,
                captured_at: row.get(3)?,
                excerpt: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(sources)
}

fn read_note_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        notebook_id: row.get(2)?,
        title: row.get(3)?,
        body: row.get(4)?,
        sources: Vec::new(),
        position: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

const NOTE_COLUMNS: &str =
    "n.id, n.workspace_id, n.notebook_id, n.title, n.body, n.position, n.created_at, n.updated_at";

fn attach_sources(conn: &Connection, mut note: Note) -> Result<Note> {
    note.sources = load_sources(conn, &note.id)?;
    Ok(note)
}

fn load_note(conn: &Connection, workspace_id: &str, id: &str, deleted: bool) -> Result<Note> {
    let sql = if deleted {
        format!(
            "SELECT {NOTE_COLUMNS} FROM notes n
             JOIN notebooks b ON b.id = n.notebook_id
             WHERE n.id = ?1 AND n.workspace_id = ?2 AND n.deleted_at IS NOT NULL"
        )
    } else {
        format!(
            "SELECT {NOTE_COLUMNS} FROM notes n
             JOIN notebooks b ON b.id = n.notebook_id
             WHERE n.id = ?1 AND n.workspace_id = ?2 AND n.deleted_at IS NULL
               AND b.deleted_at IS NULL"
        )
    };
    let note = conn
        .query_row(&sql, params![id, workspace_id], read_note_row)
        .optional()?
        .ok_or_else(missing_note)?;
    attach_sources(conn, note)
}

fn load_sources_for_live_notes(
    conn: &Connection,
    workspace_id: &str,
    notebook_id: Option<&str>,
) -> Result<std::collections::HashMap<String, Vec<PageSource>>> {
    let mut by_note: std::collections::HashMap<String, Vec<PageSource>> =
        std::collections::HashMap::new();
    let mut collect = |row: &rusqlite::Row<'_>| -> rusqlite::Result<(String, PageSource)> {
        Ok((
            row.get(0)?,
            PageSource {
                id: row.get(1)?,
                url: row.get(2)?,
                title: row.get(3)?,
                captured_at: row.get(4)?,
                excerpt: row.get(5)?,
            },
        ))
    };
    let pairs = if let Some(notebook_id) = notebook_id {
        let mut stmt = conn.prepare(
            "SELECT s.note_id, s.id, s.url, s.title, s.captured_at, s.excerpt
             FROM note_sources s
             JOIN notes n ON n.id = s.note_id
             JOIN notebooks b ON b.id = n.notebook_id
             WHERE n.workspace_id = ?1 AND n.notebook_id = ?2
               AND n.deleted_at IS NULL AND b.deleted_at IS NULL
             ORDER BY s.note_id, s.position, s.id",
        )?;
        let out = stmt
            .query_map(params![workspace_id, notebook_id], &mut collect)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out
    } else {
        let mut stmt = conn.prepare(
            "SELECT s.note_id, s.id, s.url, s.title, s.captured_at, s.excerpt
             FROM note_sources s
             JOIN notes n ON n.id = s.note_id
             JOIN notebooks b ON b.id = n.notebook_id
             WHERE n.workspace_id = ?1
               AND n.deleted_at IS NULL AND b.deleted_at IS NULL
             ORDER BY s.note_id, s.position, s.id",
        )?;
        let out = stmt
            .query_map([workspace_id], &mut collect)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out
    };
    for (note_id, source) in pairs {
        by_note.entry(note_id).or_default().push(source);
    }
    Ok(by_note)
}

fn load_live_notes(
    conn: &Connection,
    workspace_id: &str,
    notebook_id: Option<&str>,
) -> Result<Vec<Note>> {
    if let Some(notebook_id) = notebook_id {
        load_notebook(conn, workspace_id, notebook_id, false)?;
    }
    let (sql, order) = if notebook_id.is_some() {
        (
            format!(
                "SELECT {NOTE_COLUMNS} FROM notes n
                 JOIN notebooks b ON b.id = n.notebook_id
                 WHERE n.workspace_id = ?1 AND n.notebook_id = ?2
                   AND n.deleted_at IS NULL AND b.deleted_at IS NULL
                 ORDER BY n.position, n.id"
            ),
            true,
        )
    } else {
        (
            format!(
                "SELECT {NOTE_COLUMNS} FROM notes n
                 JOIN notebooks b ON b.id = n.notebook_id
                 WHERE n.workspace_id = ?1 AND n.deleted_at IS NULL AND b.deleted_at IS NULL
                 ORDER BY n.updated_at DESC, n.id DESC"
            ),
            false,
        )
    };
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = if order {
        stmt.query_map(params![workspace_id, notebook_id.unwrap()], read_note_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([workspace_id], read_note_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    if !rows.is_empty() {
        let mut sources = load_sources_for_live_notes(conn, workspace_id, notebook_id)?;
        for note in &mut rows {
            if let Some(list) = sources.remove(&note.id) {
                note.sources = list;
            }
        }
    }
    Ok(rows)
}

fn fold_search(text: &str) -> String {
    let lower = text.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut chars = lower.chars().peekable();
    while let Some(ch) = chars.next() {
        let mapped = match ch {
            'ı' => 'i',
            'ς' => 'σ',
            other => other,
        };
        if mapped == 'i' && chars.peek() == Some(&'\u{0307}') {
            chars.next();
            out.push('i');
            continue;
        }
        if let Some(&mark) = chars.peek() {
            if let Some(composed) = compose_latin(mapped, mark) {
                chars.next();
                out.push(composed);
                continue;
            }
        }
        out.push(mapped);
    }
    out
}

fn compose_latin(base: char, mark: char) -> Option<char> {
    Some(match (base, mark) {
        ('a', '\u{0301}') => 'á',
        ('e', '\u{0301}') => 'é',
        ('i', '\u{0301}') => 'í',
        ('o', '\u{0301}') => 'ó',
        ('u', '\u{0301}') => 'ú',
        ('y', '\u{0301}') => 'ý',
        ('a', '\u{0300}') => 'à',
        ('e', '\u{0300}') => 'è',
        ('i', '\u{0300}') => 'ì',
        ('o', '\u{0300}') => 'ò',
        ('u', '\u{0300}') => 'ù',
        ('a', '\u{0302}') => 'â',
        ('e', '\u{0302}') => 'ê',
        ('i', '\u{0302}') => 'î',
        ('o', '\u{0302}') => 'ô',
        ('u', '\u{0302}') => 'û',
        ('a', '\u{0308}') => 'ä',
        ('e', '\u{0308}') => 'ë',
        ('i', '\u{0308}') => 'ï',
        ('o', '\u{0308}') => 'ö',
        ('u', '\u{0308}') => 'ü',
        ('n', '\u{0303}') => 'ñ',
        ('c', '\u{0327}') => 'ç',
        _ => return None,
    })
}

fn contains_folded(haystack: &str, folded_needle: &str) -> bool {
    if folded_needle.is_empty() {
        return true;
    }
    if haystack.is_ascii() {
        if !folded_needle.is_ascii() {
            return false;
        }
        let nb = folded_needle.as_bytes();
        return haystack
            .as_bytes()
            .windows(nb.len())
            .any(|w| w.eq_ignore_ascii_case(nb));
    }
    fold_search(haystack).contains(folded_needle)
}

pub(crate) fn contains_unicode(haystack: &str, needle: &str) -> bool {
    contains_folded(haystack, &fold_search(needle))
}

fn note_matches_folded(note: &Note, folded_needle: &str) -> bool {
    contains_folded(&note.title, folded_needle)
        || contains_folded(&note.body, folded_needle)
        || note.sources.iter().any(|source| {
            contains_folded(&source.title, folded_needle)
                || source
                    .excerpt
                    .as_deref()
                    .is_some_and(|excerpt| contains_folded(excerpt, folded_needle))
        })
}

/// Builds an escaped FTS5 trigram query from maximal ASCII runs (>= 3 chars) in `folded_needle`.
/// Because `notes_fts` and `note_sources_fts` fold Turkish `ı`/`İ` to `i` and FTS5 trigram
/// folds ASCII case, every matching note is guaranteed to contain every returned run.
fn fts_trigram_query(folded_needle: &str) -> Option<String> {
    let mut parts = Vec::new();
    let mut run = String::new();
    let push_run = |run: &mut String, parts: &mut Vec<String>| {
        if run.len() >= 3 {
            parts.push(format!("\"{}\"", run.replace('"', "\"\"")));
        }
        run.clear();
    };
    for ch in folded_needle.chars() {
        if ch.is_ascii() {
            run.push(ch);
        } else {
            push_run(&mut run, &mut parts);
        }
    }
    push_run(&mut run, &mut parts);
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

fn load_fts_candidates(
    conn: &Connection,
    workspace_id: &str,
    notebook_id: Option<&str>,
    fts_query: &str,
) -> Result<Vec<Note>> {
    if let Some(notebook_id) = notebook_id {
        load_notebook(conn, workspace_id, notebook_id, false)?;
    }
    let order = if notebook_id.is_some() {
        "n.position, n.id"
    } else {
        "n.updated_at DESC, n.id DESC"
    };
    let sql = format!(
        "SELECT {NOTE_COLUMNS} FROM notes n
         JOIN notebooks b ON b.id = n.notebook_id
         WHERE n.workspace_id = ?1
           AND (?2 IS NULL OR n.notebook_id = ?2)
           AND n.deleted_at IS NULL AND b.deleted_at IS NULL
           AND (
             n.rowid IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?3)
             OR n.id IN (
               SELECT s.note_id FROM note_sources_fts sf
               JOIN note_sources s ON s.rowid = sf.rowid
               WHERE note_sources_fts MATCH ?3
             )
           )
         ORDER BY {order}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt
        .query_map(params![workspace_id, notebook_id, fts_query], read_note_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for note in &mut rows {
        note.sources = load_sources(conn, &note.id)?;
    }
    Ok(rows)
}

fn touch_notebook(conn: &Connection, notebook_id: &str, now: i64) -> Result<()> {
    conn.execute(
        "UPDATE notebooks SET updated_at = ?1 WHERE id = ?2",
        params![now, notebook_id],
    )?;
    Ok(())
}

fn live_ids(conn: &Connection, notebook_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM notes WHERE notebook_id = ?1 AND deleted_at IS NULL
         ORDER BY position, id",
    )?;
    let ids = stmt
        .query_map([notebook_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

fn write_positions(conn: &Connection, ids: &[String]) -> Result<()> {
    for (position, id) in ids.iter().enumerate() {
        conn.execute(
            "UPDATE notes SET position = ?1 WHERE id = ?2",
            params![position as i64, id],
        )?;
    }
    Ok(())
}

fn compact_positions(conn: &Connection, notebook_id: &str) -> Result<()> {
    write_positions(conn, &live_ids(conn, notebook_id)?)
}

fn insert_sources(
    conn: &Connection,
    note_id: &str,
    sources: &[PageSource],
    start: i64,
) -> Result<()> {
    for (offset, source) in sources.iter().enumerate() {
        conn.execute(
            "INSERT INTO note_sources (note_id, id, url, title, captured_at, excerpt, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                note_id,
                source.id,
                source.url,
                source.title,
                source.captured_at,
                source.excerpt,
                start + offset as i64,
            ],
        )?;
    }
    Ok(())
}

fn last_changed_notebook(conn: &Connection, workspace_id: &str) -> Result<Option<String>> {
    conn.query_row(
        "SELECT id FROM notebooks
         WHERE workspace_id = ?1 AND deleted_at IS NULL AND sticky = 0
         ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 1",
        [workspace_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(Into::into)
}

pub(crate) fn insert_notebook(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    cover: Cover<'_>,
    now: i64,
) -> Result<Notebook> {
    let notebook = Notebook {
        id: new_id(),
        workspace_id: workspace_id.to_string(),
        title: title.to_string(),
        color: cover.color.to_string(),
        symbol: cover.symbol.to_string(),
        texture: cover.texture.to_string(),
        picture: None,
        pages: 0,
        favorite: false,
        pinned: false,
        archived: false,
        position: None,
        sources: 0,
        research_count: 0,
        created_at: now,
        updated_at: now,
        fields: Vec::new(),
        arrangement: serde_json::json!({}),
        daily: false,
        hidden_from_ai: false,
    };
    conn.execute(
        "INSERT INTO notebooks (id, workspace_id, title, color, symbol, texture, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![
            notebook.id,
            notebook.workspace_id,
            notebook.title,
            notebook.color,
            notebook.symbol,
            notebook.texture,
            now,
        ],
    )?;
    Ok(notebook)
}

fn resolve_notebook(
    conn: &Connection,
    workspace_id: &str,
    notebook_id: Option<&str>,
    now: i64,
) -> Result<String> {
    if let Some(id) = notebook_id {
        load_notebook(conn, workspace_id, id, false)?;
        return Ok(id.to_string());
    }
    if let Some(id) = last_changed_notebook(conn, workspace_id)? {
        return Ok(id);
    }
    Ok(insert_notebook(
        conn,
        workspace_id,
        "Notes",
        Cover::cloth("sand", "book"),
        now,
    )?
    .id)
}

/// All but the one for sticky notes, which has a place of its own.
pub fn notebook_list_all(store: &Store, workspace_id: &str) -> Result<Vec<Notebook>> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let mut stmt = conn.prepare(&format!(
        "{NOTEBOOK_SELECT}
         WHERE n.workspace_id = ?1 AND n.deleted_at IS NULL AND n.sticky = 0
         ORDER BY n.archived_at IS NOT NULL, n.pinned DESC,
                  n.position IS NULL, n.position ASC, n.updated_at DESC, n.id DESC"
    ))?;
    let notebooks = stmt
        .query_map([workspace_id], read_notebook)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(notebooks)
}

pub fn notebook_create_one(
    store: &Store,
    workspace_id: &str,
    title: &str,
    cover: Cover<'_>,
) -> Result<Notebook> {
    check_title(title)?;
    check_cover(cover)?;
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    insert_notebook(&conn, workspace_id, title, cover, now_ms())
}

pub fn notebook_update_one(
    store: &Store,
    workspace_id: &str,
    id: &str,
    title: &str,
    cover: Cover<'_>,
) -> Result<Notebook> {
    check_title(title)?;
    check_cover(cover)?;
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notebooks SET title = ?1, color = ?2, symbol = ?3, texture = ?4, updated_at = ?5
         WHERE id = ?6 AND workspace_id = ?7 AND deleted_at IS NULL",
        params![
            title,
            cover.color,
            cover.symbol,
            cover.texture,
            now_ms(),
            id,
            workspace_id
        ],
    )?;
    load_notebook(&conn, workspace_id, id, false)
}

fn deletion_stamp(conn: &Connection, notebook_id: &str) -> Result<i64> {
    let now = now_ms();
    let latest: Option<i64> = conn.query_row(
        "SELECT MAX(deleted_at) FROM notes WHERE notebook_id = ?1",
        [notebook_id],
        |row| row.get(0),
    )?;
    Ok(now.max(latest.unwrap_or(0) + 1))
}

pub fn notebook_delete_one(store: &Store, workspace_id: &str, id: &str) -> Result<()> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, false)?;
    let tx = conn.transaction()?;
    let stamp = deletion_stamp(&tx, id)?;
    tx.execute(
        "UPDATE notebooks SET deleted_at = ?1, updated_at = ?1
         WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NULL",
        params![stamp, id, workspace_id],
    )?;
    tx.execute(
        "UPDATE notes SET deleted_at = ?1
         WHERE notebook_id = ?2 AND workspace_id = ?3 AND deleted_at IS NULL",
        params![stamp, id, workspace_id],
    )?;
    tx.commit()?;
    Ok(())
}

fn restore_notebook_tx(tx: &Transaction<'_>, workspace_id: &str, id: &str) -> Result<()> {
    let stamp: i64 = tx
        .query_row(
            "SELECT deleted_at FROM notebooks
             WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NOT NULL",
            params![id, workspace_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(missing_notebook)?;
    let now = now_ms();
    tx.execute(
        "UPDATE notebooks SET deleted_at = NULL, updated_at = ?1
         WHERE id = ?2 AND workspace_id = ?3",
        params![now, id, workspace_id],
    )?;
    tx.execute(
        "UPDATE notes SET deleted_at = NULL
         WHERE notebook_id = ?1 AND workspace_id = ?2 AND deleted_at = ?3",
        params![id, workspace_id, stamp],
    )?;
    compact_positions(tx, id)?;
    Ok(())
}

pub fn notebook_restore_one(store: &Store, workspace_id: &str, id: &str) -> Result<Notebook> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, true)?;
    let tx = conn.transaction()?;
    restore_notebook_tx(&tx, workspace_id, id)?;
    tx.commit()?;
    load_notebook(&conn, workspace_id, id, false)
}

pub fn list(store: &Store, workspace_id: &str, notebook_id: Option<&str>) -> Result<Vec<Note>> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_live_notes(&conn, workspace_id, notebook_id)
}

pub fn search(
    store: &Store,
    workspace_id: &str,
    notebook_id: Option<&str>,
    query: &str,
) -> Result<Vec<Note>> {
    if char_len(query) > MAX_QUERY {
        return Err(AppError::Invalid("That search is too long.".into()));
    }
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return list(store, workspace_id, notebook_id);
    }
    let folded_needle = fold_search(trimmed);
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let candidates = if let Some(fts) = fts_trigram_query(&folded_needle) {
        load_fts_candidates(&conn, workspace_id, notebook_id, &fts)?
    } else {
        load_live_notes(&conn, workspace_id, notebook_id)?
    };
    Ok(candidates
        .into_iter()
        .filter(|note| note_matches_folded(note, &folded_needle))
        .collect())
}

pub fn create(
    store: &Store,
    workspace_id: &str,
    notebook_id: Option<&str>,
    title: &str,
    body: &str,
    sources: Vec<PageSource>,
) -> Result<Note> {
    check_title(title)?;
    check_body(body)?;
    let sources = clean_sources(sources)?;
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let now = now_ms();
    let tx = conn.transaction()?;
    let notebook_id = resolve_notebook(&tx, workspace_id, notebook_id, now)?;
    let position = live_ids(&tx, &notebook_id)?.len() as i64;
    let note = Note {
        id: new_id(),
        workspace_id: workspace_id.to_string(),
        notebook_id: notebook_id.clone(),
        title: title.to_string(),
        body: body.to_string(),
        sources: sources.clone(),
        position,
        created_at: now,
        updated_at: now,
    };
    tx.execute(
        "INSERT INTO notes (
            id, workspace_id, notebook_id, title, body, position, created_at, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)",
        params![
            note.id,
            note.workspace_id,
            note.notebook_id,
            note.title,
            note.body,
            note.position,
            note.created_at,
            note.updated_at,
        ],
    )?;
    insert_sources(&tx, &note.id, &sources, 0)?;
    touch_notebook(&tx, &notebook_id, now)?;
    tx.commit()?;
    Ok(note)
}

fn same_source_retry(existing: &PageSource, incoming: &PageSource) -> bool {
    existing.url == incoming.url && existing.excerpt == incoming.excerpt
}

pub fn update(
    store: &Store,
    workspace_id: &str,
    id: &str,
    title: &str,
    body: &str,
    add_sources: Vec<PageSource>,
) -> Result<Note> {
    check_title(title)?;
    check_body(body)?;
    let add_sources = clean_sources(add_sources)?;
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let mut note = load_note(&tx, workspace_id, id, false)?;
    let mut next_position = note.sources.len() as i64;
    for incoming in add_sources {
        if let Some(existing) = note.sources.iter().find(|source| source.id == incoming.id) {
            if same_source_retry(existing, &incoming) {
                continue;
            }
            return Err(AppError::Invalid(
                "That source is already on this page with different text.".into(),
            ));
        }
        if note.sources.len() >= MAX_SOURCES {
            return Err(AppError::Invalid(
                "This page already has as many sources as it can hold.".into(),
            ));
        }
        insert_sources(&tx, id, std::slice::from_ref(&incoming), next_position)?;
        next_position += 1;
        note.sources.push(incoming);
    }
    let now = now_ms();
    tx.execute(
        "UPDATE notes SET title = ?1, body = ?2, updated_at = ?3
         WHERE id = ?4 AND workspace_id = ?5 AND deleted_at IS NULL",
        params![title, body, now, id, workspace_id],
    )?;
    touch_notebook(&tx, &note.notebook_id, now)?;
    tx.commit()?;
    note.title = title.to_string();
    note.body = body.to_string();
    note.updated_at = now;
    Ok(note)
}

pub fn remove_source(store: &Store, workspace_id: &str, id: &str, source_id: &str) -> Result<Note> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let note = load_note(&tx, workspace_id, id, false)?;
    let changed = tx.execute(
        "DELETE FROM note_sources WHERE note_id = ?1 AND id = ?2",
        params![id, source_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(
            "That source is not on this page.".into(),
        ));
    }
    let remaining = load_sources(&tx, id)?;
    for (position, source) in remaining.iter().enumerate() {
        tx.execute(
            "UPDATE note_sources SET position = ?1 WHERE note_id = ?2 AND id = ?3",
            params![position as i64, id, source.id],
        )?;
    }
    let now = now_ms();
    tx.execute(
        "UPDATE notes SET updated_at = ?1 WHERE id = ?2 AND workspace_id = ?3",
        params![now, id, workspace_id],
    )?;
    touch_notebook(&tx, &note.notebook_id, now)?;
    tx.commit()?;
    load_note(&conn, workspace_id, id, false)
}

pub fn move_note(
    store: &Store,
    workspace_id: &str,
    id: &str,
    notebook_id: &str,
    position: Option<i64>,
) -> Result<Note> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let note = load_note(&tx, workspace_id, id, false)?;
    load_notebook(&tx, workspace_id, notebook_id, false)?;
    let mut source_ids = live_ids(&tx, &note.notebook_id)?;
    source_ids.retain(|live| live != id);
    write_positions(&tx, &source_ids)?;

    let mut target_ids = if note.notebook_id == notebook_id {
        source_ids
    } else {
        live_ids(&tx, notebook_id)?
    };
    let index = match position {
        Some(position) if position >= 0 => (position as usize).min(target_ids.len()),
        _ => target_ids.len(),
    };
    target_ids.insert(index, id.to_string());
    tx.execute(
        "UPDATE notes SET notebook_id = ?1, position = ?2
         WHERE id = ?3 AND workspace_id = ?4",
        params![notebook_id, index as i64, id, workspace_id],
    )?;
    write_positions(&tx, &target_ids)?;
    let now = now_ms();
    touch_notebook(&tx, &note.notebook_id, now)?;
    if note.notebook_id != notebook_id {
        touch_notebook(&tx, notebook_id, now)?;
    }
    tx.commit()?;
    load_note(&conn, workspace_id, id, false)
}

pub fn delete(store: &Store, workspace_id: &str, id: &str) -> Result<()> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let note = load_note(&tx, workspace_id, id, false)?;
    let changed = tx.execute(
        "UPDATE notes SET deleted_at = ?1
         WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NULL",
        params![now_ms(), id, workspace_id],
    )?;
    if changed == 0 {
        return Err(missing_note());
    }
    compact_positions(&tx, &note.notebook_id)?;
    touch_notebook(&tx, &note.notebook_id, now_ms())?;
    tx.commit()?;
    Ok(())
}

pub fn restore(store: &Store, workspace_id: &str, id: &str) -> Result<Note> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let note = load_note(&tx, workspace_id, id, true)?;
    let notebook_deleted: Option<i64> = tx.query_row(
        "SELECT deleted_at FROM notebooks WHERE id = ?1 AND workspace_id = ?2",
        params![note.notebook_id, workspace_id],
        |row| row.get(0),
    )?;
    if notebook_deleted.is_some() {
        restore_notebook_tx(&tx, workspace_id, &note.notebook_id)?;
    }
    let still_deleted: Option<i64> = tx
        .query_row(
            "SELECT deleted_at FROM notes WHERE id = ?1 AND workspace_id = ?2",
            params![id, workspace_id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    if still_deleted.is_some() {
        let now = now_ms();
        tx.execute(
            "UPDATE notes SET deleted_at = NULL, updated_at = ?1
             WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NOT NULL",
            params![now, id, workspace_id],
        )?;
        let mut ids = live_ids(&tx, &note.notebook_id)?;
        if !ids.iter().any(|live| live == id) {
            ids.push(id.to_string());
        }
        write_positions(&tx, &ids)?;
        touch_notebook(&tx, &note.notebook_id, now)?;
    }
    tx.commit()?;
    load_note(&conn, workspace_id, id, false)
}

fn reserved_stem(stem: &str) -> bool {
    let head = stem.split('.').next().unwrap_or(stem).trim_end_matches(' ');
    RESERVED_STEMS
        .iter()
        .any(|name| head.eq_ignore_ascii_case(name))
}

fn sanitize_filename(title: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            if !out.ends_with('-') {
                out.push('-');
            }
        } else {
            out.push(ch);
        }
    }
    let mut stem = out.trim().trim_end_matches(['.', ' ']).to_string();
    if char_len(&stem) > MAX_FILENAME {
        stem = stem.chars().take(MAX_FILENAME).collect();
        stem = stem.trim_end_matches(['.', ' ']).to_string();
    }
    if stem.is_empty() {
        stem = "Untitled".into();
    }
    if reserved_stem(&stem) {
        let prefix = "Note ";
        let limit = MAX_FILENAME.saturating_sub(prefix.len());
        let clipped: String = stem.chars().take(limit).collect();
        stem = format!("{prefix}{}", clipped.trim_end_matches(['.', ' ']));
    }
    stem
}

fn unique_path(dir: &Path, stem: &str, used: &mut HashSet<String>) -> PathBuf {
    let mut n = 1;
    loop {
        let name = if n == 1 {
            format!("{stem}.md")
        } else {
            format!("{stem} ({n}).md")
        };
        let key = name.to_lowercase();
        let path = dir.join(&name);
        if !used.contains(&key) && !path.exists() {
            used.insert(key);
            return path;
        }
        n += 1;
    }
}

fn unique_dir(dir: &Path, stem: &str, used: &mut HashSet<String>) -> PathBuf {
    let mut n = 1;
    loop {
        let name = if n == 1 {
            stem.to_string()
        } else {
            format!("{stem} ({n})")
        };
        let key = name.to_lowercase();
        let path = dir.join(&name);
        if !used.contains(&key) && !path.exists() {
            used.insert(key);
            return path;
        }
        n += 1;
    }
}

fn format_utc(ms: i64) -> String {
    let (y, m, d, hour, min, sec) = civil_utc(ms);
    format!("{y:04}-{m:02}-{d:02} {hour:02}:{min:02}:{sec:02} UTC")
}

fn format_utc_date(ms: i64) -> String {
    let (y, m, d, _, _, _) = civil_utc(ms);
    format!("{y:04}-{m:02}-{d:02}")
}

fn civil_utc(ms: i64) -> (i64, u32, u32, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400) as u32;
    let hour = tod / 3600;
    let min = (tod % 3600) / 60;
    let sec = tod % 60;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d, hour, min, sec)
}

fn write_new_file(path: &Path, contents: &str) -> Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()?;
    Ok(())
}

fn slash_path(path: &Path, root: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub fn export(
    store: &Store,
    workspace_id: &str,
    notebook_id: Option<&str>,
    directory: &str,
    sources: ExportSources,
) -> Result<usize> {
    let notes = list(store, workspace_id, notebook_id)?;
    if notes.len() > MAX_NOTES_EXPORT {
        return Err(AppError::Invalid(
            "There are too many notes to export at once.".into(),
        ));
    }
    let dir = PathBuf::from(directory);
    if !dir.is_absolute() {
        return Err(AppError::Invalid(
            "Choose a folder with the folder picker.".into(),
        ));
    }
    let meta = fs::metadata(&dir)
        .map_err(|_| AppError::NotFound("That folder is missing or cannot be opened.".into()))?;
    if !meta.is_dir() {
        return Err(AppError::Invalid("Choose a folder to export into.".into()));
    }

    let notebooks = if notebook_id.is_none() {
        notebook_list_all(store, workspace_id)?
    } else {
        Vec::new()
    };
    let notebook_titles: HashMap<String, String> = notebooks
        .into_iter()
        .map(|notebook| (notebook.id, notebook.title))
        .collect();

    let mut folder_used = HashSet::new();
    let mut folder_of: HashMap<String, PathBuf> = HashMap::new();
    if notebook_id.is_none() {
        let mut seen = HashSet::new();
        for note in &notes {
            if seen.insert(note.notebook_id.clone()) {
                let title = notebook_titles
                    .get(&note.notebook_id)
                    .map(String::as_str)
                    .unwrap_or("Notes");
                let folder = unique_dir(&dir, &sanitize_filename(title), &mut folder_used);
                fs::create_dir_all(&folder)?;
                folder_of.insert(note.notebook_id.clone(), folder);
            }
        }
    }

    let mut used_by_folder: HashMap<PathBuf, HashSet<String>> = HashMap::new();
    let mut planned: Vec<(Note, PathBuf)> = Vec::new();
    for note in notes {
        let folder = folder_of
            .get(&note.notebook_id)
            .cloned()
            .unwrap_or_else(|| dir.clone());
        let used = used_by_folder.entry(folder.clone()).or_default();
        let path = unique_path(&folder, &sanitize_filename(&note.title), used);
        planned.push((note, path));
    }

    let pages: HashMap<String, Exported> = planned
        .iter()
        .map(|(note, path)| {
            let page = Exported {
                title: note.title.clone(),
                path: slash_path(path, &dir),
            };
            (note.id.clone(), page)
        })
        .collect();

    let values = front_matter(&store.conn(), workspace_id)?;
    let mut written = 0;
    for (note, path) in planned {
        let self_path = slash_path(&path, &dir);
        let text = export_markdown(&note, &pages, &self_path, sources);
        let front = values.get(&note.id).map_or("", String::as_str);
        write_new_file(&path, &format!("{front}{text}"))?;
        written += 1;
    }
    Ok(written)
}

#[tauri::command(async)]
pub fn notebook_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<Notebook>> {
    notebook_list_all(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn notebook_create(
    store: State<'_, Store>,
    workspace_id: String,
    title: String,
    color: String,
    symbol: String,
    texture: String,
) -> Result<Notebook> {
    let cover = Cover {
        color: &color,
        symbol: &symbol,
        texture: &texture,
    };
    notebook_create_one(&store, &workspace_id, &title, cover)
}

#[tauri::command(async)]
pub fn notebook_update(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    title: String,
    color: String,
    symbol: String,
    texture: String,
) -> Result<Notebook> {
    let cover = Cover {
        color: &color,
        symbol: &symbol,
        texture: &texture,
    };
    notebook_update_one(&store, &workspace_id, &id, &title, cover)
}

#[tauri::command(async)]
pub fn notebook_delete(store: State<'_, Store>, workspace_id: String, id: String) -> Result<()> {
    notebook_delete_one(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn notebook_restore(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Notebook> {
    notebook_restore_one(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn note_list(
    store: State<'_, Store>,
    workspace_id: String,
    notebook_id: Option<String>,
) -> Result<Vec<Note>> {
    list(&store, &workspace_id, notebook_id.as_deref())
}

#[tauri::command(async)]
pub fn note_search(
    store: State<'_, Store>,
    workspace_id: String,
    notebook_id: Option<String>,
    query: String,
) -> Result<Vec<Note>> {
    search(&store, &workspace_id, notebook_id.as_deref(), &query)
}

#[tauri::command(async)]
pub fn note_create(
    store: State<'_, Store>,
    workspace_id: String,
    notebook_id: Option<String>,
    title: String,
    body: String,
    sources: Vec<PageSource>,
) -> Result<Note> {
    create(
        &store,
        &workspace_id,
        notebook_id.as_deref(),
        &title,
        &body,
        sources,
    )
}

#[tauri::command(async)]
pub fn note_update(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    title: String,
    body: String,
    add_sources: Vec<PageSource>,
) -> Result<Note> {
    update(&store, &workspace_id, &id, &title, &body, add_sources)
}

#[tauri::command(async)]
pub fn note_remove_source(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    source_id: String,
) -> Result<Note> {
    remove_source(&store, &workspace_id, &id, &source_id)
}

#[tauri::command(async)]
pub fn note_move(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    notebook_id: String,
    position: Option<i64>,
) -> Result<Note> {
    move_note(&store, &workspace_id, &id, &notebook_id, position)
}

#[tauri::command(async)]
pub fn note_delete(store: State<'_, Store>, workspace_id: String, id: String) -> Result<()> {
    delete(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn note_restore(store: State<'_, Store>, workspace_id: String, id: String) -> Result<Note> {
    restore(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn note_export(
    store: State<'_, Store>,
    workspace_id: String,
    notebook_id: Option<String>,
    directory: String,
    sources: ExportSources,
) -> Result<usize> {
    export(
        &store,
        &workspace_id,
        notebook_id.as_deref(),
        &directory,
        sources,
    )
}

#[cfg(test)]
mod hard_tests;
#[cfg(test)]
mod linked_tests;
#[cfg(test)]
mod tests;

#[cfg(test)]
mod fts_tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn fts5_search_escapes_syntax_syncs_triggers_and_stays_under_30ms_at_500_pages() {
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES ('w', 'Bench', NULL, 0, 1, 1)",
                [],
            )
            .unwrap();
        let book =
            notebook_create_one(&store, "w", "Library", Cover::cloth("sand", "book")).unwrap();

        let filler = "The harbour timetable records high and low tides across every lunar cycle. "
            .repeat(40);
        let mut target_id = String::new();
        {
            let mut conn = store.conn();
            let tx = conn.transaction().unwrap();
            for i in 0..500i64 {
                let id = format!("note-{i:04}");
                let (title, body) = if i == 321 {
                    target_id = id.clone();
                    (
                        "Breakwater calibration".to_string(),
                        format!(
                            "{filler} Special marker: \"quartz-barometer\" 100% AND NOT * (exact)."
                        ),
                    )
                } else {
                    (format!("Field page {i}"), format!("{filler} Entry {i}."))
                };
                tx.execute(
                    "INSERT INTO notes (
                        id, workspace_id, notebook_id, title, body, position, created_at, updated_at, deleted_at
                     ) VALUES (?1, 'w', ?2, ?3, ?4, ?5, ?6, ?6, NULL)",
                    params![id, book.id, title, body, i, 1_000 + i],
                )
                .unwrap();
            }
            tx.commit().unwrap();
        }

        // Warm once, then verify performance and FTS5 escaping at 500 pages.
        let _ = search(&store, "w", None, "quartz-barometer").unwrap();

        for (query, expected_count) in [
            ("quartz-barometer", 1),
            ("QUARTZ-BAROMETER", 1),
            ("barometer", 1),
            ("\"quartz-barometer\" 100% AND NOT * (exact)", 1),
            ("title:breakwater OR NEAR(a b) \"unbalanced", 0),
        ] {
            let start = Instant::now();
            let found = search(&store, "w", None, query).unwrap();
            let elapsed = start.elapsed();
            assert_eq!(found.len(), expected_count, "query: {query:?}");
            assert!(
                elapsed.as_millis() < crate::store::within_ms(30),
                "note_search({query:?}) at 500 pages took {} ms (limit: 30 ms)",
                elapsed.as_millis()
            );
        }

        // Triggers must stay in sync on update and delete.
        update(
            &store,
            "w",
            &target_id,
            "Breakwater calibration",
            "Updated to brass-chronometer only.",
            vec![],
        )
        .unwrap();
        assert!(search(&store, "w", None, "quartz-barometer")
            .unwrap()
            .is_empty());
        assert_eq!(
            search(&store, "w", None, "brass-chronometer")
                .unwrap()
                .len(),
            1
        );
        delete(&store, "w", &target_id).unwrap();
        assert!(search(&store, "w", None, "brass-chronometer")
            .unwrap()
            .is_empty());
    }
}
