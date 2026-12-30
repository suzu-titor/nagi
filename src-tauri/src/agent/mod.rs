//! Runs coding and reading agents the person already has installed and signed in to.
//!
//! Build runs work in a trusted folder or a reviewable copy. Ask runs
//! execute with every tool turned off inside a fresh empty folder. Nagi holds
//! no provider credentials and never re-runs anything after a restart.
mod acp;
pub mod approval;
pub mod ask;
mod codex;
pub mod delegate;
pub mod found;
pub mod grok;
pub mod groups;
mod handshake;
pub mod history;
pub mod known;
pub mod limits;
pub mod place;
pub(crate) mod process;
pub mod prompts;
pub mod protocol;
pub mod queue;
pub mod quick;
pub mod rail;
mod reading;
mod recover;
pub(crate) mod review;
mod runs;
pub mod schedule;
mod sending;
pub mod session;
pub mod setup;
pub mod signin;
pub mod threads;
pub mod timed;
mod timeline;
pub mod tools;
pub mod usage;

use crate::{
    error::{AppError, Result},
    files::{project_root, require_trusted},
    store::Store,
    terminal::kill_tree,
};
use approval::Answer;
use protocol::Provider;
pub use recover::{forget, recover, require_idle};
use runs::{AskRequest, BuildRequest, Core, Message, Place};
pub use schedule::Agents;
use schedule::{Out, Permission};
use serde_json::json;
#[cfg(test)]
use std::sync::Arc;
use std::{
    cell::RefCell,
    ffi::OsString,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};
use threads::{
    AgentProposal, ContextAttachment, ModelInfo, NoteTarget, Origin, ProviderInfo, Thread,
    ThreadContent, ThreadDraft, ThreadSummary,
};

pub(crate) const MAX_PROMPT: usize = 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
/// Codex describes its models at length.
const MAX_PROBE_OUTPUT: u64 = 8 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ProbeError {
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
        .find(|p| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                p.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(windows)]
            p.is_file()
        })
}

fn cli_path() -> OsString {
    #[cfg(unix)]
    {
        crate::host::search_path()
    }
    #[cfg(windows)]
    {
        std::env::var_os("PATH").unwrap_or_default()
    }
}

/// Where its own installer puts it. A program that runs already does not hear that the PATH has
/// a new folder, and Nagi may have installed it a moment ago.
fn own_folder(provider: Provider) -> Option<PathBuf> {
    // The tests bring a PATH of their own, and what is on this PC is not in it.
    if std::env::var_os("NAGI_ONLY_PATH").is_some() {
        return None;
    }
    let home = found::home()?;
    Some(match provider {
        Provider::Claude => home.join(".local").join("bin"),
        Provider::Codex => PathBuf::from(std::env::var_os("APPDATA")?).join("npm"),
        Provider::Grok => home.join(".grok").join("bin"),
        Provider::Gemini => {
            let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
            local.join("agy").join("bin")
        }
        Provider::Kimi => home.join(".kimi-code").join("bin"),
    })
}

pub(crate) fn locate(provider: Provider) -> Option<PathBuf> {
    let (name, path) = (provider.program(), Some(cli_path()));
    find_program(name, path).or_else(|| find_program(name, Some(own_folder(provider)?.into())))
}

/// A quiet child process that does not believe it is nested in another agent
/// session when Nagi itself was started from one.
pub(crate) fn quiet(program: &Path) -> Command {
    let mut c = Command::new(program);
    #[cfg(unix)]
    {
        crate::job::group(&mut c);
        c.env("PATH", crate::host::search_path());
    }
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
        // CREATE_NO_WINDOW, and in tests ABOVE_NORMAL_PRIORITY_CLASS as well.
        c.creation_flags(0x0800_0000 | if cfg!(test) { 0x8000 } else { 0 });
    }
    c
}

