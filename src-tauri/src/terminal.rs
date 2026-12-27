//! Real terminals through the Windows pseudo console. Nothing is ever re-run
//! after a restart; the interface only reopens an empty shell on request.
use crate::{
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    store::{new_id, Store},
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{AppHandle, State, Window};

const MAX_WRITE: usize = 1024 * 1024;
/// How much of what a terminal has written can be shown again, in another window.
const KEPT: usize = 256 * 1024;

/// The end of what a terminal has written, and how much that was in all.
#[derive(Default)]
struct Written {
    text: String,
    at: u64,
}

impl Written {
    fn add(&mut self, more: &str) -> u64 {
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
        self.at
    }
}

/// A terminal as a window takes it up: what it has written so far, and how much that was.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Opened {
    id: String,
    text: String,
    at: u64,
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
    project: String,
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

    /// The terminal that is still running in a project.
    fn running(&self, project: &str) -> Option<Opened> {
        let sessions = self.lock();
        let (id, session) = sessions.iter().find(|(_, s)| s.project == project)?;
        let written = session.written.lock().unwrap_or_else(|e| e.into_inner());
        Some(Opened {
            id: id.clone(),
            text: written.text.clone(),
            at: written.at,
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
        shell.cwd(plain(cwd));
        shell.env("TERM", "xterm-256color");
        #[cfg(unix)]
        shell.env("PATH", crate::host::search_path());
        let mut child = pair.slave.spawn_command(shell).map_err(failed)?;
        drop(pair.slave);
        let pipes = (pair.master.try_clone_reader())
            .and_then(|reader| Ok((reader, pair.master.take_writer()?)));
        let (mut reader, writer) = pipes.map_err(|e| {
            let _ = child.kill();
            failed(e)
        })?;
        let id = new_id();
        let written = Arc::new(Mutex::new(Written::default()));
        self.lock().insert(
            id.clone(),
            Session {
                master: pair.master,
                writer: Arc::new(Mutex::new(writer)),
                killer: child.clone_killer(),
                pid: child.process_id(),
                project: project.to_owned(),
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
                    let at = written.lock().unwrap_or_else(|e| e.into_inner()).add(&text);
                    on_data(&data_id, text, at);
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
        Ok(id)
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
    #[cfg(unix)]
    if let Ok(group @ 2..) = i32::try_from(pid) {
        // PTYs start a session. Agents and previews start a process group.
        unsafe {
            libc::killpg(group, libc::SIGKILL);
        }
    }
}

/// Shows a project's terminal in the window that asks. One that is running goes on there, as
/// when Build has gone to a window of its own, and the window that had it lets go of it.
#[tauri::command(async)]
pub fn terminal_open(
    app: AppHandle,
    window: Window,
    store: State<'_, Store>,
    terminals: State<'_, Terminals>,
    workspace_id: String,
    cols: u16,
    rows: u16,
) -> Result<Opened> {
    let root = project_root(&store, &workspace_id)?;
    require_trusted(&store, &workspace_id)?;
    // One after the other, or two windows that ask at once would each start one.
    static OPENING: Mutex<()> = Mutex::new(());
    let _opening = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(running) = terminals.running(&workspace_id) {
        let gone = json!({ "id": running.id });
        crate::windowing::tell_others(&window, "terminal:taken", gone);
        return Ok(running);
    }
    let exits = app.clone();
    let id = terminals.open(
        &workspace_id,
        &root,
        cols,
        rows,
        move |id, data, at| {
            let said = json!({ "id": id, "data": data, "at": at });
            crate::windowing::tell(&app, "terminal:data", said);
        },
        move |id, code| {
            crate::windowing::tell(&exits, "terminal:exit", json!({ "id": id, "code": code }));
        },
    )?;
    Ok(Opened {
        id,
        ..Opened::default()
    })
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
    #[cfg(windows)]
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

    #[cfg(windows)]
    #[test]
    fn runs_resizes_and_closes_a_real_shell() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let (done, exited) = mpsc::channel();
        let all = Terminals::default();
        let id = all
            .open(
                "harbour",
                dir.path(),
                80,
                24,
                move |_, d, _| {
                    let _ = tx.send(d);
                },
                move |_, code| {
                    let _ = done.send(code);
                },
            )
            .unwrap();
        // The console asks for the cursor position before it prints anything.
        all.write(&id, "\x1b[1;1R").unwrap();
        all.write(&id, "Write-Output ('na' + 'gi-ok')\r").unwrap();
        let start = Instant::now();
        let mut seen = String::new();
        while !seen.contains("nagi-ok") && start.elapsed() < Duration::from_secs(90) {
            if let Ok(d) = rx.recv_timeout(Duration::from_millis(500)) {
                seen.push_str(&d);
            }
        }
        assert!(seen.contains("nagi-ok"), "output was: {seen:?}");
        assert!(all.running("lights").is_none());
        let again = all.running("harbour").unwrap();
        assert_eq!(again.id, id);
        assert!(again.text.contains("nagi-ok") && again.at >= again.text.len() as u64);
        all.resize(&id, 120, 40).unwrap();
        all.close(&id);
        exited.recv_timeout(Duration::from_secs(30)).unwrap();
        assert!(all.write(&id, "x").is_err());
    }
}
