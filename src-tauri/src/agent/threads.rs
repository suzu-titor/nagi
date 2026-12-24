//! Conversations (threads), drafts, approval history, and run persistence.
use crate::{
    agent::{
        protocol::{Item, Provider},
        schedule::{Agents, LiveSnapshot},
    },
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const DEFAULT_TITLE: &str = "New conversation";
const MAX_TITLE_CHARS: usize = 80;
const MAX_RENAME_CHARS: usize = 200;
const MAX_DRAFT_BYTES: usize = 32 * 1024 * 1024;
const MAX_RUNS_PER_THREAD: usize = 100;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSource {
    pub url: String,
    pub title: String,
    pub captured_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSource {
    pub id: String,
    pub url: String,
    pub title: String,
    pub captured_at: i64,
    pub excerpt: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBlock {
    pub id: String,
    pub kind: String,
    pub level: Option<u8>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageOmitted {
    pub truncated: bool,
    pub frames: u32,
    pub fields: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ContextAttachment {
    #[serde(rename_all = "camelCase")]
    Page {
        id: String,
        title: String,
        label: String,
        source: NoteSource,
        tab_id: String,
        blocks: Vec<PageBlock>,
        omitted: PageOmitted,
    },
    #[serde(rename_all = "camelCase")]
    Selection {
        id: String,
        title: String,
        label: String,
        source: NoteSource,
        tab_id: String,
        blocks: Vec<PageBlock>,
        omitted: PageOmitted,
    },
    #[serde(rename_all = "camelCase")]
    Note {
        id: String,
        title: String,
        content: String,
        sources: Vec<PageSource>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        part: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    File {
        id: String,
        title: String,
        path: String,
        content: String,
    },
    #[serde(rename_all = "camelCase")]
    Result {
        id: String,
        title: String,
        content: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTarget {
    pub note_id: String,
    pub original: String,
    pub action: String,
    pub outcome: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentApproval {
    pub request_id: String,
    pub name: String,
    pub detail: String,
    pub answer: Option<String>,
    pub asked_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRun {
    pub id: String,
    pub thread_id: String,
    pub workspace_id: String,
    pub mode: String,
    pub provider: String,
    pub model: Option<String>,
    pub text: String,
    pub prompt: String,
    pub context: Vec<ContextAttachment>,
    pub target: Option<NoteTarget>,
    pub state: String,
    pub message: Option<String>,
    pub transcript: Vec<Item>,
    pub approvals: Vec<AgentApproval>,
    pub seq: u64,
    pub review: String,
    pub accepted_paths: Vec<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDraft {
    pub text: String,
    pub attachments: Vec<ContextAttachment>,
    pub mode: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub helpers: bool,
    pub left: Vec<String>,
    pub with_reading: bool,
}

impl ThreadDraft {
    pub fn empty(mode: &str) -> Self {
        Self {
            text: String::new(),
            attachments: Vec::new(),
            mode: mode.into(),
            provider: None,
            model: None,
            helpers: false,
            left: Vec::new(),
            with_reading: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub temporary: bool,
    pub parent_thread_id: Option<String>,
    pub parent_run_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    #[serde(flatten)]
    pub thread: Thread,
    pub state: Option<String>,
    pub review_open: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperThread {
    pub thread: Thread,
    pub runs: Vec<AgentRun>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadContent {
    pub thread: Thread,
    pub draft: ThreadDraft,
    pub runs: Vec<AgentRun>,
    pub helpers: Vec<HelperThread>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: &'static str,
    pub name: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub available: bool,
    pub version: Option<String>,
    pub reason: Option<String>,
    pub reading_reason: Option<String>,
    pub models: Vec<ModelInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalFile {
    pub path: String,
    pub status: String,
    pub fit: &'static str,
    pub also_in: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProposal {
    pub run_id: String,
    pub files: Vec<ProposalFile>,
    pub diff: String,
}

pub fn validate_note_target(target: &NoteTarget) -> Result<()> {
    if !matches!(
        target.action.as_str(),
        "rewrite" | "brief" | "summary" | "explain" | "compare" | "ask"
    ) {
        return Err(AppError::Invalid("Unknown note action.".into()));
    }
    validate_outcome(&target.outcome)
}

pub fn validate_outcome(outcome: &str) -> Result<()> {
    if matches!(outcome, "open" | "replaced" | "inserted" | "dismissed") {
        Ok(())
    } else {
        Err(AppError::Invalid("Unknown note outcome.".into()))
    }
}

pub fn validate_draft(draft: &ThreadDraft) -> Result<()> {
    if !matches!(draft.mode.as_str(), "ask" | "build") {
        return Err(AppError::Invalid("Choose ask or build mode.".into()));
    }
    if let Some(p) = draft.provider.as_deref() {
        if Provider::from_id(p).is_none() {
            return Err(AppError::Invalid("Unknown agent.".into()));
        }
    }
    Ok(())
}

/// First non-empty line of `text`, trimmed and capped at 80 characters.
pub fn auto_title(text: &str) -> Option<String> {
    let first = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let clipped: String = first.chars().take(MAX_TITLE_CHARS).collect();
    (!clipped.is_empty()).then_some(clipped)
}

fn convert_legacy_attachment(item: &Value) -> Option<ContextAttachment> {
    if let Ok(att) = serde_json::from_value::<ContextAttachment>(item.clone()) {
        return Some(att);
    }
    let kind = item.get("kind").and_then(Value::as_str)?;
    let id = item
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("item")
        .to_string();
    let title = item
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    match kind {
        "note" | "selection" => {
            let content = item.get("content").and_then(Value::as_str)?.to_string();
            let sources = match item.get("source").and_then(Value::as_object) {
                Some(src) => {
                    let url = src.get("url").and_then(Value::as_str).unwrap_or("");
                    let stitle = src.get("title").and_then(Value::as_str).unwrap_or("");
                    let captured_at = src.get("capturedAt").and_then(Value::as_i64).unwrap_or(0);
                    vec![PageSource {
                        id: "source1".into(),
                        url: url.into(),
                        title: stitle.into(),
                        captured_at,
                        excerpt: None,
                    }]
                }
                None => vec![],
            };
            Some(ContextAttachment::Note {
                id,
                title,
                content,
                sources,
                part: None,
            })
        }
        "file" => Some(ContextAttachment::File {
            id,
            title,
            path: item.get("path").and_then(Value::as_str)?.to_string(),
            content: item.get("content").and_then(Value::as_str)?.to_string(),
        }),
        "result" => Some(ContextAttachment::Result {
            id,
            title,
            content: item.get("content").and_then(Value::as_str)?.to_string(),
        }),
        _ => None,
    }
}

/// Parses a stored draft tolerantly, converting legacy shapes and never failing
/// to open a thread because of an old or damaged draft.
pub fn parse_draft(raw: &str, default_mode: &str) -> ThreadDraft {
    if let Ok(draft) = serde_json::from_str::<ThreadDraft>(raw) {
        if matches!(draft.mode.as_str(), "ask" | "build") {
            return draft;
        }
    }
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return ThreadDraft::empty(default_mode);
    };
    let Some(obj) = v.as_object() else {
        return ThreadDraft::empty(default_mode);
    };
    let text = obj
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let attachments = obj
        .get("attachments")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(convert_legacy_attachment)
                .collect()
        })
        .unwrap_or_default();
    let mode = obj
        .get("mode")
        .and_then(Value::as_str)
        .filter(|m| matches!(*m, "ask" | "build"))
        .unwrap_or(default_mode)
        .to_string();
    let provider = obj
        .get("provider")
        .and_then(Value::as_str)
        .filter(|p| Provider::from_id(p).is_some())
        .map(String::from);
    let model = obj.get("model").and_then(Value::as_str).map(String::from);
    let helpers = obj
        .get("helpers")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut left: Vec<String> = obj
        .get("left")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    if left.is_empty() {
        if let Some(detached) = obj
            .get("detachedRunId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            left.push(detached.into());
        }
    }
    let with_reading = obj
        .get("withReading")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    ThreadDraft {
        text,
        attachments,
        mode,
        provider,
        model,
        helpers,
        left,
        with_reading,
    }
}

fn thread_from_row(r: &Row) -> rusqlite::Result<Thread> {
    Ok(Thread {
        id: r.get("id")?,
        workspace_id: r.get("workspace_id")?,
        title: r.get("title")?,
        temporary: r.get("temporary")?,
        parent_thread_id: r.get("parent_thread_id")?,
        parent_run_id: r.get("parent_run_id")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

pub fn get_thread(store: &Store, thread_id: &str) -> Result<Thread> {
    store
        .conn()
        .query_row("SELECT * FROM threads WHERE id = ?1", [thread_id], thread_from_row)
        .optional()?
        .ok_or_else(|| AppError::NotFound("That conversation no longer exists.".into()))
}

pub fn create_thread(store: &Store, workspace_id: &str) -> Result<Thread> {
    let conn = store.conn();
    let path: Option<Option<String>> = conn
        .query_row(
            "SELECT path FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    let path = path.ok_or_else(|| AppError::NotFound("That workspace no longer exists.".into()))?;
    let temporary = path.is_none();
    let default_mode = if temporary { "ask" } else { "build" };
    let draft = serde_json::to_string(&ThreadDraft::empty(default_mode))?;
    let id = new_id();
    let now = now_ms();
    Ok(conn.query_row(
        "INSERT INTO threads (id, workspace_id, title, temporary, parent_thread_id, parent_run_id, draft, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, NULL, NULL, ?5, ?6, ?6)
         RETURNING *",
        params![id, workspace_id, DEFAULT_TITLE, temporary, draft, now],
        thread_from_row,
    )?)
}

pub fn create_helper_thread(
    store: &Store,
    workspace_id: &str,
    parent_thread_id: &str,
    parent_run_id: Option<&str>,
    title: &str,
) -> Result<Thread> {
    let clean: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
    let title = if clean.is_empty() {
        "Helper task".to_string()
    } else {
        clean
    };
    let draft = serde_json::to_string(&ThreadDraft::empty("build"))?;
    let id = new_id();
    let now = now_ms();
    let conn = store.conn();
    let thread = conn.query_row(
        "INSERT INTO threads (id, workspace_id, title, temporary, parent_thread_id, parent_run_id, draft, created_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?7)
         RETURNING *",
        params![id, workspace_id, title, parent_thread_id, parent_run_id, draft, now],
        thread_from_row,
    )?;
    let _ = conn.execute(
        "UPDATE threads SET updated_at = ?2 WHERE id = ?1",
        params![parent_thread_id, now],
    );
    Ok(thread)
}

pub fn maybe_auto_title(store: &Store, thread_id: &str, text: &str) -> Result<()> {
    let conn = store.conn();
    let now = now_ms();
    let current: Option<String> = conn
        .query_row(
            "SELECT title FROM threads WHERE id = ?1",
            [thread_id],
            |r| r.get(0),
        )
        .optional()?;
    let run_count: i64 = conn.query_row(
        "SELECT count(*) FROM agent_runs WHERE thread_id = ?1",
        [thread_id],
        |r| r.get(0),
    )?;
    if run_count == 0 && current.as_deref() == Some(DEFAULT_TITLE) {
        if let Some(title) = auto_title(text) {
            conn.execute(
                "UPDATE threads SET title = ?2, updated_at = ?3 WHERE id = ?1",
                params![thread_id, title, now],
            )?;
            return Ok(());
        }
    }
    conn.execute(
        "UPDATE threads SET updated_at = ?2 WHERE id = ?1",
        params![thread_id, now],
    )?;
    Ok(())
}

pub fn list_threads(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
) -> Result<Vec<ThreadSummary>> {
    // Taken before reading SQLite so a run that finishes meanwhile is read as finished.
    let live = agents.live_snapshot();
    let conn = store.conn();
    let mut query = conn.prepare(
        "SELECT t.*,
           (SELECT r.id FROM agent_runs r WHERE r.thread_id = t.id ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1) AS latest_run_id,
           (SELECT r.state FROM agent_runs r WHERE r.thread_id = t.id ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1) AS latest_state,
           EXISTS(
             SELECT 1 FROM agent_runs r
             WHERE (r.thread_id = t.id OR r.thread_id IN (SELECT h.id FROM threads h WHERE h.parent_thread_id = t.id))
               AND r.review = 'open'
               AND r.state NOT IN ('queued', 'running', 'waiting')
           ) AS review_open
         FROM threads t
         WHERE t.workspace_id = ?1 AND t.parent_thread_id IS NULL
         ORDER BY t.updated_at DESC, t.created_at DESC",
    )?;
    let rows = query.query_map([workspace_id], |r| {
        let thread = thread_from_row(r)?;
        let latest_run_id: Option<String> = r.get("latest_run_id")?;
        let db_state: Option<String> = r.get("latest_state")?;
        let review_open: bool = r.get("review_open")?;
        Ok((thread, latest_run_id, db_state, review_open))
    })?;
    let mut out = Vec::new();
    for item in rows {
        let (thread, latest_run_id, db_state, review_open) = item?;
        let state = match (latest_run_id.as_deref(), db_state) {
            (Some(rid), Some(s)) if matches!(s.as_str(), "queued" | "running" | "waiting") => {
                if let Some(snap) = live.get(rid) {
                    Some(snap.state.to_string())
                } else {
                    Some(s)
                }
            }
            (_, s) => s,
        };
        out.push(ThreadSummary {
            thread,
            state,
            review_open,
        });
    }
    Ok(out)
}

fn load_thread_runs(
    conn: &rusqlite::Connection,
    thread_id: &str,
    live: &HashMap<String, LiveSnapshot>,
) -> Result<Vec<AgentRun>> {
    let mut query = conn.prepare(
        "SELECT id, thread_id, workspace_id, mode, provider, model, text, prompt, context, target,
                state, message, transcript, review, accepted_paths, started_at, ended_at
         FROM (
           SELECT id, thread_id, workspace_id, mode, provider, model, text, prompt, context, target,
                  state, message, transcript, review, accepted_paths, started_at, ended_at, rowid
           FROM agent_runs
           WHERE thread_id = ?1
           ORDER BY started_at DESC, rowid DESC
           LIMIT ?2
         )
         ORDER BY started_at ASC, rowid ASC",
    )?;
    let rows = query.query_map(params![thread_id, MAX_RUNS_PER_THREAD as i64], |r| {
        let context_raw: String = r.get(8)?;
        let target_raw: Option<String> = r.get(9)?;
        let transcript_raw: String = r.get(12)?;
        let accepted_raw: String = r.get(14)?;
        Ok(AgentRun {
            id: r.get(0)?,
            thread_id: r.get(1)?,
            workspace_id: r.get(2)?,
            mode: r.get(3)?,
            provider: r.get(4)?,
            model: r.get(5)?,
            text: r.get(6)?,
            prompt: r.get(7)?,
            context: serde_json::from_str(&context_raw).unwrap_or_default(),
            target: target_raw.and_then(|s| serde_json::from_str(&s).ok()),
            state: r.get(10)?,
            message: r.get(11)?,
            transcript: serde_json::from_str(&transcript_raw).unwrap_or_default(),
            approvals: Vec::new(),
            seq: 0,
            review: r.get(13)?,
            accepted_paths: serde_json::from_str(&accepted_raw).unwrap_or_default(),
            started_at: r.get(15)?,
            ended_at: r.get(16)?,
        })
    })?;
    let mut runs: Vec<AgentRun> = rows.collect::<rusqlite::Result<_>>()?;
    let mut app_query = conn.prepare(
        "SELECT id, name, detail, answer, asked_at
         FROM approvals
         WHERE run_id = ?1
         ORDER BY asked_at ASC, rowid ASC",
    )?;
    for run in &mut runs {
        let app_rows = app_query.query_map([&run.id], |r| {
            Ok(AgentApproval {
                request_id: r.get(0)?,
                name: r.get(1)?,
                detail: r.get(2)?,
                answer: r.get(3)?,
                asked_at: r.get(4)?,
            })
        })?;
        run.approvals = app_rows.collect::<rusqlite::Result<_>>()?;
        if matches!(run.state.as_str(), "queued" | "running" | "waiting") {
            if let Some(snap) = live.get(&run.id) {
                run.state = snap.state.to_string();
                run.transcript = snap.transcript.clone();
                run.seq = snap.seq;
            }
            // Changes are only reviewable once a run finishes.
            run.review = "none".into();
        }
    }
    Ok(runs)
}

pub fn open_thread(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
    thread_id: &str,
) -> Result<ThreadContent> {
    let live = agents.live_snapshot();
    let conn = store.conn();
    let row = conn
        .query_row(
            "SELECT id, workspace_id, title, temporary, parent_thread_id, parent_run_id, draft, created_at, updated_at
             FROM threads
             WHERE id = ?1 AND workspace_id = ?2",
            params![thread_id, workspace_id],
            |r| Ok((thread_from_row(r)?, r.get::<_, String>("draft")?)),
        )
        .optional()?;
    let Some((thread, draft_raw)) = row else {
        return Err(AppError::NotFound("That conversation was not found in this project.".into()));
    };
    let default_mode = if thread.temporary { "ask" } else { "build" };
    let draft = parse_draft(&draft_raw, default_mode);
    let runs = load_thread_runs(&conn, &thread.id, &live)?;
    let mut helpers = Vec::new();
    if thread.parent_thread_id.is_none() {
        let mut hq = conn.prepare(
            "SELECT * FROM threads
             WHERE parent_thread_id = ?1 AND workspace_id = ?2
             ORDER BY created_at ASC, rowid ASC",
        )?;
        let helper_threads: Vec<Thread> = hq
            .query_map(params![&thread.id, workspace_id], thread_from_row)?
            .collect::<rusqlite::Result<_>>()?;
        for ht in helper_threads {
            let hruns = load_thread_runs(&conn, &ht.id, &live)?;
            helpers.push(HelperThread {
                thread: ht,
                runs: hruns,
            });
        }
    }
    Ok(ThreadContent {
        thread,
        draft,
        runs,
        helpers,
    })
}

pub fn rename_thread(store: &Store, thread_id: &str, title: &str) -> Result<Thread> {
    let clean: String = title.trim().chars().take(MAX_RENAME_CHARS).collect();
    if clean.is_empty() {
        return Err(AppError::Invalid("Enter a title for this conversation.".into()));
    }
    store
        .conn()
        .query_row(
            "UPDATE threads SET title = ?2, updated_at = ?3 WHERE id = ?1 RETURNING *",
            params![thread_id, clean, now_ms()],
            thread_from_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("That conversation no longer exists.".into()))
}

pub fn save_draft(store: &Store, thread_id: &str, draft: &ThreadDraft) -> Result<()> {
    validate_draft(draft)?;
    let raw = serde_json::to_string(draft)?;
    if raw.len() > MAX_DRAFT_BYTES {
        return Err(AppError::Invalid("That draft is too large to save.".into()));
    }
    let changed = store.conn().execute(
        "UPDATE threads SET draft = ?2 WHERE id = ?1",
        params![thread_id, raw],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("That conversation no longer exists.".into()));
    }
    Ok(())
}

fn family_thread_ids(conn: &rusqlite::Connection, thread_id: &str) -> Result<Vec<String>> {
    let mut ids = vec![thread_id.to_string()];
    let mut q = conn.prepare("SELECT id FROM threads WHERE parent_thread_id = ?1")?;
    let rows = q.query_map([thread_id], |r| r.get::<_, String>(0))?;
    for id in rows {
        ids.push(id?);
    }
    Ok(ids)
}

pub fn delete_thread(store: &Store, agents: &Agents, thread_id: &str) -> Result<String> {
    let (workspace_id, family) = {
        let conn = store.conn();
        let ws: Option<String> = conn
            .query_row(
                "SELECT workspace_id FROM threads WHERE id = ?1",
                [thread_id],
                |r| r.get(0),
            )
            .optional()?;
        let ws = ws.ok_or_else(|| AppError::NotFound("That conversation no longer exists.".into()))?;
        let family = family_thread_ids(&conn, thread_id)?;
        (ws, family)
    };
    if agents.has_active_in_threads(&family) {
        return Err(AppError::Invalid(
            "Wait for the active run in this conversation to finish, or stop it first.".into(),
        ));
    }
    let conn = store.conn();
    let has_open_review: bool = conn.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM agent_runs
           WHERE (thread_id = ?1 OR thread_id IN (SELECT id FROM threads WHERE parent_thread_id = ?1))
             AND review = 'open'
         )",
        [thread_id],
        |r| r.get(0),
    )?;
    if has_open_review {
        return Err(AppError::Invalid(
            "Accept or discard the open changes in this conversation first.".into(),
        ));
    }
    conn.execute("DELETE FROM threads WHERE id = ?1", [thread_id])?;
    Ok(workspace_id)
}

pub fn move_thread(
    store: &Store,
    agents: &Agents,
    thread_id: &str,
    target_workspace_id: &str,
) -> Result<(String, Thread)> {
    let (old_workspace_id, family, parent_thread_id) = {
        let conn = store.conn();
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT workspace_id, parent_thread_id FROM threads WHERE id = ?1",
                [thread_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (ws, parent) =
            row.ok_or_else(|| AppError::NotFound("That conversation no longer exists.".into()))?;
        let family = family_thread_ids(&conn, thread_id)?;
        (ws, family, parent)
    };
    if parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "Helper conversations cannot be moved on their own.".into(),
        ));
    }
    if agents.has_active_in_threads(&family) {
        return Err(AppError::Invalid(
            "Wait for the active run in this conversation to finish, or stop it first.".into(),
        ));
    }
    let mut conn = store.conn();
    let target_path: Option<Option<String>> = conn
        .query_row(
            "SELECT path FROM workspaces WHERE id = ?1",
            [target_workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    let target_path =
        target_path.ok_or_else(|| AppError::NotFound("That project no longer exists.".into()))?;
    if target_path.is_none() {
        return Err(AppError::Invalid(
            "Choose a project with a folder to keep this conversation.".into(),
        ));
    }
    if old_workspace_id != target_workspace_id {
        let has_open_review: bool = conn.query_row(
            "SELECT EXISTS(
               SELECT 1 FROM agent_runs
               WHERE (thread_id = ?1 OR thread_id IN (SELECT id FROM threads WHERE parent_thread_id = ?1))
                 AND review = 'open'
             )",
            [thread_id],
            |r| r.get(0),
        )?;
        if has_open_review {
            return Err(AppError::Invalid(
                "Accept or discard the open changes before moving this conversation to another project.".into(),
            ));
        }
    }
    let tx = conn.transaction()?;
    let now = now_ms();
    let moved = tx.query_row(
        "UPDATE threads SET workspace_id = ?2, temporary = 0, updated_at = ?3 WHERE id = ?1 RETURNING *",
        params![thread_id, target_workspace_id, now],
        thread_from_row,
    )?;
    tx.execute(
        "UPDATE threads SET workspace_id = ?2, temporary = 0 WHERE parent_thread_id = ?1",
        params![thread_id, target_workspace_id],
    )?;
    tx.execute(
        "UPDATE agent_runs SET workspace_id = ?2
         WHERE thread_id = ?1 OR thread_id IN (SELECT id FROM threads WHERE parent_thread_id = ?1)",
        params![thread_id, target_workspace_id],
    )?;
    tx.commit()?;
    Ok((old_workspace_id, moved))
}

pub fn set_run_outcome(store: &Store, run_id: &str, outcome: &str) -> Result<(String, String)> {
    validate_outcome(outcome)?;
    let conn = store.conn();
    let row: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT workspace_id, thread_id, target FROM agent_runs WHERE id = ?1",
            [run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((workspace_id, thread_id, target_raw)) = row else {
        return Err(AppError::NotFound("That run no longer exists.".into()));
    };
    let Some(target_raw) = target_raw else {
        return Err(AppError::Invalid(
            "This reply is not linked to a note.".into(),
        ));
    };
    let mut target: NoteTarget = serde_json::from_str(&target_raw)?;
    target.outcome = outcome.into();
    conn.execute(
        "UPDATE agent_runs SET target = ?2 WHERE id = ?1",
        params![run_id, serde_json::to_string(&target)?],
    )?;
    Ok((workspace_id, thread_id))
}
