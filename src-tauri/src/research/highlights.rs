//! Marked passages of a kept text. A place is a block and an offset in it,
//! counted in UTF-16 units. The words come from the kept text, not from the caller.
use super::{sources::load_blocks, *};
use crate::{
    browser::PageBlock,
    notes,
    store::{new_id, now_ms, Store},
};
use rusqlite::Row;
use serde::{Deserialize, Serialize};
use tauri::State;

const COLORS: &[&str] = &["amber", "green", "rose", "violet"];
const MAX_NOTE: usize = 5_000;
const MAX_TEXT: usize = 20_000;
/// How much of the text around a passage tells it from the same words elsewhere.
const AROUND: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
    pub id: String,
    pub source_id: String,
    /// None when the text was read again and no longer has these words.
    pub place: Option<Place>,
    pub color: String,
    pub note: String,
    pub text: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub block_id: String,
    pub start: usize,
    pub end_block_id: String,
    pub end: usize,
}

/// All blocks as one run of UTF-16 units with a line break between them, and
/// where each block starts in it.
struct Run<'a> {
    units: Vec<u16>,
    starts: Vec<(&'a str, usize)>,
}

impl<'a> Run<'a> {
    fn of(blocks: &'a [PageBlock]) -> Self {
        let mut units = Vec::new();
        let mut starts = Vec::with_capacity(blocks.len());
        for block in blocks {
            starts.push((block.id.as_str(), units.len()));
            units.extend(block.text.encode_utf16());
            units.push(u16::from(b'\n'));
        }
        Self { units, starts }
    }

    fn at(&self, block_id: &str, offset: usize) -> Option<usize> {
        let index = self.starts.iter().position(|(id, _)| *id == block_id)?;
        let start = self.starts[index].1;
        let next = self
            .starts
            .get(index + 1)
            .map_or(self.units.len(), |(_, start)| *start);
        // The line break after a block is not part of it.
        (start + offset < next).then_some(start + offset)
    }

    fn text(&self, place: &Place) -> Option<String> {
        let from = self.at(&place.block_id, place.start)?;
        let to = self.at(&place.end_block_id, place.end)?;
        // Fails when an end is inside a character that takes two units.
        String::from_utf16(self.units.get(from..to)?).ok()
    }

    /// What stands right before and after a place.
    fn around(&self, place: &Place) -> Option<(&[u16], &[u16])> {
        let from = self.at(&place.block_id, place.start)?;
        let to = self.at(&place.end_block_id, place.end)?;
        Some((
            &self.units[from.saturating_sub(AROUND)..from],
            &self.units[to..(to + AROUND).min(self.units.len())],
        ))
    }

    /// Where these words are now: where most of what stood around them still does, and then as
    /// near as possible to where they were.
    fn find(&self, text: &str, (before, after): (&[u16], &[u16]), near: usize) -> Option<Place> {
        let wanted: Vec<u16> = text.encode_utf16().collect();
        if wanted.is_empty() {
            return None;
        }
        let from = self
            .units
            .windows(wanted.len())
            .enumerate()
            .filter(|(_, units)| *units == wanted)
            .map(|(at, _)| at)
            .min_by_key(|at| {
                let earlier = self.units[..*at].iter().rev().zip(before.iter().rev());
                let later = self.units[at + wanted.len()..].iter().zip(after);
                let alike = earlier.take_while(|(a, b)| a == b).count()
                    + later.take_while(|(a, b)| a == b).count();
                (std::cmp::Reverse(alike), at.abs_diff(near))
            })?;
        let block = |at: usize| self.starts.iter().rfind(|(_, start)| *start <= at);
        let (block_id, start) = block(from)?;
        let last = from + wanted.len();
        let (end_block_id, end) = block(last - 1)?;
        Some(Place {
            block_id: (*block_id).into(),
            start: from - start,
            end_block_id: (*end_block_id).into(),
            end: last - end,
        })
    }
}