pub(crate) fn claude_build_args(
    mcp_config: &Path,
    model: Option<&str>,
    effort: Option<&str>,
    helpers: bool,
    permission: Permission,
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
        "--input-format",
        "stream-json",
        "--permission-mode",
        // In each case what is not let through here asks the bridge, and Nagi decides there
        // what waits for the person. So that can change while the build works.
        if permission == Permission::All {
            "manual"
        } else {
            "acceptEdits"
        },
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
    if let Some(e) = effort {
        args.push("--effort".into());
        args.push(e.into());
    }
    if helpers {
        args.push("--allowedTools".into());
        args.push(
            [
                approval::DELEGATE_TOOL,
                approval::WAIT_TOOL,
                approval::READ_TOOL,
                approval::TAKE_TOOL,
            ]
            .join(",")
            .into(),
        );
    }
    args.push("--append-system-prompt".into());
    args.push(delegate::build_rules(Provider::Claude, helpers, permission).into());
    args
}

/// Codex in Nagi's own copy, kept in by its sandbox.
fn codex_args(message: &Message, pictures: &[&crate::uploads::Kept]) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "exec",
        "--json",
        "--sandbox",
        "workspace-write",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
    ]
    .map(Into::into)
    .into();
    if message.fast == Some(true) {
        let tier = format!("service_tier=\"{}\"", ask::CODEX_FAST);
        args.extend(["-c".into(), tier.into()]);
    }
    for (flag, value) in [("--model", &message.model), ("--effort", &message.effort)] {
        if let Some(value) = value {
            args.extend([flag.into(), value.into()]);
        }
    }
    for picture in pictures {
        args.extend(["--image".into(), crate::files::plain(&picture.path).into()]);
    }
    args.push("-".into());
    args
}

/// Passes everything that happens to runs on to the interface.
pub fn tell_interface(app: AppHandle) -> impl Fn(Out) + Send + 'static {
    move |out| {
        match out {
            Out::Event(event) => crate::windowing::tell(&app, "agent:event", event),
            Out::Changed {
                workspace_id,
                thread_id,
            } => crate::windowing::tell(
                &app,
                "thread:changed",
                json!({ "workspaceId": workspace_id, "threadId": thread_id }),
            ),
        };
    }
}

/// The first line a program prints about its version.
fn probe_version(program: &Path, timeout: Duration) -> std::result::Result<String, ProbeError> {
    let said = probe(program, &["--version"], timeout)?;
    let first = said.lines().find(|line| !line.trim().is_empty());
    Ok(first.unwrap_or_default().trim().to_string())
}

fn probe(
    program: &Path,
    about: &[&str],
    timeout: Duration,
) -> std::result::Result<String, ProbeError> {
    let mut child = quiet(program)
        .args(about)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ProbeError::Failed)?;
    #[cfg(windows)]
    crate::job::tie(&child);
    let pid = child.id();
    let (out_tx, out_rx) = mpsc::channel();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut said = Vec::new();
            let mut stdout = stdout;
            let _ = stdout
                .by_ref()
                .take(MAX_PROBE_OUTPUT)
                .read_to_end(&mut said);
            let _ = out_tx.send(said);
            // A program whose output is cut off would count as failed.
            let _ = std::io::copy(&mut stdout, &mut std::io::sink());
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
    // On a busy computer the line can arrive well after the program has ended.
    let left = deadline.saturating_duration_since(Instant::now());
    let bytes = out_rx
        .recv_timeout(left.max(Duration::from_millis(500)))
        .unwrap_or_default();
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Runs a short probe command and captures both stdout and stderr, returning `(success, combined)`.
pub(crate) fn probe_both(
    program: &Path,
    about: &[&str],
    timeout: Duration,
) -> std::result::Result<(bool, String), ProbeError> {
    let mut child = quiet(program)
        .args(about)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| ProbeError::Failed)?;
    #[cfg(windows)]
    crate::job::tie(&child);
    let pid = child.id();
    let (out_tx, out_rx) = mpsc::channel();
    let (err_tx, err_rx) = mpsc::channel();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut said = Vec::new();
            let mut stdout = stdout;
            let _ = stdout
                .by_ref()
                .take(MAX_PROBE_OUTPUT)
                .read_to_end(&mut said);
            let _ = out_tx.send(said);
            let _ = std::io::copy(&mut stdout, &mut std::io::sink());
        });
    }
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut said = Vec::new();
            let mut stderr = stderr;
            let _ = stderr
                .by_ref()
                .take(MAX_PROBE_OUTPUT)
                .read_to_end(&mut said);
            let _ = err_tx.send(said);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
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
    let wait = deadline
        .saturating_duration_since(Instant::now())
        .max(Duration::from_millis(500));
    let mut combined =
        String::from_utf8_lossy(&out_rx.recv_timeout(wait).unwrap_or_default()).into_owned();
    let err = String::from_utf8_lossy(
        &err_rx
            .recv_timeout(Duration::from_millis(200))
            .unwrap_or_default(),
    )
    .into_owned();
    if !err.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&err);
    }
    Ok((status.success(), combined))
}

