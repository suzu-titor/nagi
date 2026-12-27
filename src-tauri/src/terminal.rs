//! Real terminals through the Windows pseudo console. Nothing is ever re-run
//! after a restart; the interface only reopens an empty shell on request.
//! Several terminals can run per conversation, starting in the folder it works in.
use crate::{
    commits,
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    preview::find_url,
    store::{new_id, Store},
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
};
use tauri::{AppHandle, State, Window};

const MAX_WRITE: usize = 1024 * 1024;
/// How much of what a terminal has written can be shown again, in another window.
const KEPT: usize = 256 * 1024;
/// Maximum running terminals per project.
const MAX_PER_PROJECT: usize = 16;
const MAX_SERVERS: usize = 8;

static ORDER: AtomicU64 = AtomicU64::new(1);

/// The end of what a terminal has written, and how much that was in all.
#[derive(Default)]
struct Written {
    text: String,
    at: u64,
    line_tail: String,
    servers: Vec<String>,
}

impl Written {
    fn add(&mut self, more: &str) -> (u64, Vec<String>) {
        self.text.push_str(more);
        self.at += more.len() as u64;
        // Cut now and then, and at the start of a line, where no colour is cut in half.
        if self.text.len() > 2 * KEPT {
            let from = self.text.len() - KEPT;
            let line = self.text.as_bytes()[from..]
                .iter()
                .position(|b| *b == b'\n');
            let cut = line.map_or(self.text.len(), |n| from + n + 1);
            self.text.drain(..cut);
        }
        // Notice local dev-server URLs printed in output.
        let mut found = Vec::new();
        self.line_tail.push_str(more);
        if self.line_tail.len() > 8 * 1024 {
            let keep = self.line_tail.len() - 4 * 1024;
            let start = self.line_tail.ceil_char_boundary(keep);
            self.line_tail.drain(..start);
        }
        while let Some(pos) = self.line_tail.find(['\n', '\r']) {
            let line = self.line_tail[..pos].to_string();
            self.line_tail.drain(..=pos);
            if let Some(url) = find_url(&line) {
                if !self.servers.contains(&url) && self.servers.len() < MAX_SERVERS {
                    self.servers.push(url.clone());
                    found.push(url);
                }
            }
        }
        (self.at, found)
    }
}

/// A terminal as a window takes it up: what it has written so far, and how much that was.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub id: String,
    pub text: String,
    pub at: u64,
    pub title: String,
    pub cwd: String,
    pub servers: Vec<String>,
}

/// Summary of a running terminal, returned by `terminal_list`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub title: String,
    pub cwd: String,
    pub running: bool,
    pub servers: Vec<String>,
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
    project: String,
    thread_id: Option<String>,
    title: String,
    cwd: String,
    order: u64,
    written: Arc<Mutex<Written>>,
}

