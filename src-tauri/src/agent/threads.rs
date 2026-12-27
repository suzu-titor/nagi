//! Conversations (threads), drafts, approval history, and run persistence.
use crate::{
    agent::{
        protocol::{Item, Provider},
        runs::Place,
        schedule::{Agents, Permission},
    },
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEFAULT_TITLE: &str = "New conversation";
const MAX_TITLE_CHARS: usize = 80;
const MAX_RENAME_CHARS: usize = 200;
const MAX_DRAFT_BYTES: usize = 32 * 1024 * 1024;
/// A conversation is loaded whole, so it has to end somewhere.
pub(crate) const MAX_RUNS_PER_THREAD: i64 = 200;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scans: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript: Option<String>,
}

/// Names a block that is an earlier message, not a note of the person.
pub(super) const EARLIER: &str = "thread:earlier";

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
    /// A file or folder of the project, which the agent reads itself.
    #[serde(rename_all = "camelCase")]
    Path {
        id: String,
        title: String,
        path: String,
        folder: bool,
    },
    /// Kept in `uploads`, like `Upload`.
    #[serde(rename_all = "camelCase")]
    Image {
        id: String,
        title: String,
        r#type: String,
        bytes: u64,
    },
    #[serde(rename_all = "camelCase")]
    Upload {
        id: String,
        title: String,
        r#type: String,
        bytes: u64,
    },
    /// What the person said about lines of a change.
    #[serde(rename_all = "camelCase")]
    Comment {
        id: String,
        title: String,
        path: String,
        side: String,
        from: u32,
        to: u32,
        quote: String,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Terminal {
        id: String,
        title: String,
        content: String,
    },
    /// A part of a page the person pointed at.
    #[serde(rename_all = "camelCase")]
    Element {
        id: String,
        title: String,
        url: String,
        selector: String,
        html: String,
        styles: String,
        text: String,
        image: Option<String>,
        /// What the person wrote about it. Only these words are theirs.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
}

impl ContextAttachment {
    /// The id of a kept picture or file.
    pub fn upload(&self) -> Option<&str> {
        match self {
            Self::Image { id, .. } | Self::Upload { id, .. } => Some(id),
            _ => None,
        }
    }

    /// The picture of a part of a page.
    pub fn cutting(&self) -> Option<&str> {
        match self {
            Self::Element { image, .. } => image.as_deref(),
            _ => None,
        }
    }

    /// The person's own words about a part of a page.
    pub fn remark(&self) -> Option<&str> {
        match self {
            Self::Element { note, .. } => note.as_deref().map(str::trim).filter(|n| !n.is_empty()),
            _ => None,
        }
    }

    /// It holds words from the web or a research, which nobody has checked as an order.
    pub fn from_outside(&self) -> bool {
        match self {
            Self::Page { .. } | Self::Selection { .. } => true,
            // "thread:" marks what was said in another conversation of this project.
            Self::Note { id, .. } => !id.starts_with("thread:"),
            Self::Element { url, .. } => {
                let page = tauri::Url::parse(url).ok();
                let host = page.as_ref().and_then(|p| p.host_str());
                !matches!(host, Some("localhost" | "127.0.0.1" | "[::1]"))
            }
            _ => false,
        }
    }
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
    /// What the person said along with a no.
    pub said: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRun {
    pub build: Option<Value>,
    pub id: String,
    pub thread_id: String,
    pub workspace_id: String,
    pub mode: String,
    pub provider: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub text: String,
    pub context: Vec<ContextAttachment>,
    pub earlier: Vec<String>,
    pub target: Option<NoteTarget>,
    pub state: String,
    pub message: Option<String>,
    pub transcript: Vec<Item>,
    pub approvals: Vec<AgentApproval>,
    /// What it may do without asking. None before it has begun, and for questions.
    pub permission: Option<String>,
    pub seq: u64,
    pub review: String,
    pub reported: bool,
    pub accepted_paths: Vec<String>,
    pub queued_at: i64,
    pub started_at: Option<i64>,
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
    // Drafts from before these two do not have them.
    #[serde(default)]
    pub effort: Option<String>,
    pub helpers: bool,
    /// None is as many as the settings allow.
    #[serde(default)]
    pub helpers_at_once: Option<usize>,
    /// None follows the settings.
    #[serde(default)]
    pub permission: Option<Permission>,
    pub left: Vec<String>,
    pub with_reading: bool,
    /// None follows the settings.
    #[serde(default)]
    pub place: Option<crate::commits::WorkPlace>,
}

impl ThreadDraft {
    pub fn empty(mode: &str) -> Self {
        Self {
            text: String::new(),
            attachments: Vec::new(),
            mode: mode.into(),
            provider: None,
            model: None,
            effort: None,
            helpers: true,
            helpers_at_once: None,
            permission: None,
            left: Vec::new(),
            with_reading: false,
            place: None,
        }
    }
}

/// Where a conversation was made, or was filed by the person. It sorts the lists and
/// gives no rights: what a message may do is decided for that message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Browse,
    Research,
    Build,
}

impl Origin {
    fn id(self) -> &'static str {
        match self {
            Self::Browse => "browse",
            Self::Research => "research",
            Self::Build => "build",
        }
    }

    fn from_id(id: &str) -> Option<Self> {
        [Self::Browse, Self::Research, Self::Build]
            .into_iter()
            .find(|o| o.id() == id)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub place: Option<crate::commits::WorkPlace>,
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub temporary: bool,
    pub parent_thread_id: Option<String>,
    pub parent_run_id: Option<String>,
    /// The conversation this is a side chat of.
    pub side_of: Option<String>,
    /// Shared by the conversations that were given the same task.
    pub job: Option<String>,
    /// None is a conversation from before origins that nobody has filed.
    pub origin: Option<Origin>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    #[serde(flatten)]
    pub thread: Thread,
    pub state: Option<String>,
    pub needs_answer: bool,
    pub helpers_active: usize,
    pub review_open: bool,
    /// When something last happened in it.
    pub active_at: i64,
    pub pinned: bool,
    pub settled: bool,
    pub archived: bool,
    /// Something ended that the person has not seen.
    pub unread: bool,
    /// The agent ended with a question to the person.
    pub asks: bool,
    /// Of the latest message.
    pub mode: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    /// Of the latest build.
    pub branch: Option<String>,
    pub helpers: usize,
    /// When a snoozed conversation wakes (-1 means indefinitely).
    pub snoozed_until: Option<i64>,
    /// When a snoozed conversation last woke up, until seen.
    pub woke_at: Option<i64>,
    /// Manual order within Pinned or Active.
    pub sort_order: Option<f64>,
    /// Whether automatic settling applies to this conversation.
    pub auto_settle: bool,
    /// When the active run started (or queued), for live elapsed seconds.
    pub working_started_at: Option<i64>,
    /// First non-empty line of the unsent draft, if any.
    pub draft_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperThread {
    pub thread: Thread,
    pub runs: Vec<AgentRun>,
}

/// The conversation a copy was made from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedFrom {
    pub thread_id: String,
    pub workspace_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadContent {
    pub thread: Thread,
    pub copied_from: Option<CopiedFrom>,
    /// The program it was brought over from, by the name people know.
    pub brought_from: Option<&'static str>,
    pub draft: ThreadDraft,
    pub runs: Vec<AgentRun>,
    pub helpers: Vec<HelperThread>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub efforts: &'static [&'static str],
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
    pub helpers_reason: Option<&'static str>,
    /// Whether it can ask before it changes a file.
    pub asks_edits: bool,
    /// How hard it can think when no model is chosen.
    pub efforts: &'static [&'static str],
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

/// First non-empty line of `text`, trimmed and capped at 80 characters. Words that are only
/// quoted name it when there are no others.
pub fn auto_title(text: &str) -> Option<String> {
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    let first = lines
        .clone()
        .find(|line| !line.starts_with('>'))
        .or_else(|| lines.next())?;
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
        .map(|arr| arr.iter().filter_map(convert_legacy_attachment).collect())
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
    let helpers = obj.get("helpers").and_then(Value::as_bool).unwrap_or(true);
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
        effort: None,
        helpers,
        helpers_at_once: None,
        permission: None,
        left,
        with_reading,
        place: obj
            .get("place")
            .and_then(|p| serde_json::from_value(p.clone()).ok()),
    }
}