#[tauri::command(async)]
pub fn agent_providers(app: AppHandle, anew: Option<bool>) -> Vec<ProviderInfo> {
    if anew == Some(true) {
        known::forget(&app);
    }
    let check = |p: Provider| {
        // What it said about its models, when that was asked for the sign-in already.
        let said = RefCell::new(None::<String>);
        let info = |installed: bool,
                    state: &'static str,
                    account: Option<String>,
                    version: Option<String>,
                    reason: Option<String>| {
            let mut own_model = None;
            let mut models = match (locate(p), &version, state) {
                (Some(program), Some(version), "connected") => match (p, &*said.borrow()) {
                    (Provider::Claude, _) => {
                        let said = known::claude(&app, &program, version).unwrap_or_default();
                        let (own, models) = ask::claude_models(&said);
                        own_model = own;
                        if models.is_empty() {
                            ask::claude_names()
                        } else {
                            models
                        }
                    }
                    (Provider::Grok, Some(said)) => {
                        own_model = ask::grok_default(said);
                        ask::grok_models(said)
                    }
                    (Provider::Gemini, Some(said)) => ask::gemini_models(said),
                    (Provider::Kimi, Some(said)) => ask::kimi_models(said),
                    _ => models_of(p, &program, version),
                },
                _ if p == Provider::Claude => ask::claude_names(),
                _ => Vec::new(),
            };
            // The person can change these in Codex at any time, so they are not kept with the list.
            if p == Provider::Codex {
                let set = codex_settings();
                if ask::codex_is_fast(&set) {
                    for fast in models.iter_mut().filter_map(|m| m.fast.as_mut()) {
                        fast.usual = true;
                    }
                }
                own_model = ask::codex_default(&set, &models);
            }
            let reading_reason = match p {
                Provider::Gemini => Some(ask::GEMINI_READING_REASON.into()),
                _ => reason.clone(),
            };
            ProviderInfo {
                id: p.id(),
                name: p.name(),
                available: state == "connected" && reason.is_none(),
                version,
                reason,
                reading_reason,
                helpers_reason: delegate::no_helpers(p),
                asks_edits: true,
                efforts: ask::efforts(p, None),
                models,
                own_model,
                state,
                account,
                installed,
                install_command: setup::install_command(p),
                login_command: setup::login_command(p),
                billing_note: Some(setup::billing_note(p)),
            }
        };
        let Some(program) = locate(p) else {
            let reason = format!("{} is not installed on this computer.", p.name());
            return info(false, "setup_required", None, None, Some(reason));
        };
        let version = match probe_version(&program, PROBE_TIMEOUT) {
            Ok(text) => text,
            Err(ProbeError::TimedOut) => {
                return info(
                    true,
                    "unavailable",
                    None,
                    None,
                    Some(format!("{} did not respond in time.", p.name())),
                );
            }
            Err(ProbeError::Failed) => {
                return info(
                    true,
                    "unavailable",
                    None,
                    None,
                    Some(format!("{} could not start.", p.name())),
                );
            }
        };
        let auth = match p {
            Provider::Grok | Provider::Gemini | Provider::Kimi => {
                let Some((auth, words)) = known::ask(&app, p, &program, &version) else {
                    let reason = format!("{} has not answered yet.", p.name());
                    return info(true, "checking", None, Some(version), Some(reason));
                };
                said.replace(Some(words));
                auth
            }
            _ => setup::look(p, &program, PROBE_TIMEOUT).0,
        };
        match auth {
            setup::AuthCheck::Connected(account) => {
                info(true, "connected", account, Some(version), None)
            }
            setup::AuthCheck::Unknown => info(true, "connected", None, Some(version), None),
            setup::AuthCheck::SignedOut => info(
                true,
                "connect",
                None,
                Some(version),
                Some(format!("{} is installed, but not signed in yet.", p.name())),
            ),
            setup::AuthCheck::TimedOut => info(
                true,
                "unavailable",
                None,
                Some(version),
                Some(format!("{} did not respond in time.", p.name())),
            ),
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

fn codex_settings() -> String {
    let folder = std::env::var_os("CODEX_HOME").map(PathBuf::from);
    let folder = folder.or_else(|| found::home().map(|h| h.join(".codex")));
    let said = folder.and_then(|f| std::fs::read_to_string(f.join("config.toml")).ok());
    said.unwrap_or_default()
}

/// The models a provider's own program lists. That can take it seconds, so a list is read once
/// for each version. One that could not be read is asked for again the next time.
fn models_of(provider: Provider, program: &Path, version: &str) -> Vec<ModelInfo> {
    static KNOWN: Mutex<Vec<(String, Vec<ModelInfo>)>> = Mutex::new(Vec::new());
    let key = format!("{} {version}", provider.id());
    let known = |all: &[(String, Vec<ModelInfo>)]| {
        let found = all.iter().find(|(k, _)| *k == key)?;
        Some(found.1.clone())
    };
    if let Some(found) = known(&KNOWN.lock().unwrap()) {
        return found;
    }
    let ask = |about: &[&str], read: fn(&str) -> Vec<ModelInfo>| {
        let said = probe(program, about, PROBE_TIMEOUT).unwrap_or_default();
        read(&said)
    };
    let found = match provider {
        Provider::Claude => return ask::claude_names(),
        Provider::Grok => ask(&["models"], ask::grok_models),
        Provider::Gemini => ask(&["models"], ask::gemini_models),
        // They come with the look for the sign-in.
        Provider::Kimi => return Vec::new(),
        Provider::Codex => std::thread::scope(|s| {
            // The list for this account, or else the one that came with the program.
            let own = s.spawn(|| ask(&["debug", "models"], ask::codex_models));
            let bundled = ask(&["debug", "models", "--bundled"], ask::codex_models);
            let own = own.join().unwrap_or_default();
            if own.is_empty() {
                bundled
            } else {
                own
            }
        }),
    };
    if !found.is_empty() {
        KNOWN.lock().unwrap().push((key, found.clone()));
    }
    found
}

/// The same texts that the agents are given before a message.
fn rules_for(
    mode: &str,
    provider: Provider,
    helpers: bool,
    permission: Permission,
) -> Result<String> {
    match mode {
        "ask" => Ok(ask::ASK_RULES.into()),
        "build" => Ok(delegate::build_rules(provider, helpers, permission)),
        _ => Err(AppError::Invalid("Choose ask or build mode.".into())),
    }
}

#[tauri::command(async)]
pub fn run_rules(
    agents: State<'_, Agents>,
    mode: String,
    helpers: bool,
    provider: Option<String>,
    permission: Option<Permission>,
) -> Result<String> {
    let provider = provider.as_deref().and_then(Provider::from_id);
    let provider = provider.unwrap_or(Provider::Claude);
    rules_for(
        &mode,
        provider,
        helpers,
        permission.unwrap_or(agents.choices().permission),
    )
}

#[tauri::command(async)]
pub fn run_prompt(store: State<'_, Store>, run_id: String) -> Result<String> {
    threads::prompt_of(&store, &run_id)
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
pub fn thread_find(store: State<'_, Store>, query: String) -> Result<Vec<String>> {
    threads::find_threads(&store, &query)
}

#[tauri::command(async)]
pub fn thread_create(
    store: State<'_, Store>,
    workspace_id: String,
    origin: Origin,
) -> Result<Thread> {
    threads::create_thread(&store, &workspace_id, origin)
}

/// Files a conversation under Browse, Research or Build. This is the only way its
/// origin changes, and only the person asks for it.
#[tauri::command(async)]
pub fn thread_set_origin(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    origin: Option<Origin>,
) -> Result<Thread> {
    let filed = threads::set_origin(&store, &thread_id, origin)?;
    agents.changed(&filed.workspace_id, &filed.id);
    Ok(filed)
}

/// Makes a new conversation with the messages that this one has so far.
#[tauri::command(async)]
pub fn thread_copy(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    origin: Origin,
    workspace_id: Option<String>,
) -> Result<Thread> {
    let copy = threads::copy_thread(&store, &thread_id, origin, workspace_id.as_deref())?;
    agents.changed(&copy.workspace_id, &copy.id);
    Ok(copy)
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
pub fn thread_rename(store: State<'_, Store>, thread_id: String, title: String) -> Result<Thread> {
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

/// A conversation has changed, and so has the one that shows it as a helper.
fn tell_changed(agents: &Agents, workspace_id: &str, thread_id: &str, lead: Option<&str>) {
    for id in [Some(thread_id), lead].into_iter().flatten() {
        agents.changed(workspace_id, id);
    }
}

#[tauri::command(async)]
pub fn thread_delete(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
) -> Result<()> {
    let was = threads::delete_thread(&store, &agents, &thread_id)?;
    agents.pool().forget(&thread_id);
    tell_changed(
        &agents,
        &was.workspace_id,
        &was.id,
        was.parent_thread_id.as_deref(),
    );
    Ok(())
}

#[tauri::command(async)]
pub fn thread_move(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    workspace_id: String,
) -> Result<Thread> {
    let (before, moved) = threads::move_thread(&store, &agents, &thread_id, &workspace_id)?;
    if before != moved.workspace_id {
        agents.pool().forget(&thread_id);
        agents.changed(&before, &moved.id);
    }
    agents.changed(&moved.workspace_id, &moved.id);
    Ok(moved)
}

/// The provider and where it is installed.
fn installed(provider: &str) -> Result<(Provider, PathBuf)> {
    let provider =
        Provider::from_id(provider).ok_or_else(|| AppError::Invalid("Unknown agent.".into()))?;
    let program = locate(provider)
        .ok_or_else(|| AppError::Unavailable(format!("{} is not installed.", provider.name())))?;
    Ok((provider, program))
}

fn place_of(thread: Thread) -> Place {
    Place {
        workspace_id: thread.workspace_id,
        thread_id: thread.id,
        parent_thread_id: thread.parent_thread_id,
        parent_run_id: None,
        new_title: None,
    }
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
    effort: Option<String>,
    text: String,
    prompt: String,
    context: Vec<ContextAttachment>,
    earlier: Vec<String>,
    target: Option<NoteTarget>,
) -> Result<String> {
    let thread = threads::get_thread(&store, &thread_id)?;
    let (provider, program) = installed(&provider)?;
    let core = Core {
        store: StoreRef::App(app),
        agents: agents.inner().clone(),
    };
    runs::start_ask(
        &core,
        AskRequest {
            place: place_of(thread),
            message: Message {
                waiting: None,
                model,
                effort,
                fast: None,
                text,
                prompt,
                context,
                current: None,
                earlier,
            },
            provider,
            target,
            program,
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
    effort: Option<String>,
    fast: Option<bool>,
    text: String,
    prompt: String,
    context: Vec<ContextAttachment>,
    earlier: Vec<String>,
    current: Option<String>,
    continue_run_id: Option<String>,
    helpers: bool,
    helpers_at_once: Option<usize>,
    permission: Option<Permission>,
) -> Result<String> {
    let thread = threads::get_thread(&store, &thread_id)?;
    let project_root = project_root(&store, &thread.workspace_id)?;
    require_trusted(&store, &thread.workspace_id)?;
    let (provider, program) = installed(&provider)?;
    let core = Core {
        store: StoreRef::App(app),
        agents: agents.inner().clone(),
    };
    runs::start_build(
        &core,
        BuildRequest {
            helpers: helpers && thread.parent_thread_id.is_none(),
            helpers_at_once: helpers_at_once.filter(|n| *n > 0),
            permission,
            place: place_of(thread),
            message: Message {
                waiting: None,
                model,
                effort,
                fast,
                text,
                prompt,
                context,
                current,
                earlier,
            },
            provider,
            continue_run_id,
            base: None,
            program,
            own_exe: std::env::current_exe()?,
            project_root,
        },
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn agent_delegate(
    app: AppHandle,
    agents: State<'_, Agents>,
    thread_id: String,
    title: String,
    task: String,
    provider: String,
    model: Option<String>,
    effort: Option<String>,
    share_run_id: Option<String>,
) -> Result<Thread> {
    let (provider, program) = installed(&provider)?;
    let core = Core {
        store: StoreRef::App(app),
        agents: agents.inner().clone(),
    };
    delegate::delegate_by_hand(
        &core,
        delegate::ByHand {
            thread_id,
            title,
            task,
            provider,
            model,
            effort,
            share_run_id,
            program,
            own_exe: std::env::current_exe()?,
        },
    )
}

#[tauri::command(async)]
pub fn agent_cancel(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<()> {
    agents.cancel(&store, &run_id);
    Ok(())
}

#[tauri::command(async)]
pub fn agent_respond(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    request_id: String,
    allow: bool,
    // What to do instead, with a no.
    said: Option<String>,
) -> Result<()> {
    let said = said.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let answer = if allow {
        Answer::Allow
    } else {
        Answer::Refuse(said)
    };
    agents.respond(&store, &run_id, &request_id, answer)
}

/// Changes what a build at work may do without asking.
#[tauri::command(async)]
pub fn agent_permission(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    permission: Permission,
) -> Result<()> {
    agents.set_permission(&store, &run_id, permission)
}

/// Everything that waits for a yes or no, in every project.
#[tauri::command(async)]
pub fn agent_questions(store: State<'_, Store>) -> Result<Vec<threads::OpenQuestion>> {
    threads::open_questions(&store)
}

#[tauri::command(async)]
pub fn agent_proposal(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<AgentProposal> {
    review::proposal(&store, &agents, &run_id)
}

fn decided(agents: &Agents, open: &review::Open) {
    let lead = open.parent_thread_id.as_deref();
    tell_changed(agents, &open.workspace_id, &open.thread_id, lead);
}

#[tauri::command(async)]
pub fn agent_accept(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    paths: Vec<String>,
) -> Result<()> {
    decided(&agents, &review::accept(&store, &agents, &run_id, &paths)?);
    Ok(())
}

#[tauri::command(async)]
pub fn agent_reject(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<()> {
    decided(&agents, &review::reject(&store, &agents, &run_id)?);
    Ok(())
}

#[tauri::command(async)]
pub fn run_set_outcome(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    outcome: String,
) -> Result<()> {
    let (workspace_id, thread_id) = threads::set_run_outcome(&store, &run_id, &outcome)?;
    agents.changed(&workspace_id, &thread_id);
    Ok(())
}

#[cfg(test)]
mod tests;