#[derive(Default, Clone)]
pub struct Terminals(Arc<Mutex<HashMap<String, Session>>>);

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 1000),
        rows: rows.clamp(1, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn failed(e: impl std::fmt::Display) -> AppError {
    AppError::Unavailable(format!("The terminal could not start: {e}"))
}

/// Splits off a trailing incomplete UTF-8 sequence so that a character cut in
/// half by a read is completed by the next one instead of being garbled.
pub fn take_text(pending: &mut Vec<u8>) -> String {
    let mut keep = 0;
    for back in 1..=pending.len().min(3) {
        let byte = pending[pending.len() - back];
        if byte & 0b1100_0000 == 0b1000_0000 {
            continue;
        }
        let need = match byte {
            0xF0..=0xF7 => 4,
            0xE0..=0xEF => 3,
            0xC0..=0xDF => 2,
            _ => 1,
        };
        if need > back {
            keep = back;
        }
        break;
    }
    let tail = pending.split_off(pending.len() - keep);
    let text = String::from_utf8_lossy(pending).into_owned();
    *pending = tail;
    text
}

impl Terminals {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Session>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn snapshot(id: &str, session: &Session) -> Opened {
        let written = session.written.lock().unwrap_or_else(|e| e.into_inner());
        Opened {
            id: id.to_owned(),
            text: written.text.clone(),
            at: written.at,
            title: session.title.clone(),
            cwd: session.cwd.clone(),
            servers: written.servers.clone(),
        }
    }

    /// Re-attaches a specific terminal by id if it belongs to `project`.
    pub fn by_id(&self, project: &str, id: &str) -> Option<Opened> {
        let sessions = self.lock();
        let session = sessions.get(id)?;
        if session.project != project {
            return None;
        }
        Some(Self::snapshot(id, session))
    }

    /// The first terminal of a conversation, or of a new one that is not begun yet.
    pub fn running(&self, project: &str, thread_id: Option<&str>) -> Option<Opened> {
        let sessions = self.lock();
        let mut matching: Vec<_> = sessions
            .iter()
            .filter(|(_, s)| s.project == project && s.thread_id.as_deref() == thread_id)
            .collect();
        matching.sort_by_key(|(_, s)| s.order);
        let (id, session) = matching.first()?;
        Some(Self::snapshot(id, session))
    }

    pub fn list(&self, project: &str, thread_id: Option<&str>) -> Vec<TerminalInfo> {
        let sessions = self.lock();
        let mut items: Vec<_> = sessions
            .iter()
            .filter(|(_, s)| s.project == project && s.thread_id.as_deref() == thread_id)
            .collect();
        items.sort_by_key(|(_, s)| s.order);
        items
            .into_iter()
            .map(|(id, s)| {
                let servers = s
                    .written
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .servers
                    .clone();
                TerminalInfo {
                    id: id.clone(),
                    title: s.title.clone(),
                    cwd: s.cwd.clone(),
                    running: true,
                    servers,
                }
            })
            .collect()
    }

    /// What was opened before a conversation was begun belongs to it from now on.
    pub fn adopt(&self, project: &str, thread_id: &str) {
        for session in self.lock().values_mut() {
            if session.project == project && session.thread_id.is_none() {
                session.thread_id = Some(thread_id.to_owned());
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn open_for(
        &self,
        project: &str,
        thread_id: Option<String>,
        title: Option<String>,
        cwd: &Path,
        cols: u16,
        rows: u16,
        on_data: impl Fn(&str, String, u64) + Send + 'static,
        on_server: impl Fn(&str, String) + Send + 'static,
        on_exit: impl Fn(&str, Option<u32>) + Send + 'static,
    ) -> Result<Opened> {
        let count = self
            .lock()
            .values()
            .filter(|s| s.project == project)
            .count();
        if count >= MAX_PER_PROJECT {
            return Err(AppError::Invalid(format!(
                "Close one of the {MAX_PER_PROJECT} open terminals before starting another."
            )));
        }
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(failed)?;
        let mut shell = if cfg!(windows) {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
            c
        } else {
            CommandBuilder::new_default_prog()
        };
        let clean_cwd = plain(cwd);
        let cwd_text = clean_cwd.to_string_lossy().into_owned();
        shell.cwd(&clean_cwd);
        shell.env("TERM", "xterm-256color");
        let mut child = pair.slave.spawn_command(shell).map_err(failed)?;
        drop(pair.slave);
        let pipes = (pair.master.try_clone_reader())
            .and_then(|reader| Ok((reader, pair.master.take_writer()?)));
        let (mut reader, writer) = pipes.map_err(|e| {
            let _ = child.kill();
            failed(e)
        })?;
        let id = new_id();
        let order = ORDER.fetch_add(1, Ordering::Relaxed);
        let label = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| format!("Terminal {}", count + 1));
        let written = Arc::new(Mutex::new(Written::default()));
        self.lock().insert(
            id.clone(),
            Session {
                master: pair.master,
                writer: Arc::new(Mutex::new(writer)),
                killer: child.clone_killer(),
                pid: child.process_id(),
                project: project.to_owned(),
                thread_id,
                title: label.clone(),
                cwd: cwd_text.clone(),
                order,
                written: written.clone(),
            },
        );
        let data_id = id.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 16 * 1024];
            let mut pending = Vec::new();
            while let Ok(n) = reader.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                pending.extend_from_slice(&buffer[..n]);
                let text = take_text(&mut pending);
                if !text.is_empty() {
                    let (at, urls) = written.lock().unwrap_or_else(|e| e.into_inner()).add(&text);
                    on_data(&data_id, text, at);
                    for url in urls {
                        on_server(&data_id, url);
                    }
                }
            }
        });
        let (exit_id, all) = (id.clone(), self.clone());
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code());
            // Dropping the session closes the pseudo console and ends the reader.
            let session = all.lock().remove(&exit_id);
            drop(session);
            on_exit(&exit_id, code);
        });
        Ok(Opened {
            id,
            text: String::new(),
            at: 0,
            title: label,
            cwd: cwd_text,
            servers: Vec::new(),
        })
    }

    pub fn open(
        &self,
        project: &str,
        cwd: &Path,
        cols: u16,
        rows: u16,
        on_data: impl Fn(&str, String, u64) + Send + 'static,
        on_exit: impl Fn(&str, Option<u32>) + Send + 'static,
    ) -> Result<String> {
        Ok(self
            .open_for(
                project,
                None,
                None,
                cwd,
                cols,
                rows,
                on_data,
                |_, _| {},
                on_exit,
            )?
            .id)
    }

    pub fn write(&self, id: &str, data: &str) -> Result<()> {
        if data.len() > MAX_WRITE {
            return Err(AppError::Invalid("That paste is too large.".into()));
        }
        // The map lock is released first: a full input pipe must not block
        // other terminals, resizing or closing.
        let writer = self.lock().get(id).map(|s| s.writer.clone());
        let writer = writer.ok_or_else(ended)?;
        let mut writer = writer.lock().unwrap_or_else(|e| e.into_inner());
        writer.write_all(data.as_bytes())?;
        writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        let sessions = self.lock();
        let session = sessions.get(id).ok_or_else(ended)?;
        session.master.resize(size(cols, rows)).map_err(failed)
    }

    pub fn close(&self, id: &str) {
        let session = self.lock().remove(id);
        if let Some(mut s) = session {
            if let Some(pid) = s.pid {
                kill_tree(pid);
            }
            let _ = s.killer.kill();
        }
    }

    /// The shells at work, by project.
    pub(crate) fn roots(&self) -> Vec<(String, crate::servers::Root)> {
        let all = self.lock();
        let shells = all.values().filter_map(|s| Some((s, s.pid?)));
        shells
            .map(|(s, pid)| (s.project.clone(), crate::servers::Root::Shell(pid)))
            .collect()
    }

    /// Ends the terminals of every project that `gone` is true of.
    pub fn close_where(&self, gone: impl Fn(&str) -> bool) {
        let ids: Vec<_> = {
            let all = self.lock();
            let gone = all.iter().filter(|(_, s)| gone(&s.project));
            gone.map(|(id, _)| id.clone()).collect()
        };
        for id in ids {
            self.close(&id);
        }
    }

    pub fn close_all(&self) {
        self.close_where(|_| true);
    }
}

