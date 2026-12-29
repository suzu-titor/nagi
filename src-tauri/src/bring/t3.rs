//! Brings conversations over from T3 Code: what the person wrote, what the agents answered
//! and when. T3 Code may be open, so its database is only ever read, and it is read in
//! place because it can be very large. Its logins, keys, helpers and the record of what
//! agents did on the way are left where they are. Nothing is sent and no agent is started.
use super::short;
use crate::{
    agent::threads::{ThreadDraft, MAX_RUNS_PER_THREAD},
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, ErrorCode, OpenFlags, OptionalExtension};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, State};

const MAX_TITLE: usize = 200;
/// Fewer than a conversation can hold, so there is room to carry on with it.
const MOST_RUNS: usize = MAX_RUNS_PER_THREAD as usize - 50;
const MOST_AT_ONCE: usize = 1000;

/// Milliseconds since 1970 from the way T3 Code writes a time.
macro_rules! ms {
    ($column:literal) => {
        concat!(
            "CAST(round(unixepoch(",
            $column,
            ", 'subsec') * 1000) AS INTEGER)"
        )
    };
}

/// T3 Code's own folder, where it is or where the person moved it to.
fn home() -> Option<PathBuf> {
    let set = |name| std::env::var_os(name).filter(|v| !v.is_empty());
    set("T3CODE_HOME")
        .map(PathBuf::from)
        .or_else(|| set("USERPROFILE").map(|p| PathBuf::from(p).join(".t3")))
}
fn data(home: &Path) -> PathBuf {
    home.join("userdata").join("statev2.sqlite")
}

fn strange() -> AppError {
    AppError::Unavailable(
        "This version of T3 Code keeps its threads in a way Nagi does not know yet, so nothing was brought over."
            .into(),
    )
}
/// What went wrong with T3 Code's database, as something a person can act on.
fn unread(error: rusqlite::Error) -> AppError {
    use ErrorCode::*;
    match error.sqlite_error_code() {
        Some(DatabaseBusy | DatabaseLocked | CannotOpen | PermissionDenied | ReadOnly) => {
            AppError::Unavailable(
                "T3 Code's threads could not be opened. Close T3 Code and try again.".into(),
            )
        }
        _ => strange(),
    }
}