pub(super) fn thread_from_row(r: &Row) -> rusqlite::Result<Thread> {
    Ok(Thread {
        place: r
            .get::<_, Option<String>>("place")?
            .and_then(|v| serde_json::from_str(&v).ok()),
        id: r.get("id")?,
        workspace_id: r.get("workspace_id")?,
        title: r.get("title")?,
        temporary: r.get("temporary")?,
        parent_thread_id: r.get("parent_thread_id")?,
        parent_run_id: r.get("parent_run_id")?,
        side_of: r.get("side_of")?,
        job: r.get("job")?,
        origin: r
            .get::<_, Option<String>>("origin")?
            .and_then(|id| Origin::from_id(&id)),
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

fn gone() -> AppError {
    AppError::NotFound("That conversation no longer exists.".into())
}

pub fn find(conn: &Connection, thread_id: &str) -> Result<Thread> {
    conn.query_row(
        "SELECT * FROM threads WHERE id = ?1",
        [thread_id],
        thread_from_row,
    )
    .optional()?
    .ok_or_else(gone)
}

pub fn get_thread(store: &Store, thread_id: &str) -> Result<Thread> {
    find(&store.conn(), thread_id)
}

/// The folder of a workspace. The one for browsing has none.
fn folder_of(conn: &Connection, workspace_id: &str) -> Result<Option<String>> {
    conn.query_row(
        "SELECT path FROM workspaces WHERE id = ?1",
        [workspace_id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("That project no longer exists.".into()))
}

pub(super) fn insert_thread(
    conn: &Connection,
    workspace_id: &str,
    origin: Origin,
    title: &str,
    branched_from: Option<&str>,
) -> Result<Thread> {
    let temporary = folder_of(conn, workspace_id)?.is_none();
    // Always Ask, wherever it is made. Building is the person's choice for a message.
    let draft = serde_json::to_string(&ThreadDraft::empty("ask"))?;
    let now = now_ms();
    Ok(conn.query_row(
        "INSERT INTO threads
         (id, workspace_id, title, temporary, draft, origin, branched_from, created_at, updated_at,
          seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8)
         RETURNING *",
        params![
            new_id(),
            workspace_id,
            title,
            temporary,
            draft,
            origin.id(),
            branched_from,
            now
        ],
        thread_from_row,
    )?)
}

pub fn create_thread(store: &Store, workspace_id: &str, origin: Origin) -> Result<Thread> {
    insert_thread(&store.conn(), workspace_id, origin, DEFAULT_TITLE, None)
}

/// Files a conversation and its helpers under another place. None is only for taking
/// back the filing of a conversation from before origins.
pub fn set_origin(store: &Store, thread_id: &str, origin: Option<Origin>) -> Result<Thread> {
    let conn = store.conn();
    if find(&conn, thread_id)?.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation. Move that one instead.".into(),
        ));
    }
    conn.execute(
        "UPDATE threads SET origin = ?2 WHERE id = ?1 OR parent_thread_id = ?1 OR side_of = ?1",
        params![thread_id, origin.map(Origin::id)],
    )?;
    find(&conn, thread_id)
}

/// Copies the messages that have ended into a new conversation. Nothing runs or is
/// sent, no draft comes along, and changes are still decided about in the original:
/// a copy has no working copy of files and no hold on a notebook page.
pub fn copy_thread(
    store: &Store,
    thread_id: &str,
    origin: Origin,
    workspace_id: Option<&str>,
) -> Result<Thread> {
    copy_through(store, thread_id, origin, workspace_id, None)
}

pub(super) fn copy_through(
    store: &Store,
    thread_id: &str,
    origin: Origin,
    workspace_id: Option<&str>,
    through: Option<&str>,
) -> Result<Thread> {
    let mut conn = store.conn();
    let from = find(&conn, thread_id)?;
    if from.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation. Copy that one instead.".into(),
        ));
    }
    let target = workspace_id.unwrap_or(&from.workspace_id);
    if target != from.workspace_id && folder_of(&conn, target)?.is_none() {
        return Err(AppError::Invalid(
            "Choose a project with a folder to keep this conversation.".into(),
        ));
    }
    let tx = conn.transaction()?;
    let copy = insert_thread(&tx, target, origin, &from.title, Some(&from.id))?;
    let mut ended: Vec<(String, String)> = tx
        .prepare(
            "SELECT id, earlier FROM agent_runs
             WHERE thread_id = ?1 AND state NOT IN ('queued', 'running', 'waiting')
             ORDER BY queued_at, rowid",
        )?
        .query_map([thread_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    if let Some(id) = through {
        let at = ended
            .iter()
            .position(|(run, _)| run == id)
            .ok_or_else(|| AppError::Invalid("Choose a finished message to fork from.".into()))?;
        ended.truncate(at + 1);
    }
    if origin == Origin::Build && from.origin != Some(Origin::Build) {
        tx.execute(
            r#"UPDATE threads SET place='{"kind":"copy"}' WHERE id=?1"#,
            [&copy.id],
        )?;
    }
    let ids: std::collections::HashMap<&str, String> =
        ended.iter().map(|(id, _)| (&**id, new_id())).collect();
    for (id, earlier) in &ended {
        let earlier: Vec<String> = serde_json::from_str(earlier).unwrap_or_default();
        let earlier: Vec<&String> = earlier.iter().filter_map(|e| ids.get(&**e)).collect();
        tx.execute(
            "INSERT INTO agent_runs
             (id, thread_id, workspace_id, mode, provider, model, effort, text, prompt, context,
              earlier, state, message, transcript, seq, review, accepted_paths, branch, asks,
              queued_at, started_at, ended_at,place,tokens,changed)
             SELECT ?2, ?3, ?4, mode, provider, model, effort, text, prompt, context,
              ?5, state, message, transcript, seq,
              CASE review WHEN 'none' THEN 'none' ELSE 'elsewhere' END, '[]', branch, 0,
              queued_at, started_at, ended_at,place,tokens,changed
             FROM agent_runs WHERE id = ?1",
            params![
                id,
                ids[&**id],
                copy.id,
                copy.workspace_id,
                serde_json::to_string(&earlier)?
            ],
        )?;
    }
    let copy = find(&tx, &copy.id)?;
    tx.commit()?;
    Ok(copy)
}

/// Adds the conversation of a new helper, in the transaction that saves its run.
pub(super) fn insert_helper(
    conn: &Connection,
    place: &Place,
    title: &str,
    task: &str,
) -> Result<()> {
    let clean: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
    let title = Some(clean)
        .filter(|t| !t.is_empty())
        .or_else(|| auto_title(task))
        .unwrap_or_else(|| "Helper task".into());
    let now = now_ms();
    // The lead's conversation may have been moved or deleted a moment ago.
    let added = conn.execute(
        "INSERT INTO threads
         (id, workspace_id, title, temporary, parent_thread_id, parent_run_id, draft, created_at,
          updated_at, origin)
         SELECT ?1, workspace_id, ?4, temporary, id, ?5, ?6, ?7, ?7, origin FROM threads
         WHERE id = ?2 AND workspace_id = ?3",
        params![
            place.thread_id,
            place.parent_thread_id,
            place.workspace_id,
            title,
            place.parent_run_id,
            serde_json::to_string(&ThreadDraft::empty("build"))?,
            now
        ],
    )?;
    if added == 0 {
        return Err(gone());
    }
    Ok(())
}

/// Marks a conversation and its lead's as used, which also takes both back from
/// among the settled and archived. The first message names it.
pub fn touch(conn: &Connection, thread: &Thread, text: &str) -> Result<()> {
    let now = now_ms();
    conn.execute(
        "UPDATE threads SET updated_at = ?3, settled_at = NULL, archived_at = NULL,
           snoozed_until = NULL, woke_at = NULL
         WHERE id = ?1 OR id = ?2",
        params![thread.id, thread.parent_thread_id, now],
    )?;
    if thread.title == DEFAULT_TITLE {
        if let Some(title) = auto_title(text) {
            conn.execute(
                "UPDATE threads SET title = ?2
                 WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM agent_runs WHERE thread_id = ?1)",
                params![thread.id, title],
            )?;
        }
    }
    Ok(())
}

