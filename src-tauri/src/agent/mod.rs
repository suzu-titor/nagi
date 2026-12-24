//! Runs coding and reading agents the person already has installed and signed in to.
//!
//! Build runs edit a disposable Git worktree, never the open project. Ask runs
//! execute with every tool turned off inside a fresh empty folder. Nagi holds
//! no provider credentials and never re-runs anything after a restart.
pub mod approval;
pub mod ask;
pub mod delegate;
pub mod protocol;
pub mod schedule;
pub mod threads;

use crate::{
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    git::{self, Sandbox},
    store::{new_id, now_ms, Store},
    terminal::kill_tree,
    UI_WEBVIEW,
};
use protocol::{Item, Parsed, Provider};
use rusqlite::{params, OptionalExtension};
pub use schedule::Agents;
use schedule::{Emit, Lane, ReserveArgs, ThreadChangedEmit};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    ffi::OsString,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use threads::{
    AgentProposal, ContextAttachment, NoteTarget, ProposalFile, ProviderInfo, Thread,
    ThreadContent, ThreadDraft, ThreadSummary,
};

pub(crate) const MAX_PROMPT: usize = 1024 * 1024;
pub(crate) const MAX_TRANSCRIPT_SAVE_GAP: Duration = Duration::from_secs(2);
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_PROBE_OUTPUT: u64 = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
enum ProbeError {
    TimedOut,
    Failed,
}

#[derive(Clone)]
pub(crate) enum StoreRef {
    App(AppHandle),
    #[cfg(test)]
    Direct(Arc<Store>),
}

impl StoreRef {
    pub fn with<T>(&self, f: impl FnOnce(&Store) -> T) -> T {
        match self {
            Self::App(app) => f(&app.state::<Store>()),
            #[cfg(test)]
            Self::Direct(store) => f(store),
        }
    }
}

/// Finds a program on PATH without running a shell. Relative PATH entries are
/// skipped so a project folder can never supply its own "claude".
fn find_program(name: &str, path: Option<OsString>) -> Option<PathBuf> {
    let extensions: &[&str] = if cfg!(windows) {
        &["exe", "cmd"]
    } else {
        &[""]
    };
    std::env::split_paths(&path?)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| {
            extensions
                .iter()
                .map(move |e| dir.join(name).with_extension(e))
        })
        .find(|p| p.is_file())
}

fn locate(provider: Provider) -> Option<PathBuf> {
    find_program(provider.id(), std::env::var_os("PATH"))
}