fn read_highlight(row: &Row<'_>) -> rusqlite::Result<Highlight> {
    let block_id: Option<String> = row.get(2)?;
    let end_block_id: Option<String> = row.get(4)?;
    let (start, end): (i64, i64) = (row.get(3)?, row.get(5)?);
    Ok(Highlight {
        id: row.get(0)?,
        source_id: row.get(1)?,
        place: block_id
            .zip(end_block_id)
            .map(|(block_id, end_block_id)| Place {
                block_id,
                start: start as usize,
                end_block_id,
                end: end as usize,
            }),
        color: row.get(6)?,
        note: row.get(7)?,
        text: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

const HIGHLIGHT_SELECT: &str = "SELECT h.id, h.source_id, h.block_id, h.start_at, h.end_block_id,
        h.end_at, h.color, h.note, h.text, h.created_at, h.updated_at
     FROM research_highlights h
     JOIN research_sources s ON s.id = h.source_id AND s.deleted_at IS NULL
     JOIN research r ON r.id = s.research_id AND r.deleted_at IS NULL";

fn load(conn: &Connection, workspace_id: &str, id: &str, deleted: bool) -> Result<Highlight> {
    conn.query_row(
        &format!(
            "{HIGHLIGHT_SELECT} WHERE h.id = ?1 AND r.workspace_id = ?2
               AND (h.deleted_at IS NOT NULL) = ?3"
        ),
        params![id, workspace_id, deleted],
        read_highlight,
    )
    .optional()?
    .ok_or_else(|| missing("highlight"))
}

fn check(color: &str, note: &str) -> Result<()> {
    if !COLORS.contains(&color) {
        return Err(AppError::Invalid(
            "Choose a highlight colour from the list.".into(),
        ));
    }
    if notes::char_len(note) > MAX_NOTE {
        return Err(AppError::Invalid("This note is too long to save.".into()));
    }
    Ok(())
}

pub fn highlights(store: &Store, workspace_id: &str, research_id: &str) -> Result<Vec<Highlight>> {
    let conn = store.conn();
    require_research(&conn, workspace_id, research_id)?;
    let mut all = conn.prepare(&format!(
        "{HIGHLIGHT_SELECT} WHERE r.id = ?1 AND h.deleted_at IS NULL ORDER BY h.created_at, h.rowid"
    ))?;
    let found = all
        .query_map([research_id], read_highlight)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn add_highlight(
    store: &Store,
    workspace_id: &str,
    source_id: &str,
    place: &Place,
    color: &str,
    note: &str,
) -> Result<Highlight> {
    check(color, note)?;
    let conn = store.conn();
    research_of(&conn, workspace_id, source_id)?;
    let blocks = load_blocks(&conn, source_id)?;
    let text = Run::of(&blocks)
        .text(place)
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| AppError::Invalid("Select some text of this source first.".into()))?;
    if notes::char_len(&text) > MAX_TEXT {
        return Err(AppError::Invalid(
            "That passage is too long to highlight.".into(),
        ));
    }
    let (id, now) = (new_id(), now_ms());
    conn.execute(
        "INSERT INTO research_highlights (id, source_id, block_id, start_at, end_block_id, end_at,
            color, note, text, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            id,
            source_id,
            place.block_id,
            place.start as i64,
            place.end_block_id,
            place.end as i64,
            color,
            note,
            text,
            now
        ],
    )?;
    load(&conn, workspace_id, &id, false)
}

pub fn update_highlight(
    store: &Store,
    workspace_id: &str,
    id: &str,
    color: &str,
    note: &str,
) -> Result<Highlight> {
    check(color, note)?;
    let conn = store.conn();
    load(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE research_highlights SET color = ?1, note = ?2, updated_at = ?3 WHERE id = ?4",
        params![color, note, now_ms(), id],
    )?;
    load(&conn, workspace_id, id, false)
}

pub fn delete_highlight(store: &Store, workspace_id: &str, id: &str) -> Result<()> {
    let conn = store.conn();
    load(&conn, workspace_id, id, false)?;
    mark_deleted(&conn, "research_highlights", id, Some(now_ms()))?;
    Ok(())
}

pub fn restore_highlight(store: &Store, workspace_id: &str, id: &str) -> Result<Highlight> {
    let conn = store.conn();
    load(&conn, workspace_id, id, true)?;
    mark_deleted(&conn, "research_highlights", id, None)?;
    load(&conn, workspace_id, id, false)
}

/// Finds every highlight of a source again in its new text. Deleted ones too,
/// because they can come back.
pub(super) fn reanchor(
    conn: &Connection,
    source_id: &str,
    before: &[PageBlock],
    blocks: &[PageBlock],
) -> Result<()> {
    let all: Vec<Highlight> = conn
        .prepare(
            "SELECT id, source_id, block_id, start_at, end_block_id, end_at, color, note, text,
                created_at, updated_at FROM research_highlights WHERE source_id = ?1",
        )?
        .query_map([source_id], read_highlight)?
        .collect::<rusqlite::Result<_>>()?;
    let (was, run) = (Run::of(before), Run::of(blocks));
    for highlight in all {
        let old = highlight.place.as_ref();
        let around = old.and_then(|place| was.around(place)).unwrap_or_default();
        let near = old
            .and_then(|place| {
                run.at(&place.block_id, place.start)
                    .or(run.at(&place.block_id, 0))
            })
            .unwrap_or(0);
        let place = run.find(&highlight.text, around, near);
        conn.execute(
            "UPDATE research_highlights
             SET block_id = ?1, start_at = ?2, end_block_id = ?3, end_at = ?4 WHERE id = ?5",
            params![
                place.as_ref().map(|p| &p.block_id),
                place.as_ref().map_or(0, |p| p.start as i64),
                place.as_ref().map(|p| &p.end_block_id),
                place.as_ref().map_or(0, |p| p.end as i64),
                highlight.id
            ],
        )?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn research_highlight_list(
    store: State<'_, Store>,
    workspace_id: String,
    research_id: String,
) -> Result<Vec<Highlight>> {
    highlights(&store, &workspace_id, &research_id)
}

#[tauri::command(async)]
pub fn research_highlight_add(
    store: State<'_, Store>,
    workspace_id: String,
    source_id: String,
    place: Place,
    color: String,
    note: String,
) -> Result<Highlight> {
    add_highlight(&store, &workspace_id, &source_id, &place, &color, &note)
}

#[tauri::command(async)]
pub fn research_highlight_update(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    color: String,
    note: String,
) -> Result<Highlight> {
    update_highlight(&store, &workspace_id, &id, &color, &note)
}

#[tauri::command(async)]
pub fn research_highlight_delete(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<()> {
    delete_highlight(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn research_highlight_restore(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Highlight> {
    restore_highlight(&store, &workspace_id, &id)
}
