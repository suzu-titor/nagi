//! Build: the open source T3 Code (MIT, by T3 Tools Inc.), changed by the patches in
//! `vendor/t3code`. Its server runs beside Nagi and its page is shown in a view of its own, which
//! has no capability and reaches nothing of Nagi. `src/features/t3` is the other half.
mod ahead;
mod asks;
mod assistants;
mod keys;
#[cfg_attr(feature = "cef", path = "cef/t3.rs")]
mod native;
mod older;
mod page;
mod server;
mod sync;
mod view;

use crate::{
    browser::Bounds,
    error::{AppError, Result},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tauri::AppHandle;

pub(crate) use ahead::begin as prepare_ahead;
pub(crate) use asks::{may_search, project_asking, May};
pub(crate) use older::bring as bring_older;
pub(crate) use page::is_copy;
pub(crate) use server::{busy, close, is_here, projects_changed, require_idle, Server};
pub(crate) use view::{hide_now, View, VIEW};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThreadState {
    Idle,
    Working,
    Permission,
    Question,
    Failed,
    Done,
}

impl ThreadState {
    /// Its turn is not over: the agent works, or stands still until it has an answer.
    pub fn is_open(self) -> bool {
        matches!(self, Self::Working | Self::Permission | Self::Question)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    id: String,
    workspace_id: Option<String>,
    title: String,
    state: ThreadState,
    /// The file that "Open page" shows, for `t3_page`.
    #[serde(default)]
    page: Option<String>,
    /// What waits for the person. Of now only: after a start the service says it again.
    #[serde(default, skip_deserializing)]
    asks: Vec<Value>,
    /// Nothing in it waits for a yes.
    #[serde(default, skip_deserializing)]
    full: bool,
    unread: bool,
    settled: bool,
    created_at: i64,
    updated_at: i64,
}

/// A file that goes with a message: its words, or its bytes as base64.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Attachment {
    name: String,
    mime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Draft {
    message: String,
    attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Model {
    provider: String,
    /// None takes the agent's usual one.
    model: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permissions {
    Ask,
    Edits,
    Full,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Project,
    Worktree,
    /// A copy where the project can have one, and its folder where it can't.
    Apart,
}

/// Nagi's look, for the page to wear: its tokens by name, as computed values.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Look {
    dark: bool,
    tokens: BTreeMap<String, String>,
    modes: Vec<Mode>,
    /// Projects of another mode of Nagi than the one the person is in, by workspace.
    aside: Vec<String>,
    /// Projects in Build that are off Nagi's list. The core knows them, and nobody else says so.
    #[serde(default)]
    left: Vec<String>,
    /// What waits for the person in a new conversation, as in the settings.
    #[serde(default)]
    waits: Option<String>,
    /// The assistant that is usual in Nagi's settings, by Nagi's name for it.
    #[serde(default)]
    usual: Option<String>,
    /// The side the person has the sidebar on, and whether it hides itself.
    #[serde(default)]
    side: Option<String>,
    #[serde(default)]
    hides: bool,
    /// The sides where something of Nagi's stands beside the page, with a margin of its own.
    #[serde(default)]
    flush: Option<String>,
    /// How large the person has the text, where 1 is the usual size.
    #[serde(default)]
    scale: Option<f64>,
    /// Nothing moves.
    #[serde(default)]
    still: bool,
    /// The model that goes with the usual assistant, if one was chosen.
    #[serde(default)]
    model: Option<String>,
}

/// Another mode of Nagi, for the switch in the page.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Mode {
    name: String,
    waits: bool,
}

/// More than the attachments of one message can be. The server has its own limits below this.
const MOST_ATTACHED: usize = 80 * 1024 * 1024;

fn check(attachments: &[Attachment]) -> Result<()> {
    let size: usize = attachments
        .iter()
        .flat_map(|a| [&a.text, &a.data])
        .flatten()
        .map(String::len)
        .sum();
    if size > MOST_ATTACHED {
        return Err(AppError::Invalid(
            "That is too much to send along. Take some of it out.".into(),
        ));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn t3_here(app: AppHandle) -> bool {
    server::is_here(&app)
}

#[tauri::command(async)]
pub fn t3_status(server: tauri::State<'_, Server>) -> server::Status {
    server.status()
}

#[tauri::command(async)]
pub fn t3_ensure(app: AppHandle) -> server::Status {
    server::ensure(&app)
}

#[tauri::command(async)]
pub fn t3_threads(app: AppHandle) -> Vec<Thread> {
    server::threads(&app)
}

#[tauri::command(async)]
pub fn t3_project(app: AppHandle, workspace_id: String) -> Result<String> {
    server::reach(&app)?;
    server::project_for(&app, &workspace_id)
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn t3_start(
    app: AppHandle,
    workspace_id: String,
    title: Option<String>,
    message: String,
    attachments: Vec<Attachment>,
    model: Option<Model>,
    permissions: Option<Permissions>,
    place: Option<Place>,
    request: Option<String>,
) -> Result<String> {
    check(&attachments)?;
    if message.trim().is_empty() && attachments.is_empty() {
        return Err(AppError::Invalid("Write what to build first.".into()));
    }
    let live = server::reach(&app)?;
    let project = server::project_for(&app, &workspace_id)?;
    let body = json!({
        "projectId": project, "title": title, "message": message, "attachments": attachments,
        "model": model, "permissions": permissions, "place": place, "request": request,
    });
    let answer = server::post(&live, "/api/nagi/launch", &body)?;
    started(&answer)
}

fn started(answer: &Value) -> Result<String> {
    if let Some(problem) = assistants::not_ready(answer) {
        return Err(problem);
    }
    match (answer["threadId"].as_str(), answer["problem"].as_str()) {
        (Some(id), _) => Ok(id.to_owned()),
        (_, Some("no-agent")) => Err(AppError::Unavailable(
            "No agent is ready. Open Build and sign in to one in its settings.".into(),
        )),
        _ => Err(AppError::Unavailable(
            "Build did not start the conversation. Try again.".into(),
        )),
    }
}

/// An assistant was set up. Build learns of it without starting again.
pub(crate) fn assistants_changed(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || server::add_assistants(&app));
}

/// The window Build's page is in, if `page` is what that page is called.
pub(crate) fn window_of(app: &AppHandle, page: &str) -> Option<String> {
    (page == view::VIEW).then(|| view::host(app)).flatten()
}

/// A scheduled task of Nagi, as its conversation in Build is.
pub struct TaskThread {
    pub id: String,
    pub workspace_id: Option<String>,
    /// As a run of Nagi's own is called.
    pub state: &'static str,
}

/// Where a task last worked. The inner one is None when that conversation is gone.
pub fn task_thread(app: &AppHandle, task: &str) -> Option<Option<TaskThread>> {
    if !server::knows_task(app, task) {
        return None;
    }
    Some(server::thread_of_task(app, task).map(|thread| TaskThread {
        state: match thread.state {
            ThreadState::Working => "running",
            ThreadState::Permission | ThreadState::Question => "waiting",
            ThreadState::Failed => "failed",
            ThreadState::Idle | ThreadState::Done => "done",
        },
        id: thread.id,
        workspace_id: thread.workspace_id,
    }))
}

/// What a scheduled task starts with. Its permission is always given: nobody is there to ask.
pub struct TaskStart {
    pub workspace_id: String,
    pub title: String,
    pub text: String,
    pub provider: String,
    pub model: Option<String>,
    pub permissions: Permissions,
    pub place: Place,
    /// Goes on in this conversation.
    pub thread: Option<String>,
}

pub fn start_task(app: &AppHandle, task: &str, start: TaskStart) -> Result<()> {
    let thread = match start.thread {
        Some(thread) => {
            t3_add(app.clone(), thread.clone(), start.text, Vec::new())?;
            thread
        }
        None => t3_start(
            app.clone(),
            start.workspace_id,
            Some(start.title),
            start.text,
            Vec::new(),
            Some(Model {
                provider: assistants::agent_named(&start.provider).into(),
                model: start.model,
            }),
            Some(start.permissions),
            Some(start.place),
            None,
        )?,
    };
    server::remember_task(app, task, &thread);
    Ok(())
}

/// Acts in a conversation that is there.
fn on_thread(app: &AppHandle, body: &Value) -> Result<()> {
    let live = server::reach(app)?;
    let answer = server::post(&live, "/api/nagi/thread", body)?;
    if let Some(problem) = assistants::not_ready(&answer) {
        return Err(problem);
    }
    if answer["problem"] == "gone" {
        return Err(AppError::NotFound(
            "That conversation is no longer in Build.".into(),
        ));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn t3_stop(app: AppHandle, thread_id: String) -> Result<()> {
    on_thread(&app, &json!({ "type": "stop", "threadId": thread_id }))
}

/// The person's answer to something that waits in a conversation.
#[tauri::command(async)]
pub fn t3_answer(
    app: AppHandle,
    thread_id: String,
    request_id: String,
    allow: Option<bool>,
    said: Option<String>,
    answers: Option<Value>,
) -> Result<()> {
    let body = json!({
        "threadId": thread_id, "requestId": request_id, "allow": allow, "said": said,
        "answers": answers,
    });
    asks::answer(&app, &body)
}

#[tauri::command(async)]
pub fn t3_add(
    app: AppHandle,
    thread_id: String,
    message: String,
    attachments: Vec<Attachment>,
) -> Result<()> {
    check(&attachments)?;
    let body = json!({
        "type": "add", "threadId": thread_id, "message": message, "attachments": attachments,
    });
    on_thread(&app, &body)
}

#[tauri::command(async)]
pub fn t3_go(
    app: AppHandle,
    thread_id: Option<String>,
    workspace_id: Option<String>,
    draft: Option<Draft>,
    here: Option<bool>,
) -> Result<()> {
    if let Some(draft) = &draft {
        check(&draft.attachments)?;
    }
    let to = match (thread_id, workspace_id) {
        (Some(thread), _) => json!({ "thread": thread, "draft": draft }),
        (None, Some(workspace)) => {
            server::reach(&app)?;
            let project = server::project_for(&app, &workspace)?;
            // Into the message box that is on screen, whichever conversation it is in.
            let place = if here == Some(true) && draft.is_some() {
                "here"
            } else {
                "project"
            };
            json!({ place: project, "draft": draft })
        }
        (None, None) => return Ok(()),
    };
    view::go(&app, &to);
    Ok(())
}

/// Where a page that a conversation made can be seen, and in which project.
#[tauri::command(async)]
pub fn t3_page(app: AppHandle, thread_id: String, path: String) -> Result<page::Page> {
    page::open(&app, &thread_id, &path)
}

/// Has Build show where an assistant is set up and signed in to.
#[tauri::command(async)]
pub fn t3_assistant(app: AppHandle, provider: String) -> Result<()> {
    let at = assistants::settings_of(&provider)?;
    view::go(&app, &json!({ "at": at }));
    Ok(())
}

/// Has Build show a page of its own settings.
#[tauri::command(async)]
pub fn t3_settings(app: AppHandle, page: String) -> Result<()> {
    if page.is_empty() || !page.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
        return Err(AppError::Invalid("There is no such page.".into()));
    }
    view::go(&app, &json!({ "at": format!("/settings/{page}") }));
    Ok(())
}

#[tauri::command(async)]
pub fn t3_ready(app: AppHandle) -> bool {
    view::is_ready(&app)
}

#[tauri::command(async)]
pub fn t3_show(app: AppHandle, window: tauri::Window, bounds: Bounds, under: bool) -> Result<bool> {
    view::show(&app, &window, bounds, under)
}

#[tauri::command(async)]
pub fn t3_bounds(app: AppHandle, bounds: Bounds) -> Result<()> {
    view::place(&app, bounds)
}

#[tauri::command(async)]
pub fn t3_hide(app: AppHandle, window: tauri::Window) -> Result<()> {
    view::hide_in(&app, &window)
}

#[tauri::command(async)]
pub fn t3_sidebar(app: AppHandle) {
    view::toggle_sidebar(&app);
}

#[tauri::command(async)]
pub fn t3_peek(app: AppHandle, out: bool, now: Option<bool>) {
    view::peek(&app, out, now.unwrap_or_default());
}

#[tauri::command(async)]
pub fn t3_snapshot(app: AppHandle) -> Result<Option<String>> {
    view::snapshot(&app)
}

#[tauri::command(async)]
pub fn t3_keepsake(app: AppHandle) -> Result<Option<String>> {
    view::keepsake(&app)
}

#[tauri::command(async)]
pub fn t3_reload(app: AppHandle) -> Result<()> {
    view::reload(&app)
}

#[tauri::command(async)]
pub fn t3_focus(app: AppHandle) -> Result<()> {
    view::focus(&app)
}

#[tauri::command(async)]
pub fn t3_look(app: AppHandle, look: Look) {
    view::wear(&app, look);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_to_do_when_there_is_no_agent() {
        assert_eq!(started(&json!({ "threadId": "a" })).unwrap(), "a");
        let said = started(&json!({ "problem": "no-agent" })).unwrap_err();
        assert!(said.to_string().contains("sign in"), "{said}");
        assert!(started(&json!({})).is_err());
    }
}