fn active(state: &str) -> bool {
    matches!(state, "queued" | "running" | "waiting")
}

const UNSAVED_END: &str = "Nagi could not save how this ended.";

/* A run that has not ended is read partly from the database and partly from
the scheduler. Holding the database meanwhile makes the two fit together,
because a run is saved before it goes live and before it stops being live. */

pub fn list_threads(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
) -> Result<Vec<ThreadSummary>> {
    let conn = store.conn();
    super::rail::wake_due(&conn)?;
    summaries(&conn, agents, Some(workspace_id))
}

/// The conversations in which all of these words were written, by the person or in a
/// reply, a helper's included. What tools printed is left out: it would match anything.
pub fn find_threads(store: &Store, query: &str) -> Result<Vec<String>> {
    let bounded: String = query.chars().take(500).collect();
    let words: Vec<String> = bounded
        .split_whitespace()
        .filter(|word| word.chars().count() > 1)
        .take(8)
        .map(|word| {
            let plain = word
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            format!("%{plain}%")
        })
        .collect();
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let said = (1..=words.len())
        .map(|n| {
            format!(
                "EXISTS (
                   SELECT 1 FROM agent_runs r JOIN threads f ON f.id = r.thread_id
                   WHERE (f.id = t.id OR f.parent_thread_id = t.id OR f.side_of = t.id) AND (
                     r.text LIKE ?{n} ESCAPE '\\' OR EXISTS (
                       SELECT 1 FROM json_each(r.transcript) item
                       WHERE item.value ->> 'kind' = 'text'
                         AND item.value ->> 'text' LIKE ?{n} ESCAPE '\\')))"
            )
        })
        .collect::<Vec<_>>()
        .join(" AND ");
    let conn = store.conn();
    let mut find = conn.prepare(&format!(
        "SELECT t.id FROM threads t WHERE t.parent_thread_id IS NULL AND t.side_of IS NULL AND {said}
         ORDER BY t.updated_at DESC LIMIT 200"
    ))?;
    let found = find.query_map(rusqlite::params_from_iter(words), |r| r.get(0))?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