fn open(path: &Path) -> Result<Connection> {
    if !path.is_file() {
        // An older T3 Code has a file of another shape.
        return Err(strange());
    }
    let shown = path.to_string_lossy().replace('\\', "/");
    let plain = shown
        .replace('%', "%25")
        .replace('?', "%3f")
        .replace('#', "%23");
    let mut wal = path.as_os_str().to_owned();
    wal.push("-wal");
    // With T3 Code closed there is nothing beside the file, and reading must not add it.
    let how = match Path::new(&wal).exists() {
        true => "mode=ro",
        false => "immutable=1",
    };
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
        | OpenFlags::SQLITE_OPEN_URI
        | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let slash = if plain.starts_with('/') { "" } else { "/" };
    let conn =
        Connection::open_with_flags(format!("file:{slash}{plain}?{how}"), flags).map_err(unread)?;
    conn.busy_timeout(Duration::from_secs(3)).map_err(unread)?;
    // Another program's file: nothing in it may run, and it may not reach beyond itself.
    conn.pragma_update(None, "trusted_schema", false)
        .map_err(unread)?;
    Ok(conn)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct T3Project {
    pub id: String,
    pub name: String,
    pub folder: String,
    /// Whether the folder is still where T3 Code knew it.
    pub here: bool,
    /// Newest first.
    pub threads: Vec<T3Thread>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct T3Thread {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    /// How many messages the person wrote.
    pub messages: i64,
    /// In Nagi already.
    pub brought: bool,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct T3Brought {
    pub threads: usize,
    /// Of those, the ones that were settled there and so are here.
    pub settled: usize,
    /// Those that were in Nagi already.
    pub known: usize,
    /// Those that could not come: gone from T3 Code, or their folder is.
    pub missed: usize,
    /// Conversations of which only the newest part fits.
    pub shortened: usize,
}

/// The threads a person would know: not deleted, and not an agent's own helpers.
const THREADS: &str = "FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id = t.project_id
    WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL
      AND COALESCE(t.payload_json ->> '$.lineage.relationshipToParent', '') != 'subagent'";

fn mark(id: &str) -> String {
    format!("t3:{id}")
}
fn already(store: &Store) -> Result<HashSet<String>> {
    let conn = store.conn();
    let mut ask =
        conn.prepare("SELECT brought_from FROM threads WHERE brought_from IS NOT NULL")?;
    let all = ask.query_map([], |r| r.get(0))?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

fn look(store: &Store, path: &Path) -> Result<Vec<T3Project>> {
    let here = already(store)?;
    let t3 = open(path)?;
    let mut projects: Vec<T3Project> = Vec::new();
    let mut read = || -> rusqlite::Result<()> {
        let mut ask = t3.prepare(&format!(
            "SELECT p.project_id, p.title, p.workspace_root, t.thread_id, t.title, {},
               (SELECT count(*) FROM orchestration_v2_projection_messages m
                WHERE m.thread_id = t.thread_id AND m.role = 'user'
                  AND m.payload_json ->> '$.createdBy' = 'user') AS mine,
               (SELECT count(*) FROM orchestration_v2_projection_messages m
                WHERE m.thread_id = t.thread_id) AS said
             {THREADS} AND said > 0 ORDER BY t.updated_at DESC, t.rowid DESC",
            ms!("t.updated_at")
        ))?;
        let mut rows = ask.query([])?;
        while let Some(r) = rows.next()? {
            let project: String = r.get(0)?;
            let id: String = r.get(3)?;
            let thread = T3Thread {
                title: titled(&r.get::<_, String>(4)?),
                updated_at: r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                messages: r.get(6)?,
                brought: here.contains(&mark(&id)),
                id,
            };
            match projects.iter_mut().find(|p| p.id == project) {
                Some(p) => p.threads.push(thread),
                None => {
                    let folder: String = r.get(2)?;
                    projects.push(T3Project {
                        name: short(&r.get::<_, String>(1)?, MAX_TITLE),
                        here: Path::new(&folder).is_dir(),
                        id: project,
                        folder,
                        threads: vec![thread],
                    });
                }
            }
        }
        Ok(())
    };
    read().map_err(unread)?;
    Ok(projects)
}

fn titled(title: &str) -> String {
    let title = short(title, MAX_TITLE);
    match title.is_empty() {
        true => "Thread from T3 Code".into(),
        false => title,
    }
}

/// A thread as it was in T3 Code.
struct Told {
    id: String,
    title: String,
    folder: String,
    created_at: i64,
    updated_at: i64,
    archived_at: Option<i64>,
    pinned_at: Option<i64>,
    settled_at: Option<i64>,
    turns: Vec<Turn>,
}
/// A message, and what came back.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Turn {
    /// T3 Code's own piece of work that this belongs to.
    run: String,
    text: String,
    replies: Vec<String>,
    provider: String,
    model: Option<String>,
    state: &'static str,
    note: Option<&'static str>,
    asked_at: i64,
    ended_at: i64,
}

/// The names Nagi has for them. Others keep theirs: they can be read, not asked.
fn provider(t3: &str) -> String {
    match t3 {
        "claudeAgent" => "claude".into(),
        "kimi_code" => "kimi".into(),
        other => short(other, 40),
    }
}
fn ended(status: &str) -> (&'static str, Option<&'static str>) {
    match status {
        "completed" => ("done", None),
        "failed" => ("failed", None),
        "cancelled" | "interrupted" => ("cancelled", None),
        _ => (
            "cancelled",
            Some("It was still going in T3 Code when this was brought over."),
        ),
    }
}
/// Says what a message had with it, since only its words come over.
fn with_left(text: &str, left: i64) -> String {
    let text = text.trim();
    let note = match left {
        0 => return text.into(),
        1 => "(1 attachment stayed in T3 Code)".into(),
        n => format!("({n} attachments stayed in T3 Code)"),
    };
    match text.is_empty() {
        true => note,
        false => format!("{text}\n\n{note}"),
    }
}

fn turns(t3: &Connection, thread: &str) -> rusqlite::Result<Vec<Turn>> {
    let mut ask = t3.prepare_cached(concat!(
        "SELECT r.run_id, r.provider, r.status, r.payload_json ->> '$.modelSelection.model',
           m.role, m.payload_json ->> '$.text', m.payload_json ->> '$.createdBy',
           m.payload_json ->> '$.creationSource',
           COALESCE(json_array_length(m.payload_json, '$.attachments'), 0), ",
        ms!("m.created_at"),
        ", ",
        ms!("m.updated_at"),
        ", ",
        ms!("r.completed_at"),
        " FROM orchestration_v2_projection_messages m
         JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
         WHERE m.thread_id = ?1
         ORDER BY r.ordinal, m.created_at, m.rowid"
    ))?;
    let mut all: Vec<Turn> = Vec::new();
    let mut rows = ask.query([thread])?;
    while let Some(r) = rows.next()? {
        let run: String = r.get(0)?;
        let status: String = r.get(2)?;
        let role: String = r.get(4)?;
        let text = r.get::<_, Option<String>>(5)?.unwrap_or_default();
        let at = r.get::<_, Option<i64>>(9)?.unwrap_or(0);
        let spoken_at = r.get::<_, Option<i64>>(10)?.unwrap_or(at);
        let over_at = r.get::<_, Option<i64>>(11)?.unwrap_or(spoken_at);
        // The person's words, or those that another agent wrote to this one. What T3 Code
        // itself tells an agent is no message, and the answer goes on from the last one.
        let begins = role == "user" && {
            let by: Option<String> = r.get(6)?;
            let through: Option<String> = r.get(7)?;
            by.as_deref() == Some("user") || through.as_deref() == Some("mcp") || all.is_empty()
        };
        let (state, note) = ended(&status);
        if begins {
            let mut words = with_left(&text, r.get(8)?);
            if r.get::<_, Option<String>>(6)?.as_deref() != Some("user") {
                words = format!("(Written by an agent in T3 Code)\n\n{words}");
            }
            match all.last_mut() {
                // Written before the answer began: one message in two parts.
                Some(last) if last.run == run && last.replies.is_empty() => {
                    last.text = format!("{}\n\n{words}", last.text);
                }
                last => {
                    if let Some(last) = last {
                        if last.run == run {
                            // The answer so far. T3 Code's own state is that of the rest.
                            (last.state, last.note) = ("done", None);
                            last.ended_at = last.ended_at.min(at).max(last.asked_at);
                        }
                    }
                    let asked_at = all.last().map_or(at, |last| at.max(last.asked_at));
                    all.push(Turn {
                        run,
                        text: words,
                        replies: Vec::new(),
                        provider: provider(&r.get::<_, String>(1)?),
                        model: r.get(3)?,
                        state,
                        note,
                        asked_at,
                        ended_at: over_at.max(asked_at),
                    });
                }
            }
            continue;
        }
        let Some(last) = all.last_mut() else {
            continue;
        };
        if role == "assistant" && !text.trim().is_empty() {
            last.replies.push(text.trim().to_owned());
        }
        last.run = run;
        (last.state, last.note) = (state, note);
        last.ended_at = last.ended_at.max(over_at);
    }
    Ok(all)
}

fn tell(t3: &Connection, id: &str) -> rusqlite::Result<Option<Told>> {
    let told = t3
        .query_row(
            &format!(
                "SELECT t.title, p.workspace_root, {}, {}, {}, {}, {},
                   COALESCE(t.payload_json ->> '$.settledOverride', '')
                 {THREADS} AND t.thread_id = ?1",
                ms!("t.created_at"),
                ms!("t.updated_at"),
                ms!("t.archived_at"),
                ms!("t.payload_json ->> '$.pinnedAt'"),
                ms!("t.payload_json ->> '$.settledAt'"),
            ),
            [id],
            |r| {
                let created_at = r.get::<_, Option<i64>>(2)?.unwrap_or(0);
                let pinned_at: Option<i64> = r.get(5)?;
                let open = r.get::<_, String>(7)? == "active" || pinned_at.is_some();
                Ok(Told {
                    id: id.into(),
                    title: titled(&r.get::<_, String>(0)?),
                    folder: r.get(1)?,
                    created_at,
                    updated_at: r.get::<_, Option<i64>>(3)?.unwrap_or(created_at),
                    archived_at: r.get(4)?,
                    pinned_at,
                    settled_at: r.get::<_, Option<i64>>(6)?.filter(|_| !open),
                    turns: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut told) = told else {
        return Ok(None);
    };
    told.turns = turns(t3, id)?;
    Ok(Some(told).filter(|t| !t.turns.is_empty()))
}

/// The project of a folder. One that Nagi did not have is added, and may not run code.
fn project(conn: &Connection, folder: &str, at: i64) -> Result<Option<String>> {
    let Ok(path) = fs::canonicalize(folder) else {
        return Ok(None);
    };
    let path = crate::files::plain(&path);
    let Some(text) = path.to_str().filter(|_| path.is_dir()) else {
        return Ok(None);
    };
    let name = path.file_name().unwrap_or(path.as_os_str());
    conn.execute(
        "INSERT INTO workspaces(id, name, path, trusted, created_at, last_opened_at)
         VALUES(?1, ?2, ?3, 0, ?4, ?5) ON CONFLICT(path) DO NOTHING",
        params![new_id(), name.to_string_lossy(), text, now_ms(), at],
    )?;
    let id = conn.query_row("SELECT id FROM workspaces WHERE path = ?", [text], |r| {
        r.get(0)
    })?;
    Ok(Some(id))
}

fn keep(conn: &Connection, workspace: &str, told: &Told) -> Result<()> {
    let id = new_id();
    let mut draft = ThreadDraft::empty("ask");
    // It goes on with who answered last, if Nagi can ask them.
    draft.provider = told
        .turns
        .last()
        .map(|t| t.provider.clone())
        .filter(|p| crate::agent::protocol::Provider::from_id(p).is_some());
    conn.execute(
        "INSERT INTO threads
         (id, workspace_id, title, temporary, draft, origin, created_at, updated_at, seen_at,
          pinned_at, settled_at, archived_at, brought_from)
         VALUES (?1, ?2, ?3, 0, ?4, 'build', ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            id,
            workspace,
            told.title,
            serde_json::to_string(&draft)?,
            told.created_at,
            told.updated_at,
            now_ms(),
            told.pinned_at,
            told.settled_at,
            told.archived_at,
            mark(&told.id)
        ],
    )?;
    // Read-only questions, whatever they were: a brought message changed nothing in Nagi.
    let mut add = conn.prepare_cached(
        "INSERT INTO agent_runs
         (id, thread_id, workspace_id, mode, provider, model, text, prompt, state, message,
          transcript, queued_at, started_at, ended_at)
         VALUES (?1, ?2, ?3, 'ask', ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?10, ?11)",
    )?;
    let from = told.turns.len().saturating_sub(MOST_RUNS);
    for turn in &told.turns[from..] {
        let said = match turn.replies.is_empty() {
            true => json!([]),
            false => json!([{ "kind": "text", "text": turn.replies.join("\n\n") }]),
        };
        add.execute(params![
            new_id(),
            id,
            workspace,
            turn.provider,
            turn.model,
            turn.text,
            turn.state,
            turn.note,
            said.to_string(),
            turn.asked_at,
            turn.ended_at
        ])?;
    }
    Ok(())
}

/// Everything that can come does so at once, or nothing.
fn take(store: &Store, path: &Path, ids: &[String]) -> Result<T3Brought> {
    if ids.len() > MOST_AT_ONCE {
        return Err(AppError::Invalid(format!(
            "Choose up to {MOST_AT_ONCE} threads at once."
        )));
    }
    let mut done = T3Brought::default();
    let mut had = already(store)?;
    let mut told = Vec::new();
    {
        let mut t3 = open(path)?;
        // One moment of it, though T3 Code may be writing.
        let still = t3.transaction().map_err(unread)?;
        for id in ids {
            if !had.insert(mark(id)) {
                done.known += 1;
                continue;
            }
            match tell(&still, id).map_err(unread)? {
                Some(one) => told.push(one),
                None => done.missed += 1,
            }
        }
    }
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    for one in &told {
        let Some(workspace) = project(&tx, &one.folder, one.updated_at)? else {
            done.missed += 1;
            continue;
        };
        keep(&tx, &workspace, one)?;
        done.threads += 1;
        done.settled += usize::from(one.settled_at.is_some());
        done.shortened += usize::from(one.turns.len() > MOST_RUNS);
    }
    tx.commit()?;
    Ok(done)
}

/// Whether T3 Code was ever used here.
#[tauri::command(async)]
pub fn bring_t3_here() -> bool {
    home().is_some_and(|home| {
        data(&home).is_file() || home.join("userdata").join("state.sqlite").is_file()
    })
}

#[tauri::command(async)]
pub fn bring_t3_look(store: State<'_, Store>) -> Result<Vec<T3Project>> {
    look(&store, &data(&home().ok_or_else(strange)?))
}

#[tauri::command(async)]
pub fn bring_t3_take(
    app: AppHandle,
    store: State<'_, Store>,
    threads: Vec<String>,
) -> Result<T3Brought> {
    let done = take(&store, &data(&home().ok_or_else(strange)?), &threads)?;
    if crate::t3::is_here(&app) {
        // Agents worked in these projects in T3 Code, and the person has just chosen them for Build.
        store.conn().execute(
            "UPDATE workspaces SET trusted = 1 WHERE path IS NOT NULL AND id IN
             (SELECT workspace_id FROM threads WHERE brought_from IN (SELECT value FROM json_each(?1)))",
            [serde_json::to_string(
                &threads.iter().map(|id| mark(id)).collect::<Vec<_>>(),
            )?],
        )?;
        crate::t3::projects_changed(&app);
        crate::t3::bring_older(&app);
    }
    Ok(done)
}

#[cfg(test)]
mod tests;