fn ended() -> AppError {
    AppError::NotFound("That terminal has ended.".into())
}

/// Ends a process and everything it started.
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .creation_flags(0x0800_0000)
            .output();
    }
    #[cfg(not(windows))]
    let _ = pid;
}

/// Resolves where a terminal starts: the conversation's working folder (worktree or project)
/// when available, otherwise the project root. Always requires the project to be trusted first.
fn terminal_cwd(
    store: &Store,
    workspace_id: &str,
    thread_id: Option<&str>,
) -> Result<std::path::PathBuf> {
    require_trusted(store, workspace_id)?;
    let root = project_root(store, workspace_id)?;
    if let Some(tid) = thread_id.filter(|s| !s.trim().is_empty()) {
        if let Ok(work) = commits::work_of(store, tid) {
            if work.workspace_id == workspace_id && work.folder.is_dir() {
                return Ok(work.folder);
            }
        }
    }
    Ok(root)
}

/// Opens or re-attaches a terminal in the conversation's working folder.
/// With `fresh: true` starts a new shell; with `id` re-attaches that specific shell;
/// otherwise continues the conversation's existing shell if one is running.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn terminal_open(
    app: AppHandle,
    window: Window,
    store: State<'_, Store>,
    terminals: State<'_, Terminals>,
    workspace_id: String,
    cols: u16,
    rows: u16,
    thread_id: Option<String>,
    id: Option<String>,
    fresh: Option<bool>,
    title: Option<String>,
    command: Option<String>,
) -> Result<Opened> {
    let cwd = terminal_cwd(&store, &workspace_id, thread_id.as_deref())?;
    // One after the other, or two windows that ask at once would each start one.
    static OPENING: Mutex<()> = Mutex::new(());
    let _opening = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(wanted) = id.as_deref().filter(|s| !s.is_empty()) {
        if let Some(running) = terminals.by_id(&workspace_id, wanted) {
            let gone = json!({ "id": running.id });
            crate::windowing::tell_others(&window, "terminal:taken", gone);
            return Ok(running);
        }
    }
    if !fresh.unwrap_or(false) && command.as_deref().is_none_or(|c| c.trim().is_empty()) {
        if let Some(running) = terminals.running(&workspace_id, thread_id.as_deref()) {
            let gone = json!({ "id": running.id });
            crate::windowing::tell_others(&window, "terminal:taken", gone);
            return Ok(running);
        }
    }
    let data_app = app.clone();
    let server_app = app.clone();
    let exits = app.clone();
    let ws_for_server = workspace_id.clone();
    let tid_for_server = thread_id.clone();
    let opened = terminals.open_for(
        &workspace_id,
        thread_id,
        title,
        &cwd,
        cols,
        rows,
        move |id, data, at| {
            let said = json!({ "id": id, "data": data, "at": at });
            crate::windowing::tell(&data_app, "terminal:data", said);
        },
        move |id, url| {
            let found = json!({
                "id": id,
                "workspaceId": ws_for_server,
                "threadId": tid_for_server,
                "url": url,
            });
            crate::windowing::tell(&server_app, "terminal:server", found);
        },
        move |id, code| {
            crate::windowing::tell(&exits, "terminal:exit", json!({ "id": id, "code": code }));
        },
    )?;
    if let Some(line) = command.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        let _ = terminals.write(&opened.id, &format!("{line}\r"));
    }
    Ok(opened)
}