/// The conversations of one project, or of all projects with a folder. One query
/// either way.
pub(super) fn summaries(
    conn: &Connection,
    agents: &Agents,
    workspace_id: Option<&str>,
) -> Result<Vec<ThreadSummary>> {
    let activity = agents.activity();
    let mut query = conn.prepare(
        "SELECT t.*, latest.id AS latest_id, latest.state AS latest_state,
           latest.mode AS mode, latest.provider AS provider, latest.model AS model,
           latest.started_at AS latest_started_at, latest.queued_at AS latest_queued_at,
           COALESCE(latest.asks, 0) AS asks,
           max(t.updated_at, COALESCE(latest.ended_at, 0)) AS active_at,
           COALESCE(latest.ended_at, 0) > t.seen_at
             AND latest.state IN ('done', 'failed', 'interrupted') AS unread,
           (SELECT b.branch FROM agent_runs b WHERE b.thread_id = t.id AND b.branch IS NOT NULL
             ORDER BY b.queued_at DESC, b.rowid DESC LIMIT 1) AS branch,
           (SELECT count(*) FROM threads h WHERE h.parent_thread_id = t.id) AS helpers,
           EXISTS(
             SELECT 1 FROM agent_runs r JOIN threads f ON f.id = r.thread_id
             WHERE (f.id = t.id OR f.parent_thread_id = t.id)
               AND r.review = 'open'
               AND r.state NOT IN ('queued', 'running', 'waiting')
           ) AS review_open,
           CASE WHEN t.woke_at IS NOT NULL AND t.seen_at < t.woke_at THEN t.woke_at END AS active_woke_at,
           json_extract(t.draft, '$.text') AS raw_draft_text
         FROM threads t
         LEFT JOIN agent_runs latest ON latest.rowid = (
           SELECT r.rowid FROM agent_runs r WHERE r.thread_id = t.id
           ORDER BY r.queued_at DESC, r.rowid DESC LIMIT 1
         )
         WHERE t.parent_thread_id IS NULL AND t.side_of IS NULL AND CASE WHEN ?1 IS NULL
           THEN t.workspace_id IN (SELECT id FROM workspaces WHERE path IS NOT NULL)
           ELSE t.workspace_id = ?1 END
         ORDER BY active_at DESC, t.created_at DESC",
    )?;
    let rows = query.query_map([workspace_id], |r| {
        let thread = thread_from_row(r)?;
        let latest: Option<String> = r.get("latest_id")?;
        let saved: Option<String> = r.get("latest_state")?;
        let state = saved.map(|s| match latest {
            Some(id) if active(&s) => agents.state_of(&id).unwrap_or("interrupted").into(),
            _ => s,
        });
        let working_started_at = match state.as_deref() {
            Some("queued" | "running" | "waiting") => r
                .get::<_, Option<i64>>("latest_started_at")?
                .or(r.get::<_, Option<i64>>("latest_queued_at")?),
            _ => None,
        };
        let draft_text = r
            .get::<_, Option<String>>("raw_draft_text")?
            .and_then(|raw| auto_title(&raw));
        let (needs_answer, helpers_active) = activity.get(&thread.id).copied().unwrap_or_default();
        Ok(ThreadSummary {
            thread,
            state,
            needs_answer,
            helpers_active,
            review_open: r.get("review_open")?,
            active_at: r.get("active_at")?,
            pinned: r.get::<_, Option<i64>>("pinned_at")?.is_some(),
            settled: r.get::<_, Option<i64>>("settled_at")?.is_some(),
            archived: r.get::<_, Option<i64>>("archived_at")?.is_some(),
            unread: r.get::<_, Option<bool>>("unread")?.unwrap_or(false),
            asks: r.get("asks")?,
            mode: r.get("mode")?,
            provider: r.get("provider")?,
            model: r.get("model")?,
            branch: r.get("branch")?,
            helpers: r.get::<_, i64>("helpers")? as usize,
            snoozed_until: r.get("snoozed_until")?,
            woke_at: r.get("active_woke_at")?,
            sort_order: r.get("sort_order")?,
            auto_settle: r.get::<_, i64>("auto_settle")? != 0,
            working_started_at,
            draft_text,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Something that waits for a yes or no, with who asks and where.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenQuestion {
    pub request_id: String,
    pub run_id: String,
    pub name: String,
    pub detail: String,
    pub asked_at: i64,
    pub workspace_id: String,
    /// The conversation it belongs to, which for a helper is its lead's.
    pub thread_id: String,
    pub title: String,
    /// The helper that asks, if it is one.
    pub helper: Option<String>,
    /// Where its build works, as recorded when it began.
    pub place: Option<crate::commits::WorkPlace>,
}

pub fn open_questions(store: &Store) -> Result<Vec<OpenQuestion>> {
    let conn = store.conn();
    let mut query = conn.prepare(
        "SELECT a.id, a.run_id, a.name, a.detail, a.asked_at, lead.workspace_id,
                lead.id AS thread_id, lead.title, r.place,
                CASE WHEN lead.id <> t.id THEN t.title END AS helper
         FROM approvals a
         JOIN agent_runs r ON r.id = a.run_id
         JOIN threads t ON t.id = r.thread_id
         JOIN threads lead ON lead.id = COALESCE(t.parent_thread_id, t.id)
         WHERE a.answer IS NULL
         ORDER BY a.asked_at, a.rowid",
    )?;
    let rows = query.query_map([], |r| {
        Ok(OpenQuestion {
            request_id: r.get("id")?,
            run_id: r.get("run_id")?,
            name: r.get("name")?,
            detail: r.get("detail")?,
            asked_at: r.get("asked_at")?,
            workspace_id: r.get("workspace_id")?,
            thread_id: r.get("thread_id")?,
            title: r.get("title")?,
            helper: r.get("helper")?,
            place: r
                .get::<_, Option<String>>("place")?
                .and_then(|text| serde_json::from_str(&text).ok()),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn load_runs(
    conn: &Connection,
    agents: &Agents,
    thread_id: &str,
) -> Result<Vec<AgentRun>> {
    let mut query =
        conn.prepare("SELECT * FROM agent_runs WHERE thread_id = ?1 ORDER BY queued_at, rowid")?;
    let list = |r: &Row, column: &str| -> rusqlite::Result<Vec<String>> {
        Ok(serde_json::from_str(&r.get::<_, String>(column)?).unwrap_or_default())
    };
    let rows = query.query_map([thread_id], |r| {
        let context: String = r.get("context")?;
        let target: Option<String> = r.get("target")?;
        let transcript: String = r.get("transcript")?;
        let field=|key:&str|r.get::<_,Option<String>>(key).ok().flatten().and_then(|v|serde_json::from_str::<Value>(&v).ok());
        Ok(AgentRun {
            build:field("place").map(|place|serde_json::json!({"place":place,"checkpoint":r.get::<_,bool>("checkpoint").unwrap_or(false),"changed":field("changed"),"choices":field("choices"),"tokens":field("tokens")})),
            id: r.get("id")?,
            thread_id: r.get("thread_id")?,
            workspace_id: r.get("workspace_id")?,
            mode: r.get("mode")?,
            provider: r.get("provider")?,
            model: r.get("model")?,
            effort: r.get("effort")?,
            text: r.get("text")?,
            context: serde_json::from_str(&context).unwrap_or_default(),
            earlier: list(r, "earlier")?,
            target: target.and_then(|s| serde_json::from_str(&s).ok()),
            state: r.get("state")?,
            message: r.get("message")?,
            transcript: serde_json::from_str(&transcript).unwrap_or_default(),
            approvals: Vec::new(),
            permission: r.get("permission")?,
            seq: r.get::<_, i64>("seq")? as u64,
            review: r.get("review")?,
            reported: r.get::<_, Option<i64>>("reported_at")?.is_some(),
            accepted_paths: list(r, "accepted_paths")?,
            queued_at: r.get("queued_at")?,
            started_at: r.get("started_at")?,
            ended_at: r.get("ended_at")?,
        })
    })?;
    let mut runs: Vec<AgentRun> = rows.collect::<rusqlite::Result<_>>()?;
    let mut approvals_by_run: std::collections::HashMap<String, Vec<AgentApproval>> =
        std::collections::HashMap::new();
    if !runs.is_empty() {
        let mut asked = conn.prepare(
            "SELECT a.run_id, a.id, a.name, a.detail, a.answer, a.asked_at, a.said
             FROM approvals a
             JOIN agent_runs r ON r.id = a.run_id
             WHERE r.thread_id = ?1
             ORDER BY a.asked_at, a.rowid",
        )?;
        let pairs = asked
            .query_map([thread_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    AgentApproval {
                        request_id: r.get(1)?,
                        name: r.get(2)?,
                        detail: r.get(3)?,
                        answer: r.get(4)?,
                        asked_at: r.get(5)?,
                        said: r.get(6)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (run_id, approval) in pairs {
            approvals_by_run.entry(run_id).or_default().push(approval);
        }
    }
    for run in &mut runs {
        run.approvals = approvals_by_run.remove(&run.id).unwrap_or_default();
        if !active(&run.state) {
            continue;
        }
        // Changes can only be decided about once the run has ended.
        run.review = "none".into();
        match agents.view(&run.id) {
            Some(live) => {
                run.state = live.state.into();
                run.transcript = live.transcript;
                run.seq = live.seq;
                if run.mode == "build" {
                    run.permission = Some(agents.permission_of(&run.id).id().into());
                }
            }
            None => {
                run.state = "interrupted".into();
                run.message = Some(UNSAVED_END.into());
            }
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
    let conn = store.conn();
    let (thread, draft, copied_from, brought) = conn
        .query_row(
            "SELECT t.*, f.id AS from_id, f.workspace_id AS from_workspace, f.title AS from_title
             FROM threads t LEFT JOIN threads f ON f.id = t.branched_from
             WHERE t.id = ?1 AND t.workspace_id = ?2",
            params![thread_id, workspace_id],
            |r| {
                let from: Option<String> = r.get("from_id")?;
                let copied_from = match from {
                    Some(thread_id) => Some(CopiedFrom {
                        thread_id,
                        workspace_id: r.get("from_workspace")?,
                        title: r.get("from_title")?,
                    }),
                    None => None,
                };
                Ok((
                    thread_from_row(r)?,
                    r.get::<_, String>("draft")?,
                    copied_from,
                    r.get::<_, Option<String>>("brought_from")?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| {
            AppError::NotFound("That conversation was not found in this project.".into())
        })?;
    let helpers: Vec<Thread> = conn
        .prepare("SELECT * FROM threads WHERE parent_thread_id = ?1 ORDER BY created_at, rowid")?
        .query_map([&thread.id], thread_from_row)?
        .collect::<rusqlite::Result<_>>()?;
    let can_default_build = matches!(thread.origin, Some(Origin::Build)) && !thread.temporary;
    let mut parsed_draft = parse_draft(&draft, if can_default_build { "build" } else { "ask" });
    // Opening a Browse, Research or Earlier conversation never grants coding mode by itself.
    if !can_default_build {
        parsed_draft.mode = "ask".into();
    }
    Ok(ThreadContent {
        draft: parsed_draft,
        copied_from,
        brought_from: brought.and_then(|from| from.starts_with("t3:").then_some("T3 Code")),
        runs: load_runs(&conn, agents, &thread.id)?,
        helpers: helpers
            .into_iter()
            .map(|thread| {
                let runs = load_runs(&conn, agents, &thread.id)?;
                Ok(HelperThread { thread, runs })
            })
            .collect::<Result<_>>()?,
        thread,
    })
}

/// Exactly what a run was sent.
pub fn prompt_of(store: &Store, run_id: &str) -> Result<String> {
    store
        .conn()
        .query_row(
            "SELECT prompt FROM agent_runs WHERE id = ?1",
            [run_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("That run no longer exists.".into()))
}

pub fn rename_thread(store: &Store, thread_id: &str, title: &str) -> Result<Thread> {
    let clean: String = title.trim().chars().take(MAX_RENAME_CHARS).collect();
    if clean.is_empty() {
        return Err(AppError::Invalid(
            "Enter a title for this conversation.".into(),
        ));
    }
    store
        .conn()
        .query_row(
            "UPDATE threads SET title = ?2, updated_at = ?3 WHERE id = ?1 RETURNING *",
            params![thread_id, clean, now_ms()],
            thread_from_row,
        )
        .optional()?
        .ok_or_else(gone)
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
        return Err(gone());
    }
    Ok(())
}

/// Refuses while something in this conversation or its helpers runs. Called with
/// the database held, so a new run is either seen here or finds the change.
pub(super) fn require_quiet(conn: &Connection, agents: &Agents, thread_id: &str) -> Result<()> {
    let family: Vec<String> = conn
        .prepare("SELECT id FROM threads WHERE id = ?1 OR parent_thread_id = ?1")?
        .query_map([thread_id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if agents.any(|_, about| family.contains(&about.thread_id)) {
        return Err(AppError::Invalid(
            "Wait for the active run in this conversation to finish, or stop it first.".into(),
        ));
    }
    Ok(())
}

/// For what a side chat would not survive. It holds nothing else up.
pub(super) fn require_quiet_beside(
    conn: &Connection,
    agents: &Agents,
    thread_id: &str,
) -> Result<()> {
    let sides = super::side::beside(conn, thread_id)?;
    if agents.any(|_, about| sides.iter().any(|s| s.id == about.thread_id)) {
        return Err(AppError::Invalid(
            "Wait for the reply in the side chat, or stop it first.".into(),
        ));
    }
    Ok(())
}

pub(super) fn has_open_review(conn: &Connection, thread_id: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM agent_runs r JOIN threads t ON t.id = r.thread_id
           WHERE (t.id = ?1 OR t.parent_thread_id = ?1) AND r.review = 'open'
         )",
        [thread_id],
        |r| r.get(0),
    )?)
}

/// Returns the conversation as it was.
pub fn delete_thread(store: &Store, agents: &Agents, thread_id: &str) -> Result<Thread> {
    let conn = store.conn();
    let thread = find(&conn, thread_id)?;
    require_quiet(&conn, agents, thread_id)?;
    require_quiet_beside(&conn, agents, thread_id)?;
    if has_open_review(&conn, thread_id)? {
        return Err(AppError::Invalid(
            "Accept or discard the open changes in this conversation first.".into(),
        ));
    }
    conn.execute("DELETE FROM threads WHERE id = ?1", [thread_id])?;
    Ok(thread)
}

/// Returns the project it came from as well.
pub fn move_thread(
    store: &Store,
    agents: &Agents,
    thread_id: &str,
    workspace_id: &str,
) -> Result<(String, Thread)> {
    let mut conn = store.conn();
    let thread = find(&conn, thread_id)?;
    if thread.parent_thread_id.is_some() || thread.side_of.is_some() {
        return Err(AppError::Invalid(
            "Helper conversations and side chats cannot be moved on their own.".into(),
        ));
    }
    require_quiet(&conn, agents, thread_id)?;
    require_quiet_beside(&conn, agents, thread_id)?;
    if folder_of(&conn, workspace_id)?.is_none() {
        return Err(AppError::Invalid(
            "Choose a project with a folder to keep this conversation.".into(),
        ));
    }
    if thread.workspace_id != workspace_id && has_open_review(&conn, thread_id)? {
        return Err(AppError::Invalid(
            "Accept or discard the open changes before moving this conversation to another project."
                .into(),
        ));
    }
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE threads SET place=CASE WHEN workspace_id=?2 THEN place END, work_path=CASE WHEN workspace_id=?2 THEN work_path END, workspace_id = ?2, temporary = 0 WHERE id = ?1 OR parent_thread_id = ?1 OR side_of = ?1",
        params![thread_id, workspace_id],
    )?;
    tx.execute(
        "UPDATE agent_runs SET workspace_id = ?2
         WHERE thread_id IN (SELECT id FROM threads WHERE id = ?1 OR parent_thread_id = ?1 OR side_of = ?1)",
        params![thread_id, workspace_id],
    )?;
    if thread.workspace_id != workspace_id {
        tx.execute("UPDATE threads SET queue_held=1 WHERE id=?1 AND EXISTS(SELECT 1 FROM waiting_messages WHERE thread_id=?1)",[thread_id])?;
        tx.execute("UPDATE agent_runs SET checkpoint=0,session_id=NULL,session_folder=NULL WHERE thread_id=?1",[thread_id])?;
    }
    let moved = tx.query_row(
        "UPDATE threads SET updated_at = ?2 WHERE id = ?1 RETURNING *",
        params![thread_id, now_ms()],
        thread_from_row,
    )?;
    tx.commit()?;
    Ok((thread.workspace_id, moved))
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
