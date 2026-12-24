//! Runs a coding agent the person already has installed and signed in to.
//!
//! Every run edits a disposable Git worktree, never the open project. The
//! person reviews the result and accepts or rejects it. Nagi holds no
//! provider credentials and never re-runs anything after a restart.
pub mod approval;
pub mod protocol;

use crate::{
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    git::{self, GitFile, Sandbox},
    store::{new_id, now_ms, Store},
    terminal::kill_tree,
    UI_WEBVIEW,
};
use protocol::{Item, Parsed, Provider};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::OsString,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_PROMPT: usize = 1024 * 1024;
const MAX_TRANSCRIPT_SAVE_GAP: Duration = Duration::from_secs(2);
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_PROBE_OUTPUT: u64 = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
enum ProbeError {
    TimedOut,
    Failed,
}

type Emit = Arc<dyn Fn(Value) + Send + Sync>;

#[derive(Default)]
struct Live {
    workspace_id: String,
    pid: Option<u32>,
    cancelled: bool,
    questions: HashMap<String, (mpsc::Sender<bool>, Question)>,
    transcript: Vec<Item>,
    /// How many items have been announced. Lets the interface join a run that
    /// is under way without missing or repeating any.
    seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    request_id: String,
    name: String,
    detail: String,
}

#[derive(Clone, Default)]
pub struct Agents(Arc<Mutex<HashMap<String, Live>>>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    id: &'static str,
    name: &'static str,
    available: bool,
    version: Option<String>,
    reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRun {
    pub id: String,
    pub workspace_id: String,
    pub provider: String,
    pub prompt: String,
    pub state: String,
    pub message: Option<String>,
    pub transcript: Vec<Item>,
    pub questions: Vec<Question>,
    /// The last announced item that `transcript` already includes.
    pub seq: u64,
    /// "open", "none", "accepted" or "rejected".
    pub review: String,
    pub started_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    run_id: String,
    files: Vec<GitFile>,
    diff: String,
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
fn quiet(program: &Path) -> Command {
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

fn claude_args(mcp_config: &Path) -> Vec<OsString> {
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

struct Job {
    id: String,
    provider: Provider,
    program: PathBuf,
    prompt: String,
    sandbox: Sandbox,
    /// This app's own program, started again as the approval bridge.
    own_exe: PathBuf,
}

impl Agents {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Live>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn cancel(&self, run_id: &str) {
        let pid = {
            let mut all = self.lock();
            let Some(live) = all.get_mut(run_id) else {
                return;
            };
            live.cancelled = true;
            live.questions.clear(); // dropped senders count as refusals
            live.pid
        };
        if let Some(pid) = pid {
            kill_tree(pid);
        }
    }

    pub fn cancel_all(&self) {
        let ids: Vec<_> = self.lock().keys().cloned().collect();
        ids.iter().for_each(|id| self.cancel(id));
    }

    pub fn respond(&self, run_id: &str, request_id: &str, allow: bool) -> Result<()> {
        let sender = self
            .lock()
            .get_mut(run_id)
            .and_then(|l| l.questions.remove(request_id));
        sender
            .and_then(|(s, _)| s.send(allow).ok())
            .ok_or_else(|| AppError::NotFound("That question is no longer open.".into()))
    }

    fn ask(&self, run_id: &str, q: approval::Question, emit: &Emit) -> bool {
        let request_id = new_id();
        let (tx, rx) = mpsc::channel();
        let question = Question {
            request_id: request_id.clone(),
            detail: protocol::describe(&q.name, &q.input),
            name: q.name,
        };
        let mut event = json!(question);
        event["runId"] = json!(run_id);
        event["at"] = json!(now_ms());
        event["kind"] = json!("approval");
        {
            let mut all = self.lock();
            match all.get_mut(run_id) {
                Some(live) if !live.cancelled => live.questions.insert(request_id, (tx, question)),
                _ => return false,
            };
        }
        emit(event);
        emit(state_event(run_id, "waiting", None));
        let allow = rx.recv().unwrap_or(false);
        let resumed = self
            .lock()
            .get(run_id)
            .is_some_and(|l| l.questions.is_empty() && !l.cancelled);
        if resumed {
            emit(state_event(run_id, "running", None));
        }
        allow
    }

    /// Runs to completion on the calling thread and returns the final state.
    fn execute(
        &self,
        job: &Job,
        emit: &Emit,
        save: &dyn Fn(&[Item]),
    ) -> (&'static str, Option<String>, Vec<Item>) {
        let mut items = Vec::new();
        let outcome = self.drive(job, emit, save, &mut items);
        let cancelled = self.lock().get(&job.id).is_some_and(|l| l.cancelled);
        let (state, message) = match outcome {
            _ if cancelled => ("cancelled", None),
            Ok(None) => ("done", None),
            Ok(Some(message)) => ("failed", Some(message)),
            Err(e) => ("failed", Some(e.to_string())),
        };
        (state, message, items)
    }

    fn drive(
        &self,
        job: &Job,
        emit: &Emit,
        save: &dyn Fn(&[Item]),
        items: &mut Vec<Item>,
    ) -> Result<Option<String>> {
        let mut command = quiet(&job.program);
        let mut listener = None;
        let mut config = None;
        match job.provider {
            Provider::Claude => {
                let (agents, id, emit) = (self.clone(), job.id.clone(), emit.clone());
                let l = approval::Listener::start(move |q| agents.ask(&id, q, &emit))?;
                let file = job.sandbox.root.with_extension("mcp.json");
                std::fs::write(&file, approval::mcp_config(&job.own_exe.to_string_lossy()))?;
                command.args(claude_args(&plain(&file))).envs(l.env());
                // A person may take a long time to answer.
                command.env("MCP_TOOL_TIMEOUT", "86400000");
                listener = Some(l);
                config = Some(file);
            }
            Provider::Codex => {
                command.args(CODEX_ARGS);
            }
        }
        let result = self.pump(job, command, emit, save, items);
        if let Some(l) = listener {
            l.stop();
        }
        if let Some(file) = config {
            let _ = std::fs::remove_file(file);
        }
        result
    }

    fn pump(
        &self,
        job: &Job,
        mut command: Command,
        emit: &Emit,
        save: &dyn Fn(&[Item]),
        items: &mut Vec<Item>,
    ) -> Result<Option<String>> {
        let mut child = command
            .current_dir(plain(&job.sandbox.root))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        crate::job::tie(&child);
        let cancelled = match self.lock().get_mut(&job.id) {
            Some(live) => {
                live.pid = Some(child.id());
                live.cancelled
            }
            None => true,
        };
        if cancelled {
            kill_tree(child.id());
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
            let n = (&mut reader)
                .take(32 * 1024 * 1024)
                .read_until(b'\n', &mut line)?;
            if n == 0 {
                break;
            }
            for parsed in job.provider.parse(&String::from_utf8_lossy(&line)) {
                match parsed {
                    Parsed::Finished(outcome) => finished = Some(outcome),
                    Parsed::Item(item) => {
                        let mut event = serde_json::to_value(&item)?;
                        event["runId"] = json!(job.id);
                        event["at"] = json!(now_ms());
                        if let Some(live) = self.lock().get_mut(&job.id) {
                            protocol::push(&mut live.transcript, item.clone());
                            live.seq += 1;
                            event["seq"] = json!(live.seq);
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
        let status = child.wait()?;
        let said = errors.join().unwrap_or_default();
        Ok(match finished {
            Some(outcome) => outcome,
            None if status.success() => None,
            None if said.trim().is_empty() => Some("The agent stopped unexpectedly.".into()),
            None => Some(protocol::clip(said.trim())),
        })
    }
}

fn state_event(run_id: &str, state: &str, message: Option<&str>) -> Value {
    json!({ "runId": run_id, "at": now_ms(), "kind": "state", "state": state, "message": message })
}

fn save_transcript(store: &Store, id: &str, items: &[Item]) -> Result<()> {
    store.conn().execute(
        "UPDATE agent_runs SET transcript = ?2 WHERE id = ?1",
        params![id, serde_json::to_string(items)?],
    )?;
    Ok(())
}

fn finish(
    store: &Store,
    id: &str,
    state: &str,
    message: Option<&str>,
    items: &[Item],
    review: &str,
) -> Result<()> {
    save_transcript(store, id, items)?;
    store.conn().execute(
        "UPDATE agent_runs SET state = ?2, message = ?3, review = ?4 WHERE id = ?1",
        params![id, state, message, review],
    )?;
    Ok(())
}

/// Runs that were active when Nagi last closed are marked as stopped. Their
/// edits stay available for review. Nothing is started again.
pub fn recover(store: &Store) -> Result<()> {
    store.conn().execute(
        "UPDATE agent_runs SET state = 'failed', message = 'Nagi closed while this was running.'
         WHERE state IN ('running', 'waiting')",
        [],
    )?;
    // A run that ended with Nagi could not remove its temporary files.
    for file in std::fs::read_dir(store.1.join("runs"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let path = file.path();
        let name = path.to_string_lossy();
        if name.ends_with(".mcp.json") || name.ends_with(".index") {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(())
}

fn runs(store: &Store, workspace_id: &str) -> Result<Vec<AgentRun>> {
    let conn = store.conn();
    let mut query = conn.prepare(
        "SELECT id, workspace_id, provider, prompt, state, message, transcript, review, started_at
         FROM (SELECT * FROM agent_runs WHERE workspace_id = ?1 ORDER BY started_at DESC LIMIT 50)
         ORDER BY started_at",
    )?;
    let rows = query.query_map([workspace_id], |r| {
        Ok(AgentRun {
            id: r.get(0)?,
            workspace_id: r.get(1)?,
            provider: r.get(2)?,
            prompt: r.get(3)?,
            state: r.get(4)?,
            message: r.get(5)?,
            transcript: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(),
            questions: vec![],
            seq: 0,
            review: r.get(7)?,
            started_at: r.get(8)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Removes the working copies of a project that is leaving Nagi's list.
pub fn forget(store: &Store, agents: &Agents, workspace_id: &str) -> Result<()> {
    if agents
        .lock()
        .values()
        .any(|l| l.workspace_id == workspace_id)
    {
        return Err(AppError::Invalid(
            "An agent is still working in this project. Stop it first.".into(),
        ));
    }
    let open: Vec<Sandbox> = {
        let conn = store.conn();
        let mut query = conn.prepare(
            "SELECT sandbox, base FROM agent_runs WHERE workspace_id = ?1 AND review = 'open'",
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

/// The workspace and sandbox of a finished run whose edits await review.
fn open_review(store: &Store, agents: &Agents, run_id: &str) -> Result<(String, Sandbox)> {
    if agents.lock().contains_key(run_id) {
        return Err(AppError::Invalid(
            "Wait for the agent to finish, or stop it first.".into(),
        ));
    }
    let row: Option<(String, String, String, String)> = store
        .conn()
        .query_row(
            "SELECT workspace_id, sandbox, base, review FROM agent_runs WHERE id = ?1",
            [run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    match row {
        Some((workspace, root, base, review)) if review == "open" => Ok((
            workspace,
            Sandbox {
                root: root.into(),
                base,
            },
        )),
        Some(_) => Err(AppError::Invalid(
            "These changes were already handled.".into(),
        )),
        None => Err(AppError::NotFound("That run no longer exists.".into())),
    }
}

fn close_review(store: &Store, run_id: &str, review: &str) -> Result<()> {
    store.conn().execute(
        "UPDATE agent_runs SET review = ?2 WHERE id = ?1",
        params![run_id, review],
    )?;
    Ok(())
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
        let info = |version, reason| ProviderInfo {
            id: p.id(),
            name: p.name(),
            available: Option::is_none(&reason),
            version,
            reason,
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
pub fn agent_start(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    workspace_id: String,
    provider: String,
    prompt: String,
) -> Result<String> {
    if prompt.trim().is_empty() {
        return Err(AppError::Invalid("Write what you want changed.".into()));
    }
    if prompt.len() > MAX_PROMPT {
        return Err(AppError::Invalid(
            "That is too much to send. Remove some context.".into(),
        ));
    }
    let provider =
        Provider::from_id(&provider).ok_or_else(|| AppError::Invalid("Unknown agent.".into()))?;
    require_trusted(&store, &workspace_id)?;
    let root = project_root(&store, &workspace_id)?;
    let program = locate(provider)
        .ok_or_else(|| AppError::Unavailable(format!("{} is not installed.", provider.name())))?;
    let own_exe = std::env::current_exe()?;
    let id = new_id();
    {
        // Reserved under one lock so two quick clicks cannot start two runs.
        let mut all = agents.lock();
        if all.values().any(|l| l.workspace_id == workspace_id) {
            return Err(AppError::Invalid(
                "An agent is already working in this project.".into(),
            ));
        }
        all.insert(
            id.clone(),
            Live {
                workspace_id: workspace_id.clone(),
                ..Default::default()
            },
        );
    }
    let prepared = (|| {
        let folder = store.1.join("runs");
        std::fs::create_dir_all(&folder)?;
        let sandbox = git::create_sandbox(&root, &folder.join(&id))?;
        let saved = store.conn().execute(
            "INSERT INTO agent_runs
             (id, workspace_id, provider, prompt, state, review, sandbox, base, started_at)
             VALUES (?1, ?2, ?3, ?4, 'running', 'open', ?5, ?6, ?7)",
            params![
                id,
                workspace_id,
                provider.id(),
                prompt,
                sandbox.root.to_string_lossy(),
                sandbox.base,
                now_ms()
            ],
        );
        if let Err(e) = saved {
            let _ = git::discard(&root, &sandbox);
            return Err(e.into());
        }
        Ok::<_, AppError>(sandbox)
    })();
    let sandbox = match prepared {
        Ok(s) => s,
        Err(e) => {
            agents.lock().remove(&id);
            return Err(e);
        }
    };
    let job = Job {
        id: id.clone(),
        provider,
        program,
        prompt,
        sandbox,
        own_exe,
    };
    let agents = agents.inner().clone();
    std::thread::spawn(move || {
        let target = app.clone();
        let emit: Emit = Arc::new(move |event| {
            let _ = target.emit_to(UI_WEBVIEW, "agent:event", event);
        });
        emit(state_event(&job.id, "running", None));
        let store = app.state::<Store>();
        let save = |items: &[Item]| {
            let _ = save_transcript(&store, &job.id, items);
        };
        let (state, message, items) = agents.execute(&job, &emit, &save);
        // Nothing to review means nothing to keep.
        let empty = git::proposal(&job.sandbox).is_ok_and(|(files, _)| files.is_empty());
        let review = if empty { "none" } else { "open" };
        if empty {
            let _ = git::discard(&root, &job.sandbox);
        }
        let _ = finish(&store, &job.id, state, message.as_deref(), &items, review);
        agents.lock().remove(&job.id);
        let mut ended = state_event(&job.id, state, message.as_deref());
        ended["review"] = json!(review);
        emit(ended);
    });
    Ok(id)
}

#[tauri::command(async)]
pub fn agent_runs(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    workspace_id: String,
) -> Result<Vec<AgentRun>> {
    // Taken before the saved runs, so a run that finishes meanwhile is read as finished.
    let live = agents
        .lock()
        .iter()
        .find(|(_, l)| l.workspace_id == workspace_id)
        .map(|(id, l)| {
            let questions: Vec<_> = l.questions.values().map(|(_, q)| q.clone()).collect();
            (id.clone(), questions, l.transcript.clone(), l.seq)
        });
    let mut all = runs(&store, &workspace_id)?;
    if let Some((id, questions, transcript, seq)) = live {
        if let Some(run) = all.iter_mut().find(|r| r.id == id && r.state == "running") {
            if !questions.is_empty() {
                run.state = "waiting".into();
            }
            (run.questions, run.transcript, run.seq) = (questions, transcript, seq);
        }
    }
    Ok(all)
}

#[tauri::command(async)]
pub fn agent_cancel(agents: State<'_, Agents>, run_id: String) -> Result<()> {
    agents.cancel(&run_id);
    Ok(())
}

#[tauri::command(async)]
pub fn agent_respond(
    agents: State<'_, Agents>,
    run_id: String,
    request_id: String,
    allow: bool,
) -> Result<()> {
    agents.respond(&run_id, &request_id, allow)
}

#[tauri::command(async)]
pub fn agent_proposal(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<Proposal> {
    let (_, sandbox) = open_review(&store, &agents, &run_id)?;
    let (files, diff) = git::proposal(&sandbox)?;
    Ok(Proposal {
        run_id,
        files,
        diff,
    })
}

#[tauri::command(async)]
pub fn agent_accept(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    paths: Vec<String>,
) -> Result<()> {
    let (workspace_id, sandbox) = open_review(&store, &agents, &run_id)?;
    let root = project_root(&store, &workspace_id)?;
    git::accept(&root, &sandbox, &paths)?;
    // Recorded before cleanup: the edits have landed even if removal fails.
    close_review(&store, &run_id, "accepted")?;
    let _ = git::discard(&root, &sandbox);
    Ok(())
}

#[tauri::command(async)]
pub fn agent_reject(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<()> {
    let (workspace_id, sandbox) = open_review(&store, &agents, &run_id)?;
    let root = project_root(&store, &workspace_id)?;
    git::discard(&root, &sandbox)?;
    close_review(&store, &run_id, "rejected")
}

#[cfg(test)]
mod tests;