#[tauri::command(async)]
pub fn terminal_adopt(terminals: State<'_, Terminals>, workspace_id: String, thread_id: String) {
    terminals.adopt(&workspace_id, &thread_id);
}

#[tauri::command(async)]
pub fn terminal_list(
    store: State<'_, Store>,
    terminals: State<'_, Terminals>,
    workspace_id: String,
    thread_id: Option<String>,
) -> Result<Vec<TerminalInfo>> {
    let _ = project_root(&store, &workspace_id)?;
    Ok(terminals.list(&workspace_id, thread_id.as_deref()))
}

#[tauri::command(async)]
pub fn terminal_write(terminals: State<'_, Terminals>, id: String, data: String) -> Result<()> {
    terminals.write(&id, &data)
}

#[tauri::command(async)]
pub fn terminal_resize(
    terminals: State<'_, Terminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    terminals.resize(&id, cols, rows)
}

#[tauri::command(async)]
pub fn terminal_close(terminals: State<'_, Terminals>, id: String) -> Result<()> {
    terminals.close(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    #[test]
    fn characters_split_across_reads_survive() {
        let source = "a é 語 🌤 z";
        for cut in 0..=source.len() {
            let mut pending = source.as_bytes()[..cut].to_vec();
            let mut out = take_text(&mut pending);
            pending.extend_from_slice(&source.as_bytes()[cut..]);
            out.push_str(&take_text(&mut pending));
            assert_eq!(out, source, "cut at {cut}");
            assert!(pending.is_empty());
        }
    }

    #[test]
    fn only_the_end_of_a_long_output_is_kept() {
        let mut written = Written::default();
        let line = format!("{}\n", "x".repeat(99));
        for _ in 0..10_000 {
            written.add(&line);
        }
        assert_eq!(written.at, 1_000_000);
        assert!(written.text.len() <= 2 * KEPT && written.text.len() >= KEPT - 100);
        assert!(written.text.starts_with("xxx") && written.text.len() % 100 == 0);
        written.add(&"é".repeat(2 * KEPT));
        assert!(written.text.is_empty(), "one endless line is let go of");
    }

    #[test]
    fn notices_local_dev_server_urls_in_output() {
        let mut written = Written::default();
        let (_, first) = written.add("  ➜  Local:   \x1b[36mhttp://localhost:5173/\x1b[39m\r\n");
        assert_eq!(first, vec!["http://localhost:5173/"]);
        // Duplicate URLs are reported only once.
        let (_, second) = written.add("Listening at http://localhost:5173/\n");
        assert!(second.is_empty());
        // External URLs are ignored.
        let (_, third) = written.add("Docs: https://example.com\n");
        assert!(third.is_empty());
        assert_eq!(written.servers, vec!["http://localhost:5173/"]);
    }

    #[test]
    fn untrusted_project_cannot_resolve_terminal_cwd() {
        let store = Store::in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES ('w1', 'Untrusted', ?1, 0, 1, 1)",
                [dir.path().to_string_lossy().as_ref()],
            )
            .unwrap();
        assert!(matches!(
            terminal_cwd(&store, "w1", None),
            Err(AppError::Untrusted)
        ));
    }

    #[cfg(windows)]
    #[test]
    fn runs_multiple_shells_per_project_and_closes_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let (done, exited) = mpsc::channel();
        let all = Terminals::default();
        let first = all
            .open_for(
                "harbour",
                Some("t1".into()),
                Some("Server".into()),
                dir.path(),
                80,
                24,
                move |_, d, _| {
                    let _ = tx.send(d);
                },
                |_, _| {},
                move |_, code| {
                    let _ = done.send(code);
                },
            )
            .unwrap();
        let second = all
            .open_for(
                "harbour",
                None,
                Some("Tests".into()),
                dir.path(),
                80,
                24,
                |_, _, _| {},
                |_, _| {},
                |_, _| {},
            )
            .unwrap();
        assert_ne!(first.id, second.id);
        // Each conversation has its own, and a new one keeps its own when it is begun.
        assert_eq!(all.list("harbour", Some("t1")).len(), 1);
        assert_eq!(all.list("harbour", None)[0].id, second.id);
        all.adopt("harbour", "t1");
        assert!(all.list("harbour", None).is_empty());
        let listed = all.list("harbour", Some("t1"));
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].title, "Server");
        assert_eq!(listed[1].title, "Tests");

        // The console asks for the cursor position before it prints anything.
        all.write(&first.id, "\x1b[1;1R").unwrap();
        all.write(&first.id, "Write-Output ('na' + 'gi-ok')\r")
            .unwrap();
        let start = Instant::now();
        let mut seen = String::new();
        while !seen.contains("nagi-ok") && start.elapsed() < Duration::from_secs(90) {
            if let Ok(d) = rx.recv_timeout(Duration::from_millis(500)) {
                seen.push_str(&d);
            }
        }
        assert!(seen.contains("nagi-ok"), "output was: {seen:?}");
        assert!(all.running("lights", None).is_none());
        let again = all.by_id("harbour", &first.id).unwrap();
        assert_eq!(again.id, first.id);
        assert!(again.text.contains("nagi-ok") && again.at >= again.text.len() as u64);
        all.resize(&first.id, 120, 40).unwrap();
        all.close(&first.id);
        all.close(&second.id);
        exited.recv_timeout(Duration::from_secs(30)).unwrap();
        assert!(all.write(&first.id, "x").is_err());
        assert!(all.list("harbour", Some("t1")).is_empty());
    }
}