/// A quiet child process that does not believe it is nested in another agent
/// session when Nagi itself was started from one.
pub(crate) fn quiet(program: &Path) -> Command {
    let mut c = Command::new(program);
    if std::env::var_os("CLAUDECODE").is_some() {
        for (key, _) in std::env::vars_os() {
            let name = key.to_string_lossy();
            if name.starts_with("CLAUDE") && name != "CLAUDE_CONFIG_DIR" {
                c.env_remove(&key);
            }
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

pub(crate) fn claude_build_args(
    mcp_config: &Path,
    model: Option<&str>,
    helpers: bool,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Ignores project hooks and settings, and confines file tools to the
        // sandbox. Commands still go through the approval tool below.
        "--restricted",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--permission-mode",
        "acceptEdits",
        "--tools",
        "Read,Edit,Write,Glob,Grep,Bash",
        "--permission-prompt-tool",
        approval::TOOL,
        "--mcp-config",
    ]
    .into_iter()
    .map(Into::into)
    .collect();
    args.push(mcp_config.into());
    if let Some(m) = model {
        args.push("--model".into());
        args.push(m.into());
    }
    if helpers {
        args.push("--allowedTools".into());
        args.push(
            format!(
                "{},{},{}",
                approval::DELEGATE_TOOL,
                approval::WAIT_TOOL,
                approval::TAKE_TOOL
            )
            .into(),
        );
        args.push("--append-system-prompt".into());
        args.push(delegate::LEAD_HELPERS_PROMPT.into());
    }
    args
}

const CODEX_ARGS: &[&str] = &[
    "exec",
    "--json",
    "--sandbox",
    "workspace-write",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "-",
];

pub(crate) fn state_event(
    run_id: &str,
    thread_id: &str,
    state: &str,
    message: Option<&str>,
) -> Value {
    json!({
        "runId": run_id,
        "threadId": thread_id,
        "at": now_ms(),
        "kind": "state",
        "state": state,
        "message": message,
    })
}

fn app_emit(app: &AppHandle) -> (Emit, ThreadChangedEmit) {
    let a1 = app.clone();
    let emit: Emit = Arc::new(move |event| {
        let _ = a1.emit_to(UI_WEBVIEW, "agent:event", event);
    });
    let a2 = app.clone();
    let changed: ThreadChangedEmit = Arc::new(move |workspace_id, thread_id| {
        let _ = a2.emit_to(
            UI_WEBVIEW,
            "thread:changed",
            json!({ "workspaceId": workspace_id, "threadId": thread_id }),
        );
    });
    (emit, changed)
}

fn emit_thread_changed(app: &AppHandle, workspace_id: &str, thread_id: &str) {
    let _ = app.emit_to(
        UI_WEBVIEW,
        "thread:changed",
        json!({ "workspaceId": workspace_id, "threadId": thread_id }),
    );
}

fn save_transcript(store: &Store, id: &str, items: &[Item]) -> Result<()> {
    store.conn().execute(
        "UPDATE agent_runs SET transcript = ?2 WHERE id = ?1",
        params![id, serde_json::to_string(items)?],
    )?;
    Ok(())
}

fn finish_run_db(
    store: &Store,
    id: &str,
    state: &str,
    message: Option<&str>,
    items: &[Item],
    review: &str,
) -> Result<()> {
    save_transcript(store, id, items)?;
    store.conn().execute(
        "UPDATE agent_runs SET state = ?2, message = ?3, review = ?4, ended_at = ?5 WHERE id = ?1",
        params![id, state, message, review, now_ms()],
    )?;
    Ok(())
}

/// Runs that were active or queued when Nagi last closed are marked interrupted.
/// Queued continuations hand their review back to the earlier run. Unanswered
/// approvals expire. Temporary threads are deleted. Open reviews stay reviewable.
/// Orphaned temp files and unreferenced working copies under `runs/` are cleaned.
pub fn recover(store: &Store) -> Result<()> {
    let now = now_ms();
    let keep_sandboxes: HashSet<PathBuf> = {
        let mut conn = store.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE approvals SET answer = 'expired', answered_at = ?1 WHERE answer IS NULL",
            [now],
        )?;
        // Hand back any open review whose continuation never left the queue.
        tx.execute(
            "UPDATE agent_runs
             SET review = 'open'
             WHERE review = 'continued'
               AND id IN (
                 SELECT continued_from FROM agent_runs
                 WHERE state = 'queued' AND continued_from IS NOT NULL
               )",
            [],
        )?;
        tx.execute(
            "UPDATE agent_runs
             SET sandbox = '', base = ''
             WHERE state = 'queued' AND continued_from IS NOT NULL",
            [],
        )?;
        tx.execute(
            "UPDATE agent_runs
             SET state = 'interrupted',
                 message = 'Nagi closed while this was running.',
                 ended_at = COALESCE(ended_at, ?1)
             WHERE state IN ('queued', 'running', 'waiting')",
            [now],
        )?;
        tx.execute("DELETE FROM threads WHERE temporary = 1", [])?;
        let kept = {
            let mut q = tx.prepare(
                "SELECT sandbox FROM agent_runs WHERE review = 'open' AND sandbox != ''",
            )?;
            let rows = q.query_map([], |r| r.get::<_, String>(0))?;
            rows.filter_map(|r| r.ok())
                .map(PathBuf::from)
                .collect::<HashSet<_>>()
        };
        tx.commit()?;
        kept
    };
    let runs_dir = store.1.join("runs");
    // Clean up temporary files and any unreferenced worktree folders left behind.
    for entry in std::fs::read_dir(&runs_dir)
        .into_iter()
        .flatten()
        .flatten()
    {
        let path = entry.path();
        let name = path.to_string_lossy();
        if name.ends_with(".mcp.json") || name.ends_with(".index") {
            let _ = std::fs::remove_file(&path);
        } else if path.is_dir() {
            let file_name = path.file_name().map(PathBuf::from);
            let referenced = keep_sandboxes.contains(&path)
                || file_name
                    .as_ref()
                    .is_some_and(|n| keep_sandboxes.contains(n));
            if !referenced {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
    let ask_dir = store.1.join("ask");
    if ask_dir.is_dir() {
        let _ = std::fs::remove_dir_all(&ask_dir);
    }
    Ok(())
}

/// Removes the working copies of a project that is leaving Nagi's list.
pub fn forget(store: &Store, agents: &Agents, workspace_id: &str) -> Result<()> {
    if agents.has_active_in_workspace(workspace_id) {
        return Err(AppError::Invalid(
            "An agent is still working in this project. Stop it first.".into(),
        ));
    }
    let open: Vec<Sandbox> = {
        let conn = store.conn();
        let mut query = conn.prepare(
            "SELECT sandbox, base FROM agent_runs
             WHERE workspace_id = ?1 AND review = 'open' AND sandbox != ''",
        )?;
        let rows = query.query_map([workspace_id], |r| {
            Ok(Sandbox {
                root: r.get::<_, String>(0)?.into(),
                base: r.get(1)?,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    // The project's folder may be gone, so this must not stop it being removed.
    let root = project_root(store, workspace_id).ok();
    let ours = store.1.join("runs");
    for sandbox in &open {
        let discarded = root
            .as_ref()
            .is_some_and(|root| git::discard(root, sandbox).is_ok());
        // Git cannot help without the project, but the copy is Nagi's own.
        if !discarded && sandbox.root.parent() == Some(&ours) {
            let _ = std::fs::remove_dir_all(&sandbox.root);
        }
    }
    Ok(())
}

/// The workspace, thread, optional parent thread and sandbox of a finished run
/// whose edits await review.
fn open_review(
    store: &Store,
    agents: &Agents,
    run_id: &str,
) -> Result<(String, String, Option<String>, Sandbox)> {
    if agents.is_active(run_id) {
        return Err(AppError::Invalid(
            "Wait for the agent to finish, or stop it first.".into(),
        ));
    }
    let row: Option<(String, String, Option<String>, String, String, String)> = store
        .conn()
        .query_row(
            "SELECT r.workspace_id, r.thread_id, t.parent_thread_id, r.sandbox, r.base, r.review
             FROM agent_runs r
             JOIN threads t ON t.id = r.thread_id
             WHERE r.id = ?1",
            [run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?;
    match row {
        Some((workspace, thread_id, parent_thread_id, root, base, review))
            if review == "open" && !root.is_empty() =>
        {
            Ok((
                workspace,
                thread_id,
                parent_thread_id,
                Sandbox {
                    root: root.into(),
                    base,
                },
            ))
        }
        Some(_) => Err(AppError::Invalid(
            "These changes were already handled.".into(),
        )),
        None => Err(AppError::NotFound("That run no longer exists.".into())),
    }
}

pub(crate) struct BuildRequest {
    pub thread_id: String,
    pub workspace_id: String,
    pub parent_thread_id: Option<String>,
    pub parent_run_id: Option<String>,
    pub lane: Lane,
    pub provider: Provider,
    pub model: Option<String>,
    pub text: String,
    pub prompt: String,
    pub context: Vec<ContextAttachment>,
    pub continue_run_id: Option<String>,
    pub fixed_base_commit: Option<String>,
    pub helpers: bool,
    pub program: PathBuf,
    pub own_exe: PathBuf,
    pub project_root: PathBuf,
    pub emit: Emit,
    pub on_thread_changed: ThreadChangedEmit,
}

struct BuildJob {
    id: String,
    thread_id: String,
    workspace_id: String,
    parent_thread_id: Option<String>,
    provider: Provider,
    model: Option<String>,
    program: PathBuf,
    prompt: String,
    sandbox: Sandbox,
    own_exe: PathBuf,
    project_root: PathBuf,
    helpers: bool,
}

enum DriveOutcome {
    /// Child process spawned and finished. `Some` carries a failure message.
    Ran(Option<String>),
    /// Failed before any child process could spawn.
    SpawnFailed(String),
}

fn drive_build(
    store: &StoreRef,
    agents: &Agents,
    job: &BuildJob,
    emit: &Emit,
    on_thread_changed: &ThreadChangedEmit,
    save: &dyn Fn(&[Item]),
    items: &mut Vec<Item>,
) -> DriveOutcome {
    let mut command = quiet(&job.program);
    let mut listener = None;
    let mut config = None;
    match job.provider {
        Provider::Claude => {
            let (a_ask, s_ask, id_ask, tid_ask, e_ask) = (
                agents.clone(),
                store.clone(),
                job.id.clone(),
                job.thread_id.clone(),
                emit.clone(),
            );
            // Helper tools are only enabled when `helpers` is true AND this is not itself a helper.
            let allow_helpers = job.helpers && job.parent_thread_id.is_none();
            let helper_handler = allow_helpers.then(|| {
                delegate::make_helper_handler(delegate::LeadContext {
                    store: store.clone(),
                    agents: agents.clone(),
                    lead_run_id: job.id.clone(),
                    lead_thread_id: job.thread_id.clone(),
                    workspace_id: job.workspace_id.clone(),
                    project_root: job.project_root.clone(),
                    provider: job.provider,
                    model: job.model.clone(),
                    program: job.program.clone(),
                    own_exe: job.own_exe.clone(),
                    emit: emit.clone(),
                    on_thread_changed: on_thread_changed.clone(),
                })
            });
            let l = match approval::Listener::start_with_helpers(
                move |q| s_ask.with(|s| a_ask.ask(Some(s), &id_ask, &tid_ask, q, &e_ask)),
                helper_handler,
            ) {
                Ok(l) => l,
                Err(e) => return DriveOutcome::SpawnFailed(e.to_string()),
            };
            let file = job.sandbox.root.with_extension("mcp.json");
            if let Err(e) =
                std::fs::write(&file, approval::mcp_config(&job.own_exe.to_string_lossy()))
            {
                l.stop();
                return DriveOutcome::SpawnFailed(e.to_string());
            }
            command
                .args(claude_build_args(
                    &plain(&file),
                    job.model.as_deref(),
                    allow_helpers,
                ))
                .envs(l.env());
            // A person may take a long time to answer, and helpers may run for a while.
            command.env("MCP_TOOL_TIMEOUT", "86400000");
            listener = Some(l);
            config = Some(file);
        }
        Provider::Codex => {
            command.args(CODEX_ARGS);
        }
    }
    let result = pump_build(agents, job, command, emit, save, items);
    if let Some(l) = listener {
        l.stop();
    }
    if let Some(file) = config {
        let _ = std::fs::remove_file(file);
    }
    result
}

fn pump_build(
    agents: &Agents,
    job: &BuildJob,
    mut command: Command,
    emit: &Emit,
    save: &dyn Fn(&[Item]),
    items: &mut Vec<Item>,
) -> DriveOutcome {
    if agents.is_cancelled(&job.id) {
        return DriveOutcome::Ran(None);
    }
    let mut child = match command
        .current_dir(plain(&job.sandbox.root))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return DriveOutcome::SpawnFailed(e.to_string()),
    };
    crate::job::tie(&child);
    let pid = child.id();
    if agents.set_pid_or_cancelled(&job.id, pid) {
        kill_tree(pid);
    }
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let prompt = job.prompt.clone();
    std::thread::spawn(move || {
        let _ = stdin.write_all(prompt.as_bytes());
    });
    let stderr = child.stderr.take().expect("stderr is piped");
    let errors = std::thread::spawn(move || {
        let mut tail = std::collections::VecDeque::new();
        for line in BufReader::new(stderr).lines().map_while(|l| l.ok()) {
            if tail.len() == 8 {
                tail.pop_front();
            }
            tail.push_back(line);
        }
        tail.make_contiguous().join("\n")
    });
    let stdout = child.stdout.take().expect("stdout is piped");
    let mut reader = BufReader::new(stdout);
    let mut finished = None;
    let mut saved = Instant::now();
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = match (&mut reader)
            .take(32 * 1024 * 1024)
            .read_until(b'\n', &mut line)
        {
            Ok(n) => n,
            Err(e) => {
                kill_tree(pid);
                let _ = child.kill();
                let _ = child.wait();
                agents.clear_pid(&job.id);
                return DriveOutcome::Ran(Some(e.to_string()));
            }
        };
        if n == 0 {
            break;
        }
        for parsed in job.provider.parse(&String::from_utf8_lossy(&line)) {
            match parsed {
                Parsed::Finished(outcome) => finished = Some(outcome),
                Parsed::Item(item) => {
                    let Ok(mut event) = serde_json::to_value(&item) else {
                        continue;
                    };
                    event["runId"] = json!(job.id);
                    event["threadId"] = json!(job.thread_id);
                    event["at"] = json!(now_ms());
                    if let Some(seq) = agents.push_item(&job.id, item.clone()) {
                        event["seq"] = json!(seq);
                    }
                    emit(event);
                    protocol::push(items, item);
                    if saved.elapsed() > MAX_TRANSCRIPT_SAVE_GAP {
                        save(items);
                        saved = Instant::now();
                    }
                }
            }
        }
    }
    let status = match child.wait() {
        Ok(s) => {
            agents.clear_pid(&job.id);
            s
        }
        Err(e) => {
            agents.clear_pid(&job.id);
            return DriveOutcome::Ran(Some(e.to_string()));
        }
    };
    let said = errors.join().unwrap_or_default();
    DriveOutcome::Ran(match finished {
        Some(outcome) => outcome,
        None if status.success() => None,
        None if said.trim().is_empty() => Some("The agent stopped unexpectedly.".into()),
        None => Some(protocol::clip(said.trim())),
    })
}

fn run_build_worker(
    store: StoreRef,
    agents: Agents,
    id: String,
    req: BuildRequest,
    initial_sandbox: Option<Sandbox>,
    started_from_queue: bool,
) {
    let emit = req.emit.clone();
    let on_thread_changed = req.on_thread_changed.clone();
    let notify_threads = || {
        (on_thread_changed)(&req.workspace_id, &req.thread_id);
        if let Some(pt) = req.parent_thread_id.as_deref() {
            (on_thread_changed)(&req.workspace_id, pt);
        }
    };
    let restore_continued = |cid: &str| {
        let _ = store.with(|s| {
            s.conn().execute(
                "UPDATE agent_runs SET review = 'open' WHERE id = ?1 AND review = 'continued'",
                [cid],
            )
        });
    };
    if agents.is_cancelled(&id) {
        if let Some(cid) = req.continue_run_id.as_deref() {
            restore_continued(cid);
        } else if let Some(sb) = &initial_sandbox {
            let _ = git::discard(&req.project_root, sb);
        }
        let _ = store.with(|s| {
            s.conn().execute(
                "UPDATE agent_runs SET state = 'cancelled', review = 'none', sandbox = '', base = '', ended_at = ?2 WHERE id = ?1",
                params![id, now_ms()],
            )
        });
        agents.complete_run(&id);
        let mut ev = state_event(&id, &req.thread_id, "cancelled", None);
        ev["review"] = json!("none");
        emit(ev);
        notify_threads();
        return;
    }
    if started_from_queue {
        if let Err(e) = store.with(|s| require_trusted(s, &req.workspace_id)) {
            let msg = e.to_string();
            if let Some(cid) = req.continue_run_id.as_deref() {
                restore_continued(cid);
            }
            let _ = store.with(|s| {
                let _ = s.conn().execute(
                    "UPDATE agent_runs SET sandbox = '', base = '' WHERE id = ?1",
                    [&id],
                );
                finish_run_db(s, &id, "failed", Some(&msg), &[], "none")
            });
            agents.complete_run(&id);
            let mut ev = state_event(&id, &req.thread_id, "failed", Some(&msg));
            ev["review"] = json!("none");
            emit(ev);
            notify_threads();
            return;
        }
    }
    let sandbox = match initial_sandbox {
        Some(sb) => {
            if started_from_queue {
                let _ = store.with(|s| {
                    s.conn().execute(
                        "UPDATE agent_runs SET state = 'running', review = 'open' WHERE id = ?1",
                        [&id],
                    )
                });
                emit(state_event(&id, &req.thread_id, "running", None));
            }
            sb
        }
        None => {
            let created = store.with(|s| -> Result<Sandbox> {
                let folder = s.1.join("runs");
                std::fs::create_dir_all(&folder)?;
                let target = folder.join(&id);
                match req.fixed_base_commit.as_deref() {
                    Some(commit) => git::create_sandbox_from_commit(&req.project_root, &target, commit),
                    None => git::create_sandbox(&req.project_root, &target),
                }
            });
            match created {
                Ok(sb) => {
                    agents.set_sandbox(&id, sb.clone());
                    let _ = store.with(|s| {
                        s.conn().execute(
                            "UPDATE agent_runs SET state = 'running', review = 'open', sandbox = ?2, base = ?3 WHERE id = ?1",
                            params![id, sb.root.to_string_lossy(), sb.base],
                        )
                    });
                    emit(state_event(&id, &req.thread_id, "running", None));
                    sb
                }
                Err(e) => {
                    let msg = e.to_string();
                    let _ = store.with(|s| finish_run_db(s, &id, "failed", Some(&msg), &[], "none"));
                    agents.complete_run(&id);
                    let mut ev = state_event(&id, &req.thread_id, "failed", Some(&msg));
                    ev["review"] = json!("none");
                    emit(ev);
                    notify_threads();
                    return;
                }
            }
        }
    };
    if !started_from_queue {
        emit(state_event(&id, &req.thread_id, "running", None));
    }
    let job = BuildJob {
        id: id.clone(),
        thread_id: req.thread_id.clone(),
        workspace_id: req.workspace_id.clone(),
        parent_thread_id: req.parent_thread_id.clone(),
        provider: req.provider,
        model: req.model.clone(),
        program: req.program.clone(),
        prompt: req.prompt.clone(),
        sandbox: sandbox.clone(),
        own_exe: req.own_exe.clone(),
        project_root: req.project_root.clone(),
        helpers: req.helpers,
    };
    let mut items = Vec::new();
    let save = |current: &[Item]| {
        let _ = store.with(|s| save_transcript(s, &id, current));
    };
    let outcome = drive_build(&store, &agents, &job, &emit, &on_thread_changed, &save, &mut items);
    let cancelled = agents.is_cancelled(&id);
    store.with(|s| agents.expire_open_approvals(s, &id, &req.thread_id, &emit));
    let (state, message, review) = match outcome {
        DriveOutcome::SpawnFailed(err) => {
            if let Some(cid) = req.continue_run_id.as_deref() {
                restore_continued(cid);
                let _ = store.with(|s| {
                    s.conn().execute(
                        "UPDATE agent_runs SET sandbox = '', base = '' WHERE id = ?1",
                        [&id],
                    )
                });
            } else {
                let _ = git::discard(&req.project_root, &sandbox);
            }
            if cancelled {
                ("cancelled", None, "none")
            } else {
                ("failed", Some(err), "none")
            }
        }
        DriveOutcome::Ran(err) => {
            let empty = git::proposal_files(&sandbox).is_ok_and(|f| f.is_empty());
            let review = if empty { "none" } else { "open" };
            if empty {
                let _ = git::discard(&req.project_root, &sandbox);
            }
            if cancelled {
                ("cancelled", None, review)
            } else if let Some(msg) = err {
                ("failed", Some(msg), review)
            } else {
                ("done", None, review)
            }
        }
    };
    let _ = store.with(|s| finish_run_db(s, &id, state, message.as_deref(), &items, review));
    agents.complete_run(&id);
    let mut ended = state_event(&id, &req.thread_id, state, message.as_deref());
    ended["review"] = json!(review);
    emit(ended);
    notify_threads();
}

pub(crate) fn start_build_internal(
    store: StoreRef,
    agents: Agents,
    req: BuildRequest,
) -> Result<String> {
    if req.prompt.trim().is_empty() {
        return Err(AppError::Invalid("Write what you want changed.".into()));
    }
    if req.prompt.len() > MAX_PROMPT {
        return Err(AppError::Invalid(
            "That is too much to send. Remove some context.".into(),
        ));
    }
    if req.provider == Provider::Codex && req.helpers {
        return Err(AppError::Invalid(
            "Helpers are only available with Claude Code.".into(),
        ));
    }
    ask::validate_model(req.provider, req.model.as_deref())?;
    // Serialize continuation claims with accept, reject, and take_changes.
    let _accept_guard = req.continue_run_id.as_ref().map(|_| agents.accept_guard());
    let continued_sandbox = if let Some(cid) = req.continue_run_id.as_deref() {
        if agents.is_active(cid) {
            return Err(AppError::Invalid(
                "Wait for that run to finish before continuing it.".into(),
            ));
        }
        struct ContinueRow {
            thread_id: String,
            mode: String,
            review: String,
            sandbox: String,
            base: String,
        }
        let row = store.with(|s| -> Result<Option<ContinueRow>> {
            Ok(s.conn()
                .query_row(
                    "SELECT thread_id, mode, review, sandbox, base FROM agent_runs WHERE id = ?1",
                    [cid],
                    |r| {
                        Ok(ContinueRow {
                            thread_id: r.get(0)?,
                            mode: r.get(1)?,
                            review: r.get(2)?,
                            sandbox: r.get(3)?,
                            base: r.get(4)?,
                        })
                    },
                )
                .optional()?)
        })?;
        let Some(ContinueRow {
            thread_id: cthread,
            mode: cmode,
            review: creview,
            sandbox: csandbox,
            base: cbase,
        }) = row
        else {
            return Err(AppError::NotFound("That run no longer exists.".into()));
        };
        if cthread != req.thread_id {
            return Err(AppError::Invalid(
                "You can only continue a run from the same conversation.".into(),
            ));
        }
        if cmode != "build" || creview != "open" || csandbox.is_empty() {
            return Err(AppError::Invalid(
                "Those changes were already handled.".into(),
            ));
        }
        if !Path::new(&csandbox).is_dir() {
            return Err(AppError::Unavailable(
                "The previous working copy is no longer available.".into(),
            ));
        }
        Some(Sandbox {
            root: PathBuf::from(csandbox),
            base: cbase,
        })
    } else {
        if req.fixed_base_commit.is_none() {
            git::verify_repo(&req.project_root)?;
        }
        None
    };

    let id = new_id();
    let start_now = agents.reserve(
        ReserveArgs {
            run_id: id.clone(),
            thread_id: req.thread_id.clone(),
            workspace_id: req.workspace_id.clone(),
            parent_run_id: req.parent_run_id.clone(),
            parent_thread_id: req.parent_thread_id.clone(),
            lane: req.lane,
            continued_from: req.continue_run_id.clone(),
            sandbox: continued_sandbox.clone(),
            emit: req.emit.clone(),
            on_thread_changed: req.on_thread_changed.clone(),
        },
        delegate::MAX_HELPERS_PER_LEAD,
    )?;

    let prepared: Result<Option<Sandbox>> = (|| {
        let mut created_fresh = false;
        let sandbox = match continued_sandbox {
            Some(sb) => Some(sb),
            None if start_now => {
                let sb = store.with(|s| -> Result<Sandbox> {
                    let folder = s.1.join("runs");
                    std::fs::create_dir_all(&folder)?;
                    let target = folder.join(&id);
                    match req.fixed_base_commit.as_deref() {
                        Some(commit) => {
                            git::create_sandbox_from_commit(&req.project_root, &target, commit)
                        }
                        None => git::create_sandbox(&req.project_root, &target),
                    }
                })?;
                agents.set_sandbox(&id, sb.clone());
                created_fresh = true;
                Some(sb)
            }
            None => None,
        };
        let context_json = serde_json::to_string(&req.context)?;
        let saved = store.with(|s| -> Result<()> {
            if req.parent_thread_id.is_none() {
                threads::maybe_auto_title(s, &req.thread_id, &req.text)?;
            }
            let mut conn = s.conn();
            let tx = conn.transaction()?;
            if let Some(cid) = req.continue_run_id.as_deref() {
                let claimed = tx.execute(
                    "UPDATE agent_runs SET review = 'continued' WHERE id = ?1 AND review = 'open'",
                    [cid],
                )?;
                if claimed == 0 {
                    return Err(AppError::Invalid(
                        "Those changes were already handled.".into(),
                    ));
                }
            }
            let (state_str, review_str, sb_path, sb_base) = match (&sandbox, start_now) {
                (Some(sb), true) => (
                    "running",
                    "open",
                    sb.root.to_string_lossy().into_owned(),
                    sb.base.clone(),
                ),
                (Some(sb), false) => (
                    "queued",
                    "none",
                    sb.root.to_string_lossy().into_owned(),
                    sb.base.clone(),
                ),
                (None, _) => ("queued", "none", String::new(), String::new()),
            };
            tx.execute(
                "INSERT INTO agent_runs
                 (id, thread_id, workspace_id, mode, provider, model, text, prompt, context, target,
                  parent_run_id, state, review, sandbox, base, started_at, continued_from)
                 VALUES (?1, ?2, ?3, 'build', ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    id,
                    req.thread_id,
                    req.workspace_id,
                    req.provider.id(),
                    req.model,
                    req.text,
                    req.prompt,
                    context_json,
                    req.parent_run_id,
                    state_str,
                    review_str,
                    sb_path,
                    sb_base,
                    now_ms(),
                    req.continue_run_id,
                ],
            )?;
            tx.commit()?;
            Ok(())
        });
        if let Err(e) = saved {
            if created_fresh {
                if let Some(sb) = &sandbox {
                    let _ = git::discard(&req.project_root, sb);
                }
            }
            return Err(e);
        }
        Ok(sandbox)
    })();

    let sandbox = match prepared {
        Ok(sb) => sb,
        Err(e) => {
            agents.abort_reservation(&id);
            return Err(e);
        }
    };
    drop(_accept_guard);

    (req.on_thread_changed)(&req.workspace_id, &req.thread_id);
    if start_now {
        let id_clone = id.clone();
        std::thread::spawn(move || {
            run_build_worker(store, agents, id_clone, req, sandbox, false);
        });
    } else {
        let id_clone = id.clone();
        let store_for_cancel = store.clone();
        let continue_id = req.continue_run_id.clone();
        let thread_id = req.thread_id.clone();
        let workspace_id = req.workspace_id.clone();
        let parent_thread_id = req.parent_thread_id.clone();
        let emit_copy = req.emit.clone();
        let changed_copy = req.on_thread_changed.clone();
        let agents_clone = agents.clone();
        let registered = agents.set_pending(
            &id,
            Box::new(move || {
                run_build_worker(store, agents_clone, id_clone, req, sandbox, true);
            }),
        );
        if registered {
            emit_copy(state_event(&id, &thread_id, "queued", None));
        } else {
            store_for_cancel.with(|s| {
                let _ = s.conn().execute(
                    "UPDATE agent_runs SET state = 'cancelled', review = 'none', sandbox = '', base = '', ended_at = ?2 WHERE id = ?1",
                    params![id, now_ms()],
                );
                if let Some(old_id) = continue_id.as_deref() {
                    let _ = s.conn().execute(
                        "UPDATE agent_runs SET review = 'open' WHERE id = ?1 AND review = 'continued'",
                        [old_id],
                    );
                }
            });
            let mut ev = state_event(&id, &thread_id, "cancelled", None);
            ev["review"] = json!("none");
            emit_copy(ev);
            changed_copy(&workspace_id, &thread_id);
            if let Some(pt) = parent_thread_id.as_deref() {
                changed_copy(&workspace_id, pt);
            }
        }
    }
    Ok(id)
}

pub(crate) struct AskRequest {
    pub thread_id: String,
    pub workspace_id: String,
    pub model: Option<String>,
    pub text: String,
    pub prompt: String,
    pub context: Vec<ContextAttachment>,
    pub target: Option<NoteTarget>,
    pub program: PathBuf,
    pub emit: Emit,
    pub on_thread_changed: ThreadChangedEmit,
}

fn run_ask_worker(
    store: StoreRef,
    agents: Agents,
    id: String,
    req: AskRequest,
    started_from_queue: bool,
) {
    let emit = req.emit.clone();
    if agents.is_cancelled(&id) {
        let _ = store.with(|s| finish_run_db(s, &id, "cancelled", None, &[], "none"));
        agents.complete_run(&id);
        let mut ev = state_event(&id, &req.thread_id, "cancelled", None);
        ev["review"] = json!("none");
        emit(ev);
        (req.on_thread_changed)(&req.workspace_id, &req.thread_id);
        return;
    }
    if started_from_queue {
        let _ = store.with(|s| {
            s.conn()
                .execute("UPDATE agent_runs SET state = 'running' WHERE id = ?1", [&id])
        });
    }
    emit(state_event(&id, &req.thread_id, "running", None));
    let work_dir = store.with(|s| s.1.join("ask").join(&id));
    let mut items = Vec::new();
    let save = |current: &[Item]| {
        let _ = store.with(|s| save_transcript(s, &id, current));
    };
    let outcome = ask::run_ask(
        &agents,
        &id,
        &req.thread_id,
        &req.program,
        req.model.as_deref(),
        &req.prompt,
        &work_dir,
        &emit,
        &save,
        &mut items,
    );
    let cancelled = agents.is_cancelled(&id);
    let (state, message) = match outcome {
        _ if cancelled => ("cancelled", None),
        Ok(None) => ("done", None),
        Ok(Some(msg)) => ("failed", Some(msg)),
        Err(e) => ("failed", Some(e.to_string())),
    };
    let _ = store.with(|s| finish_run_db(s, &id, state, message.as_deref(), &items, "none"));
    agents.complete_run(&id);
    let mut ended = state_event(&id, &req.thread_id, state, message.as_deref());
    ended["review"] = json!("none");
    emit(ended);
    (req.on_thread_changed)(&req.workspace_id, &req.thread_id);
}

pub(crate) fn start_ask_internal(
    store: StoreRef,
    agents: Agents,
    provider: Provider,
    mut req: AskRequest,
) -> Result<String> {
    if provider == Provider::Codex {
        return Err(AppError::Unavailable(ask::CODEX_READING_REASON.into()));
    }
    if req.prompt.trim().is_empty() {
        return Err(AppError::Invalid("Write a question first.".into()));
    }
    if req.prompt.len() > MAX_PROMPT {
        return Err(AppError::Invalid(
            "That is too much to send. Remove some context.".into(),
        ));
    }
    ask::validate_model(provider, req.model.as_deref())?;
    if let Some(target) = &req.target {
        threads::validate_note_target(target)?;
    }
    let id = new_id();
    let start_now = agents.reserve(
        ReserveArgs {
            run_id: id.clone(),
            thread_id: req.thread_id.clone(),
            workspace_id: req.workspace_id.clone(),
            parent_run_id: None,
            parent_thread_id: None,
            lane: Lane::Ask,
            continued_from: None,
            sandbox: None,
            emit: req.emit.clone(),
            on_thread_changed: req.on_thread_changed.clone(),
        },
        delegate::MAX_HELPERS_PER_LEAD,
    )?;
    let context_json = serde_json::to_string(&req.context)?;
    let target_json = req
        .target
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    // Re-read the thread's current workspace AFTER reserving the thread so a
    // concurrent `thread_move` cannot leave the run under the old workspace.
    let saved = store.with(|s| -> Result<String> {
        let current_ws = threads::get_thread(s, &req.thread_id)?.workspace_id;
        threads::maybe_auto_title(s, &req.thread_id, &req.text)?;
        s.conn().execute(
            "INSERT INTO agent_runs
             (id, thread_id, workspace_id, mode, provider, model, text, prompt, context, target,
              parent_run_id, state, review, sandbox, base, started_at)
             VALUES (?1, ?2, ?3, 'ask', 'claude', ?4, ?5, ?6, ?7, ?8, NULL, ?9, 'none', '', '', ?10)",
            params![
                id,
                req.thread_id,
                current_ws,
                req.model,
                req.text,
                req.prompt,
                context_json,
                target_json,
                if start_now { "running" } else { "queued" },
                now_ms(),
            ],
        )?;
        Ok(current_ws)
    });
    match saved {
        Ok(current_ws) => {
            req.workspace_id = current_ws.clone();
            agents.set_workspace(&id, current_ws);
        }
        Err(e) => {
            agents.abort_reservation(&id);
            return Err(e);
        }
    }
    (req.on_thread_changed)(&req.workspace_id, &req.thread_id);
    if start_now {
        let id_clone = id.clone();
        std::thread::spawn(move || {
            run_ask_worker(store, agents, id_clone, req, false);
        });
    } else {
        let id_clone = id.clone();
        let store_for_cancel = store.clone();
        let thread_id = req.thread_id.clone();
        let workspace_id = req.workspace_id.clone();
        let emit_copy = req.emit.clone();
        let changed_copy = req.on_thread_changed.clone();
        let agents_clone = agents.clone();
        let registered = agents.set_pending(
            &id,
            Box::new(move || {
                run_ask_worker(store, agents_clone, id_clone, req, true);
            }),
        );
        if registered {
            emit_copy(state_event(&id, &thread_id, "queued", None));
        } else {
            let _ = store_for_cancel.with(|s| finish_run_db(s, &id, "cancelled", None, &[], "none"));
            let mut ev = state_event(&id, &thread_id, "cancelled", None);
            ev["review"] = json!("none");
            emit_copy(ev);
            changed_copy(&workspace_id, &thread_id);
        }
    }
    Ok(id)
}

pub(crate) fn proposal_internal(
    store: &Store,
    agents: &Agents,
    run_id: &str,
) -> Result<AgentProposal> {
    let (workspace_id, _, _, sandbox) = open_review(store, agents, run_id)?;
    let root = project_root(store, &workspace_id)?;
    let (raw_files, diff) = git::proposal(&sandbox)?;
    // Gather other open, non-active runs in this workspace to report `alsoIn`,
    // reading their changed paths without touching their index locks.
    let others: Vec<(String, Sandbox)> = {
        let conn = store.conn();
        let mut q = conn.prepare(
            "SELECT id, sandbox, base FROM agent_runs
             WHERE workspace_id = ?1 AND id != ?2 AND review = 'open' AND sandbox != ''
               AND state NOT IN ('queued', 'running', 'waiting')
             ORDER BY started_at ASC",
        )?;
        let rows = q.query_map(params![workspace_id, run_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                Sandbox {
                    root: r.get::<_, String>(1)?.into(),
                    base: r.get(2)?,
                },
            ))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut other_paths: Vec<(String, HashSet<String>)> = Vec::new();
    for (oid, osb) in others {
        if agents.is_active(&oid) {
            continue;
        }
        if let Ok(paths) = git::changed_paths_readonly(&osb) {
            other_paths.push((oid, paths));
        }
    }
    let all_paths: Vec<String> = raw_files.iter().map(|f| f.path.clone()).collect();
    let fits = git::check_fits(&root, &sandbox, &all_paths)?;
    let mut files = Vec::with_capacity(raw_files.len());
    for (file, fit) in raw_files.into_iter().zip(fits) {
        let also_in: Vec<String> = other_paths
            .iter()
            .filter(|(_, set)| set.contains(&file.path))
            .map(|(oid, _)| oid.clone())
            .collect();
        files.push(ProposalFile {
            path: file.path,
            status: file.status,
            fit,
            also_in,
        });
    }
    Ok(AgentProposal {
        run_id: run_id.into(),
        files,
        diff,
    })
}

pub(crate) fn accept_internal(
    store: &Store,
    agents: &Agents,
    run_id: &str,
    paths: &[String],
) -> Result<(String, String, Option<String>)> {
    let _guard = agents.accept_guard();
    let (workspace_id, thread_id, parent_thread_id, sandbox) = open_review(store, agents, run_id)?;
    if agents.has_active_helpers(run_id) {
        return Err(AppError::Invalid(
            "Wait for this run's helpers to finish, or stop them first.".into(),
        ));
    }
    let root = project_root(store, &workspace_id)?;
    git::accept(&root, &sandbox, paths)?;
    // Recorded before cleanup: the edits have landed even if removal fails.
    let updated = store.conn().execute(
        "UPDATE agent_runs SET review = 'accepted', accepted_paths = ?2 WHERE id = ?1 AND review = 'open'",
        params![run_id, serde_json::to_string(paths)?],
    )?;
    if updated == 0 {
        return Err(AppError::Invalid(
            "These changes were already handled.".into(),
        ));
    }
    let _ = git::discard(&root, &sandbox);
    Ok((workspace_id, thread_id, parent_thread_id))
}

pub(crate) fn reject_internal(
    store: &Store,
    agents: &Agents,
    run_id: &str,
) -> Result<(String, String, Option<String>)> {
    let _guard = agents.accept_guard();
    let (workspace_id, thread_id, parent_thread_id, sandbox) = open_review(store, agents, run_id)?;
    let updated = store.conn().execute(
        "UPDATE agent_runs SET review = 'rejected' WHERE id = ?1 AND review = 'open'",
        [run_id],
    )?;
    if updated == 0 {
        return Err(AppError::Invalid(
            "These changes were already handled.".into(),
        ));
    }
    // If the project folder was moved or the worktree was already pruned, still
    // remove Nagi's own folder under `runs/` and keep the review closed.
    let root = project_root(store, &workspace_id).ok();
    let discarded = root
        .as_ref()
        .is_some_and(|root| git::discard(root, &sandbox).is_ok());
    let ours = store.1.join("runs");
    if !discarded && sandbox.root.parent() == Some(&ours) {
        let _ = std::fs::remove_dir_all(&sandbox.root);
    }
    Ok((workspace_id, thread_id, parent_thread_id))
}

fn probe_version(program: &Path, timeout: Duration) -> std::result::Result<String, ProbeError> {
    let mut child = quiet(program)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ProbeError::Failed)?;
    crate::job::tie(&child);
    let pid = child.id();
    let (out_tx, out_rx) = mpsc::channel();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.take(MAX_PROBE_OUTPUT).read_to_end(&mut buf);
            let _ = out_tx.send(buf);
        });
    }
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break None;
                }
                std::thread::sleep(left.min(Duration::from_millis(25)));
            }
            Err(_) => {
                kill_tree(pid);
                let _ = child.kill();
                let _ = child.wait();
                return Err(ProbeError::Failed);
            }
        }
    };
    let Some(status) = status else {
        kill_tree(pid);
        let _ = child.kill();
        let _ = child.wait();
        return Err(ProbeError::TimedOut);
    };
    if !status.success() {
        return Err(ProbeError::Failed);
    }
    let bytes = out_rx
        .recv_timeout(Duration::from_millis(500))
        .unwrap_or_default();
    Ok(String::from_utf8_lossy(&bytes).trim().to_string())
}

#[tauri::command(async)]
pub fn agent_providers() -> Vec<ProviderInfo> {
    let check = |p: Provider| {
        let info = |version, reason: Option<String>| {
            let (reading_reason, models) = match p {
                Provider::Claude => (reason.clone(), ask::claude_models()),
                Provider::Codex => (Some(ask::CODEX_READING_REASON.into()), Vec::new()),
            };
            ProviderInfo {
                id: p.id(),
                name: p.name(),
                available: reason.is_none(),
                version,
                reason,
                reading_reason,
                models,
            }
        };
        let Some(program) = locate(p) else {
            let reason = format!("{} is not installed on this computer.", p.name());
            return info(None, Some(reason));
        };
        match probe_version(&program, PROBE_TIMEOUT) {
            Ok(text) => info(Some(text), None),
            Err(ProbeError::TimedOut) => {
                info(None, Some(format!("{} did not respond in time.", p.name())))
            }
            Err(ProbeError::Failed) => info(None, Some(format!("{} could not start.", p.name()))),
        }
    };
    std::thread::scope(|s| {
        Provider::ALL
            .map(|p| s.spawn(move || check(p)))
            .into_iter()
            .filter_map(|t| t.join().ok())
            .collect()
    })
}

#[tauri::command(async)]
pub fn ask_rules() -> String {
    ask::ASK_RULES.into()
}

#[tauri::command(async)]
pub fn thread_list(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    workspace_id: String,
) -> Result<Vec<ThreadSummary>> {
    threads::list_threads(&store, &agents, &workspace_id)
}

#[tauri::command(async)]
pub fn thread_create(store: State<'_, Store>, workspace_id: String) -> Result<Thread> {
    threads::create_thread(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn thread_open(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    workspace_id: String,
    thread_id: String,
) -> Result<ThreadContent> {
    threads::open_thread(&store, &agents, &workspace_id, &thread_id)
}

#[tauri::command(async)]
pub fn thread_rename(
    store: State<'_, Store>,
    thread_id: String,
    title: String,
) -> Result<Thread> {
    threads::rename_thread(&store, &thread_id, &title)
}

#[tauri::command(async)]
pub fn thread_save_draft(
    store: State<'_, Store>,
    thread_id: String,
    draft: ThreadDraft,
) -> Result<()> {
    threads::save_draft(&store, &thread_id, &draft)
}

#[tauri::command(async)]
pub fn thread_delete(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
) -> Result<()> {
    let workspace_id = threads::delete_thread(&store, &agents, &thread_id)?;
    emit_thread_changed(&app, &workspace_id, &thread_id);
    Ok(())
}

#[tauri::command(async)]
pub fn thread_move(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    workspace_id: String,
) -> Result<Thread> {
    let (old_ws, moved) = threads::move_thread(&store, &agents, &thread_id, &workspace_id)?;
    if old_ws != moved.workspace_id {
        emit_thread_changed(&app, &old_ws, &moved.id);
    }
    emit_thread_changed(&app, &moved.workspace_id, &moved.id);
    Ok(moved)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn ask_start(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    provider: String,
    model: Option<String>,
    text: String,
    prompt: String,
    context: Vec<ContextAttachment>,
    target: Option<NoteTarget>,
) -> Result<String> {
    let provider =
        Provider::from_id(&provider).ok_or_else(|| AppError::Invalid("Unknown agent.".into()))?;
    if provider == Provider::Codex {
        return Err(AppError::Unavailable(ask::CODEX_READING_REASON.into()));
    }
    let thread = threads::get_thread(&store, &thread_id)?;
    let program = locate(provider)
        .ok_or_else(|| AppError::Unavailable(format!("{} is not installed.", provider.name())))?;
    let (emit, on_thread_changed) = app_emit(&app);
    start_ask_internal(
        StoreRef::App(app),
        agents.inner().clone(),
        provider,
        AskRequest {
            thread_id,
            workspace_id: thread.workspace_id,
            model,
            text,
            prompt,
            context,
            target,
            program,
            emit,
            on_thread_changed,
        },
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn agent_start(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    provider: String,
    model: Option<String>,
    text: String,
    prompt: String,
    context: Vec<ContextAttachment>,
    continue_run_id: Option<String>,
    helpers: bool,
) -> Result<String> {
    let provider =
        Provider::from_id(&provider).ok_or_else(|| AppError::Invalid("Unknown agent.".into()))?;
    let thread = threads::get_thread(&store, &thread_id)?;
    let root = project_root(&store, &thread.workspace_id)?;
    require_trusted(&store, &thread.workspace_id)?;
    let program = locate(provider)
        .ok_or_else(|| AppError::Unavailable(format!("{} is not installed.", provider.name())))?;
    let own_exe = std::env::current_exe()?;
    let (emit, on_thread_changed) = app_emit(&app);
    let is_helper_thread = thread.parent_thread_id.is_some();
    start_build_internal(
        StoreRef::App(app),
        agents.inner().clone(),
        BuildRequest {
            thread_id,
            workspace_id: thread.workspace_id,
            parent_thread_id: thread.parent_thread_id,
            parent_run_id: None,
            lane: if is_helper_thread {
                Lane::Helper
            } else {
                Lane::Build
            },
            provider,
            model,
            text,
            prompt,
            context,
            continue_run_id,
            fixed_base_commit: None,
            helpers: helpers && !is_helper_thread,
            program,
            own_exe,
            project_root: root,
            emit,
            on_thread_changed,
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn delegate_internal(
    store: StoreRef,
    agents: Agents,
    thread_id: String,
    title: String,
    task: String,
    provider: Provider,
    model: Option<String>,
    share_run_id: Option<String>,
    program: PathBuf,
    own_exe: PathBuf,
    emit: Emit,
    on_thread_changed: ThreadChangedEmit,
) -> Result<Thread> {
    let task = task.trim();
    if task.is_empty() {
        return Err(AppError::Invalid("Write a task for the helper.".into()));
    }
    if task.len() > MAX_PROMPT {
        return Err(AppError::Invalid(
            "That helper task is too large.".into(),
        ));
    }
    ask::validate_model(provider, model.as_deref())?;
    let (parent, root, fixed_base_commit, shared_diff) = store.with(|s| -> Result<_> {
        let parent = threads::get_thread(s, &thread_id)?;
        if parent.parent_thread_id.is_some() {
            return Err(AppError::Invalid(
                "Helpers cannot start other helpers.".into(),
            ));
        }
        let root = project_root(s, &parent.workspace_id)?;
        require_trusted(s, &parent.workspace_id)?;
        let (commit, diff) = match share_run_id.as_deref() {
            Some(sid) => {
                let (c, d) = delegate::snapshot_shared_run(s, &agents, &parent.workspace_id, sid)?;
                (Some(c), d)
            }
            None => {
                git::verify_repo(&root)?;
                (None, String::new())
            }
        };
        Ok((parent, root, commit, diff))
    })?;
    let clean_title = if title.trim().is_empty() {
        threads::auto_title(task).unwrap_or_else(|| "Helper task".into())
    } else {
        title.trim().to_string()
    };
    let helper_thread = store.with(|s| {
        threads::create_helper_thread(s, &parent.workspace_id, &parent.id, None, &clean_title)
    })?;
    let (prompt, context) = delegate::build_helper_prompt(task, &shared_diff);
    let started = start_build_internal(
        store.clone(),
        agents,
        BuildRequest {
            thread_id: helper_thread.id.clone(),
            workspace_id: parent.workspace_id.clone(),
            parent_thread_id: Some(parent.id.clone()),
            parent_run_id: None,
            lane: Lane::Helper,
            provider,
            model,
            text: task.to_string(),
            prompt,
            context,
            continue_run_id: None,
            fixed_base_commit,
            helpers: false,
            program,
            own_exe,
            project_root: root,
            emit,
            on_thread_changed: on_thread_changed.clone(),
        },
    );
    if let Err(e) = started {
        let _ = store.with(|s| {
            s.conn()
                .execute("DELETE FROM threads WHERE id = ?1", [&helper_thread.id])
        });
        return Err(e);
    }
    on_thread_changed(&parent.workspace_id, &parent.id);
    Ok(helper_thread)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn agent_delegate(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    title: String,
    task: String,
    provider: String,
    model: Option<String>,
    share_run_id: Option<String>,
) -> Result<Thread> {
    let provider =
        Provider::from_id(&provider).ok_or_else(|| AppError::Invalid("Unknown agent.".into()))?;
    let _ = &store;
    let program = locate(provider)
        .ok_or_else(|| AppError::Unavailable(format!("{} is not installed.", provider.name())))?;
    let own_exe = std::env::current_exe()?;
    let (emit, on_thread_changed) = app_emit(&app);
    delegate_internal(
        StoreRef::App(app),
        agents.inner().clone(),
        thread_id,
        title,
        task,
        provider,
        model,
        share_run_id,
        program,
        own_exe,
        emit,
        on_thread_changed,
    )
}

#[tauri::command(async)]
pub fn agent_cancel(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<()> {
    agents.cancel(Some(&store), &run_id);
    Ok(())
}

#[tauri::command(async)]
pub fn agent_respond(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    request_id: String,
    allow: bool,
) -> Result<()> {
    agents.respond(Some(&store), &run_id, &request_id, allow)
}

#[tauri::command(async)]
pub fn agent_proposal(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<AgentProposal> {
    proposal_internal(&store, &agents, &run_id)
}

#[tauri::command(async)]
pub fn agent_accept(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    paths: Vec<String>,
) -> Result<()> {
    let (workspace_id, thread_id, parent_thread_id) =
        accept_internal(&store, &agents, &run_id, &paths)?;
    emit_thread_changed(&app, &workspace_id, &thread_id);
    if let Some(pt) = parent_thread_id {
        emit_thread_changed(&app, &workspace_id, &pt);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn agent_reject(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<()> {
    let (workspace_id, thread_id, parent_thread_id) = reject_internal(&store, &agents, &run_id)?;
    emit_thread_changed(&app, &workspace_id, &thread_id);
    if let Some(pt) = parent_thread_id {
        emit_thread_changed(&app, &workspace_id, &pt);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn run_set_outcome(
    app: AppHandle,
    store: State<'_, Store>,
    run_id: String,
    outcome: String,
) -> Result<()> {
    let (workspace_id, thread_id) = threads::set_run_outcome(&store, &run_id, &outcome)?;
    emit_thread_changed(&app, &workspace_id, &thread_id);
    Ok(())
}

#[cfg(test)]
mod tests;
