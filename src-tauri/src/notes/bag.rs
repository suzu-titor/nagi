//! The Bag: pinning, ordering, archiving, and moving or copying notebooks between projects.
use super::{covers, load_notebook, require_workspace, Notebook, MAX_TITLE};
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::collections::HashMap;
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferMode {
    Move,
    Copy,
}

/// Pins or unpins a notebook in its project's bag without changing its edited time.
pub fn set_pinned(store: &Store, workspace_id: &str, id: &str, pinned: bool) -> Result<Notebook> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notebooks SET pinned = ?1, favorite = ?1 WHERE id = ?2 AND workspace_id = ?3",
        params![pinned, id, workspace_id],
    )?;
    load_notebook(&conn, workspace_id, id, false)
}

/// Archives or restores a notebook in its project's bag without changing its edited time.
pub fn set_archived(
    store: &Store,
    workspace_id: &str,
    id: &str,
    archived: bool,
) -> Result<Notebook> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, false)?;
    let at = archived.then(now_ms);
    conn.execute(
        "UPDATE notebooks SET archived_at = ?1 WHERE id = ?2 AND workspace_id = ?3",
        params![at, id, workspace_id],
    )?;
    load_notebook(&conn, workspace_id, id, false)
}

/// Saves a manual order for the given live notebooks in a workspace.
pub fn reorder(store: &Store, workspace_id: &str, ids: &[String]) -> Result<()> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    for (position, id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE notebooks SET position = ?1
             WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NULL AND sticky = 0",
            params![position as i64, id, workspace_id],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Replaces `nagi:note/<old>` links in Markdown when copying a notebook.
fn rewrite_note_links(body: &str, note_map: &HashMap<String, String>) -> String {
    if note_map.is_empty() || !body.contains("nagi:note/") {
        return body.to_string();
    }
    let mut out = body.to_string();
    for (old, fresh) in note_map {
        let from = format!("nagi:note/{old}");
        if out.contains(&from) {
            out = out.replace(&from, &format!("nagi:note/{fresh}"));
        }
    }
    out
}

/// Replaces `nagi:source/<old>` URLs when copying a notebook with its research sources.
fn rewrite_source_url(url: &str, source_map: &HashMap<String, String>) -> String {
    let Some(old) = url.strip_prefix("nagi:source/") else {
        return url.to_string();
    };
    match source_map.get(old) {
        Some(fresh) => format!("nagi:source/{fresh}"),
        None => url.to_string(),
    }
}

fn target_has_daily(conn: &Connection, workspace_id: &str) -> Result<bool> {
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM notebooks
             WHERE workspace_id = ?1 AND daily = 1 AND deleted_at IS NULL LIMIT 1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn copy_title(title: &str, same_workspace: bool) -> String {
    if !same_workspace {
        return title.to_string();
    }
    let suffix = " (copy)";
    let trimmed = title.trim();
    let base = if trimmed.is_empty() {
        "Untitled"
    } else {
        trimmed
    };
    let limit = MAX_TITLE.saturating_sub(suffix.len());
    let clipped: String = base.chars().take(limit).collect();
    format!("{clipped}{suffix}")
}

/// Moves or copies a notebook to another project's bag, with all of its pages,
/// sources, highlights, internal links, cover picture, and research sessions.
pub fn transfer(
    store: &Store,
    workspace_id: &str,
    id: &str,
    to_workspace_id: &str,
    mode: TransferMode,
) -> Result<Notebook> {
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    require_workspace(&conn, to_workspace_id)?;
    let book = load_notebook(&conn, workspace_id, id, false)?;

    match mode {
        TransferMode::Move => {
            if workspace_id == to_workspace_id {
                return Ok(book);
            }
            let now = now_ms();
            let keep_daily = book.daily && !target_has_daily(&conn, to_workspace_id)?;
            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE notebooks
                 SET workspace_id = ?1, position = NULL, daily = ?2, updated_at = ?3
                 WHERE id = ?4 AND workspace_id = ?5",
                params![to_workspace_id, keep_daily, now, id, workspace_id],
            )?;
            tx.execute(
                "UPDATE notes SET workspace_id = ?1 WHERE notebook_id = ?2 AND workspace_id = ?3",
                params![to_workspace_id, id, workspace_id],
            )?;

            // Collect research sessions belonging to this notebook so their conversations
            // and handoffs move with them.
            let research_ids: Vec<(String, Option<String>)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, thread_id FROM research
                     WHERE notebook_id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL",
                )?;
                let rows = stmt
                    .query_map(params![id, workspace_id], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            for (research_id, thread_id) in &research_ids {
                tx.execute(
                    "UPDATE research SET workspace_id = ?1 WHERE id = ?2",
                    params![to_workspace_id, research_id],
                )?;
                tx.execute(
                    "UPDATE handoffs SET workspace_id = ?1 WHERE research_id = ?2",
                    params![to_workspace_id, research_id],
                )?;
                if let Some(tid) = thread_id {
                    tx.execute(
                        "UPDATE threads SET workspace_id = ?1 WHERE id = ?2 AND workspace_id = ?3",
                        params![to_workspace_id, tid, workspace_id],
                    )?;
                    tx.execute(
                        "UPDATE agent_runs SET workspace_id = ?1
                         WHERE thread_id = ?2 AND workspace_id = ?3",
                        params![to_workspace_id, tid, workspace_id],
                    )?;
                }
            }
            tx.commit()?;
            load_notebook(&conn, to_workspace_id, id, false)
        }
        TransferMode::Copy => {
            let now = now_ms();
            let new_book_id = new_id();
            let new_picture = match book.picture.as_deref() {
                Some(name) => covers::copy_picture(store, name)?,
                None => None,
            };
            let title = copy_title(&book.title, workspace_id == to_workspace_id);
            let tx = conn.transaction()?;

            let (fields_json, arrangement_json): (String, String) = tx.query_row(
                "SELECT fields, arrangement FROM notebooks WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            tx.execute(
                "INSERT INTO notebooks (
                    id, workspace_id, title, color, symbol, texture, picture,
                    favorite, pinned, position, archived_at, fields, arrangement, daily,
                    created_at, updated_at, deleted_at, hidden_from_ai
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0, NULL, NULL, ?8, ?9, 0, ?10, ?10, NULL, ?11)",
                params![
                    new_book_id,
                    to_workspace_id,
                    title,
                    book.color,
                    book.symbol,
                    book.texture,
                    new_picture,
                    fields_json,
                    arrangement_json,
                    now,
                    // A copy of a hidden notebook is hidden as well.
                    book.hidden_from_ai,
                ],
            )?;

            // Read live notes and assign new IDs first so internal page links can be rewritten.
            struct RawNote {
                old_id: String,
                new_id: String,
                title: String,
                body: String,
                position: i64,
                props: String,
                template: bool,
                day: Option<String>,
                created_at: i64,
                updated_at: i64,
            }
            let raw_notes: Vec<RawNote> = {
                let mut stmt = tx.prepare(
                    "SELECT id, title, body, position, props, template, day, created_at, updated_at
                     FROM notes
                     WHERE notebook_id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
                     ORDER BY position, id",
                )?;
                let rows = stmt
                    .query_map(params![id, workspace_id], |r| {
                        Ok(RawNote {
                            old_id: r.get(0)?,
                            new_id: new_id(),
                            title: r.get(1)?,
                            body: r.get(2)?,
                            position: r.get(3)?,
                            props: r.get(4)?,
                            template: r.get(5)?,
                            day: r.get(6)?,
                            created_at: r.get(7)?,
                            updated_at: r.get(8)?,
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            let note_map: HashMap<String, String> = raw_notes
                .iter()
                .map(|n| (n.old_id.clone(), n.new_id.clone()))
                .collect();

            for note in &raw_notes {
                let body = rewrite_note_links(&note.body, &note_map);
                tx.execute(
                    "INSERT INTO notes (
                        id, workspace_id, notebook_id, title, body, position,
                        props, template, day, created_at, updated_at, deleted_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)",
                    params![
                        note.new_id,
                        to_workspace_id,
                        new_book_id,
                        note.title,
                        body,
                        note.position,
                        note.props,
                        note.template,
                        note.day,
                        note.created_at,
                        note.updated_at,
                    ],
                )?;
            }

            // Copy research sessions belonging to this notebook, tracking source ID mapping
            // so `nagi:source/<id>` citations on copied pages stay valid.
            struct RawResearch {
                old_id: String,
                title: String,
                question: String,
                status: String,
                archived_at: Option<i64>,
                favorite: bool,
                created_at: i64,
                updated_at: i64,
                opened_at: i64,
            }
            let raw_research: Vec<RawResearch> = {
                let mut stmt = tx.prepare(
                    "SELECT id, title, question, status, archived_at, favorite,
                            created_at, updated_at, opened_at
                     FROM research
                     WHERE notebook_id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
                     ORDER BY created_at, id",
                )?;
                let rows = stmt
                    .query_map(params![id, workspace_id], |r| {
                        Ok(RawResearch {
                            old_id: r.get(0)?,
                            title: r.get(1)?,
                            question: r.get(2)?,
                            status: r.get(3)?,
                            archived_at: r.get(4)?,
                            favorite: r.get(5)?,
                            created_at: r.get(6)?,
                            updated_at: r.get(7)?,
                            opened_at: r.get(8)?,
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };

            let mut source_map: HashMap<String, String> = HashMap::new();
            for r in &raw_research {
                let new_research_id = new_id();
                // Conversations are intentionally not shared on copy so permissions and runs stay isolated.
                tx.execute(
                    "INSERT INTO research (
                        id, workspace_id, title, question, status, notebook_id, thread_id,
                        archived_at, favorite, created_at, updated_at, opened_at, deleted_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8, ?9, ?10, ?11, NULL)",
                    params![
                        new_research_id,
                        to_workspace_id,
                        r.title,
                        r.question,
                        r.status,
                        new_book_id,
                        r.archived_at,
                        r.favorite,
                        r.created_at,
                        r.updated_at,
                        r.opened_at,
                    ],
                )?;

                let mut folder_map: HashMap<String, String> = HashMap::new();
                let raw_folders: Vec<(String, String, i64)> = {
                    let mut stmt = tx.prepare(
                        "SELECT id, name, position FROM research_folders
                         WHERE research_id = ?1 AND deleted_at IS NULL ORDER BY position, id",
                    )?;
                    let rows = stmt
                        .query_map([&r.old_id], |row| {
                            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                        })?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for (old_fid, name, pos) in raw_folders {
                    let new_fid = new_id();
                    tx.execute(
                        "INSERT INTO research_folders (id, research_id, name, position, deleted_at)
                         VALUES (?1, ?2, ?3, ?4, NULL)",
                        params![new_fid, new_research_id, name, pos],
                    )?;
                    folder_map.insert(old_fid, new_fid);
                }

                struct RawSource {
                    old_id: String,
                    folder_id: Option<String>,
                    kind: String,
                    url: Option<String>,
                    path: Option<String>,
                    note_id: Option<String>,
                    title: String,
                    captured_at: i64,
                    characters: i64,
                    omitted: String,
                    tags: String,
                    position: i64,
                    read_at: Option<i64>,
                    opened_at: Option<i64>,
                    created_at: i64,
                }
                let raw_sources: Vec<RawSource> = {
                    let mut stmt = tx.prepare(
                        "SELECT id, folder_id, kind, url, path, note_id, title, captured_at,
                                characters, omitted, tags, position, read_at, opened_at, created_at
                         FROM research_sources
                         WHERE research_id = ?1 AND deleted_at IS NULL ORDER BY position, id",
                    )?;
                    let rows = stmt
                        .query_map([&r.old_id], |row| {
                            Ok(RawSource {
                                old_id: row.get(0)?,
                                folder_id: row.get(1)?,
                                kind: row.get(2)?,
                                url: row.get(3)?,
                                path: row.get(4)?,
                                note_id: row.get(5)?,
                                title: row.get(6)?,
                                captured_at: row.get(7)?,
                                characters: row.get(8)?,
                                omitted: row.get(9)?,
                                tags: row.get(10)?,
                                position: row.get(11)?,
                                read_at: row.get(12)?,
                                opened_at: row.get(13)?,
                                created_at: row.get(14)?,
                            })
                        })?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };

                for s in raw_sources {
                    let new_sid = new_id();
                    let mapped_folder = s.folder_id.as_deref().and_then(|f| folder_map.get(f));
                    let mapped_note = s.note_id.as_deref().and_then(|n| note_map.get(n));
                    tx.execute(
                        "INSERT INTO research_sources (
                            id, research_id, folder_id, kind, url, path, note_id, title,
                            captured_at, characters, omitted, tags, position,
                            read_at, opened_at, created_at, deleted_at
                         ) VALUES (
                            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                            ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, NULL
                         )",
                        params![
                            new_sid,
                            new_research_id,
                            mapped_folder,
                            s.kind,
                            s.url,
                            s.path,
                            mapped_note,
                            s.title,
                            s.captured_at,
                            s.characters,
                            s.omitted,
                            s.tags,
                            s.position,
                            s.read_at,
                            s.opened_at,
                            s.created_at,
                        ],
                    )?;
                    let text: Option<String> = tx
                        .query_row(
                            "SELECT blocks FROM research_texts WHERE source_id = ?1",
                            [&s.old_id],
                            |row| row.get(0),
                        )
                        .optional()?;
                    if let Some(blocks) = text {
                        tx.execute(
                            "INSERT INTO research_texts (source_id, blocks) VALUES (?1, ?2)",
                            params![new_sid, blocks],
                        )?;
                    }

                    struct RawHighlight {
                        block_id: Option<String>,
                        start_at: i64,
                        end_block_id: Option<String>,
                        end_at: i64,
                        color: String,
                        note: String,
                        text: String,
                        created_at: i64,
                        updated_at: i64,
                    }
                    let marks: Vec<RawHighlight> = {
                        let mut stmt = tx.prepare(
                            "SELECT block_id, start_at, end_block_id, end_at, color, note, text,
                                    created_at, updated_at
                             FROM research_highlights
                             WHERE source_id = ?1 AND deleted_at IS NULL",
                        )?;
                        let rows = stmt
                            .query_map([&s.old_id], |row| {
                                Ok(RawHighlight {
                                    block_id: row.get(0)?,
                                    start_at: row.get(1)?,
                                    end_block_id: row.get(2)?,
                                    end_at: row.get(3)?,
                                    color: row.get(4)?,
                                    note: row.get(5)?,
                                    text: row.get(6)?,
                                    created_at: row.get(7)?,
                                    updated_at: row.get(8)?,
                                })
                            })?
                            .collect::<rusqlite::Result<Vec<_>>>()?;
                        rows
                    };
                    for m in marks {
                        tx.execute(
                            "INSERT INTO research_highlights (
                                id, source_id, block_id, start_at, end_block_id, end_at,
                                color, note, text, created_at, updated_at, deleted_at
                             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)",
                            params![
                                new_id(),
                                new_sid,
                                m.block_id,
                                m.start_at,
                                m.end_block_id,
                                m.end_at,
                                m.color,
                                m.note,
                                m.text,
                                m.created_at,
                                m.updated_at,
                            ],
                        )?;
                    }
                    source_map.insert(s.old_id, new_sid);
                }
            }

            // Copy note_sources after research sources are mapped so `nagi:source/<id>` URLs update.
            for note in &raw_notes {
                let sources: Vec<(String, String, String, i64, Option<String>, i64)> = {
                    let mut stmt = tx.prepare(
                        "SELECT id, url, title, captured_at, excerpt, position
                         FROM note_sources WHERE note_id = ?1 ORDER BY position, id",
                    )?;
                    let rows = stmt
                        .query_map([&note.old_id], |row| {
                            Ok((
                                row.get(0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                                row.get(4)?,
                                row.get(5)?,
                            ))
                        })?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for (sid, url, stitle, captured_at, excerpt, pos) in sources {
                    let rewritten = rewrite_source_url(&url, &source_map);
                    tx.execute(
                        "INSERT INTO note_sources (note_id, id, url, title, captured_at, excerpt, position)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![note.new_id, sid, rewritten, stitle, captured_at, excerpt, pos],
                    )?;
                }
            }

            tx.commit()?;
            load_notebook(&conn, to_workspace_id, &new_book_id, false)
        }
    }
}

#[tauri::command(async)]
pub fn notebook_set_pinned(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    pinned: bool,
) -> Result<Notebook> {
    set_pinned(&store, &workspace_id, &id, pinned)
}

#[tauri::command(async)]
pub fn notebook_set_archived(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    archived: bool,
) -> Result<Notebook> {
    set_archived(&store, &workspace_id, &id, archived)
}

#[tauri::command(async)]
pub fn notebook_reorder(
    store: State<'_, Store>,
    workspace_id: String,
    ids: Vec<String>,
) -> Result<()> {
    if ids.len() > 2_000 {
        return Err(AppError::Invalid(
            "Too many notebooks to reorder at once.".into(),
        ));
    }
    reorder(&store, &workspace_id, &ids)
}

#[tauri::command(async)]
pub fn notebook_transfer(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    to_workspace_id: String,
    mode: TransferMode,
) -> Result<Notebook> {
    transfer(&store, &workspace_id, &id, &to_workspace_id, mode)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        browser::{BlockKind, PageBlock, PageOmitted},
        notes::{
            self, covers, notebook_create_one, notebook_delete_one, notebook_list_all, Cover,
            PageSource,
        },
        research::{self, NewSource, Place, SourceKind, SourceText},
    };
    use base64::{engine::general_purpose::STANDARD, Engine};

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nbag-cover";

    fn store_with(ids: &[&str]) -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("nagi.db")).unwrap();
        for id in ids {
            store
                .conn()
                .execute(
                    "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                     VALUES (?1, ?1, NULL, 0, 1, 1)",
                    [id],
                )
                .unwrap();
        }
        (dir, store)
    }

    #[test]
    fn pin_reorder_and_archive_keep_bag_order() {
        let (_dir, store) = store_with(&["w"]);
        let a = notebook_create_one(&store, "w", "Alpha", Cover::cloth("sand", "book")).unwrap();
        let b = notebook_create_one(&store, "w", "Beta", Cover::cloth("teal", "wave")).unwrap();
        let c = notebook_create_one(&store, "w", "Gamma", Cover::cloth("rose", "leaf")).unwrap();

        reorder(&store, "w", &[c.id.clone(), a.id.clone(), b.id.clone()]).unwrap();
        let titles = || -> Vec<String> {
            notebook_list_all(&store, "w")
                .unwrap()
                .into_iter()
                .map(|n| n.title)
                .collect()
        };
        assert_eq!(titles(), ["Gamma", "Alpha", "Beta"]);

        let pinned = set_pinned(&store, "w", &b.id, true).unwrap();
        assert!(pinned.pinned && pinned.favorite);
        assert_eq!(titles(), ["Beta", "Gamma", "Alpha"]);

        let archived = set_archived(&store, "w", &c.id, true).unwrap();
        assert!(archived.archived);
        assert_eq!(titles(), ["Beta", "Alpha", "Gamma"]);

        set_archived(&store, "w", &c.id, false).unwrap();
        set_pinned(&store, "w", &b.id, false).unwrap();
        assert_eq!(titles(), ["Gamma", "Alpha", "Beta"]);
    }

    #[test]
    fn move_and_copy_preserve_pages_sources_links_pictures_and_research_across_modes() {
        let (_dir, store) = store_with(&["study_proj", "work_proj"]);
        // Put the two projects in different modes (spaces).
        store
            .conn()
            .execute_batch(
                "INSERT INTO space_projects (project_id, space_id) VALUES ('study_proj', 'study');
                 INSERT INTO space_projects (project_id, space_id) VALUES ('work_proj', 'work');",
            )
            .unwrap();

        let book = notebook_create_one(
            &store,
            "study_proj",
            "Harbour",
            Cover::cloth("blue", "wave"),
        )
        .unwrap();
        covers::set_picture(&store, "study_proj", &book.id, Some(&STANDARD.encode(PNG))).unwrap();

        let r = research::create_in(
            &store,
            "study_proj",
            "Sill depth",
            "When can boats cross?",
            Cover::cloth("blue", "wave"),
            Some(&book.id),
        )
        .unwrap();
        assert_eq!(r.notebook_id.as_deref(), Some(book.id.as_str()));

        let added = research::add_source(
            &store,
            "study_proj",
            &r.id,
            NewSource {
                kind: SourceKind::Page,
                url: Some("https://example.org/sill".into()),
                path: None,
                note_id: None,
                title: "Sill guide".into(),
                text: SourceText {
                    captured_at: 10,
                    blocks: vec![PageBlock {
                        id: "p1".into(),
                        kind: BlockKind::Paragraph,
                        level: None,
                        text: "Three metres at high water.".into(),
                    }],
                    omitted: PageOmitted {
                        truncated: false,
                        frames: 0,
                        fields: 0,
                        scans: None,
                        transcript: None,
                    },
                },
            },
        )
        .unwrap()
        .source;

        research::add_highlight(
            &store,
            "study_proj",
            &added.id,
            &Place {
                block_id: "p1".into(),
                start: 0,
                end_block_id: "p1".into(),
                end: 12,
            },
            "amber",
            "Check spring tide.",
        )
        .unwrap();

        let p1 = notes::create(
            &store,
            "study_proj",
            Some(&book.id),
            "First",
            "See source[^src001]",
            vec![PageSource {
                id: "src001".into(),
                url: format!("nagi:source/{}", added.id),
                title: "Sill guide".into(),
                captured_at: 10,
                excerpt: Some("Three metres".into()),
            }],
        )
        .unwrap();
        let _p2 = notes::create(
            &store,
            "study_proj",
            Some(&book.id),
            "Second",
            &format!("Back to [First](nagi:note/{})", p1.id),
            vec![],
        )
        .unwrap();

        // Copy to another project in another mode.
        let copied = transfer(
            &store,
            "study_proj",
            &book.id,
            "work_proj",
            TransferMode::Copy,
        )
        .unwrap();
        assert_eq!(copied.workspace_id, "work_proj");
        assert_eq!(copied.pages, 2);
        assert_eq!(copied.sources, 1);
        assert_eq!(copied.research_count, 1);
        assert!(covers::picture(&store, "work_proj", &copied.id)
            .unwrap()
            .is_some());

        let copied_notes = notes::list(&store, "work_proj", Some(&copied.id)).unwrap();
        assert_eq!(copied_notes.len(), 2);
        assert_ne!(copied_notes[0].id, p1.id);
        assert!(copied_notes[1]
            .body
            .contains(&format!("nagi:note/{}", copied_notes[0].id)));
        let copied_research = research::list(&store, "work_proj").unwrap();
        assert_eq!(copied_research.len(), 1);
        let copied_sources =
            research::sources(&store, "work_proj", Some(&copied_research[0].id)).unwrap();
        assert_eq!(copied_sources.len(), 1);
        assert_ne!(copied_sources[0].id, added.id);
        assert_eq!(
            copied_notes[0].sources[0].url,
            format!("nagi:source/{}", copied_sources[0].id)
        );
        let copied_highlights =
            research::highlights(&store, "work_proj", &copied_research[0].id).unwrap();
        assert_eq!(copied_highlights.len(), 1);
        assert_eq!(copied_highlights[0].note, "Check spring tide.");

        // Deleting the original does not disturb the copy's picture.
        let moved = transfer(
            &store,
            "study_proj",
            &book.id,
            "work_proj",
            TransferMode::Move,
        )
        .unwrap();
        assert_eq!(moved.id, book.id);
        assert_eq!(moved.workspace_id, "work_proj");
        assert!(notebook_list_all(&store, "study_proj").unwrap().is_empty());
        assert_eq!(notebook_list_all(&store, "work_proj").unwrap().len(), 2);
        assert_eq!(research::list(&store, "work_proj").unwrap().len(), 2);
        notebook_delete_one(&store, "work_proj", &moved.id).unwrap();
        covers::sweep(&store, &store.conn());
        assert!(covers::picture(&store, "work_proj", &copied.id)
            .unwrap()
            .is_some());
    }
}
