//! Real terminals through the Windows pseudo console. Nothing is ever re-run
//! after a restart; the interface only reopens an empty shell on request.
use crate::{
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    store::{new_id, Store},
    UI_WEBVIEW,
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{AppHandle, Emitter, State};

const MAX_WRITE: usize = 1024 * 1024;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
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

    pub fn open(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
        on_data: impl Fn(&str, String) + Send + 'static,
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
        let mut child = pair.slave.spawn_command(shell).map_err(failed)?;
        drop(pair.slave);
        let pipes = (pair.master.try_clone_reader())
            .and_then(|reader| Ok((reader, pair.master.take_writer()?)));
        let (mut reader, writer) = pipes.map_err(|e| {
            let _ = child.kill();
            failed(e)
        })?;
        let id = new_id();
        self.lock().insert(
            id.clone(),
            Session {
                master: pair.master,
                writer: Arc::new(Mutex::new(writer)),
                killer: child.clone_killer(),
                pid: child.process_id(),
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
                    on_data(&data_id, text);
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

    pub fn close_all(&self) {
        let ids: Vec<_> = self.lock().keys().cloned().collect();
        for id in ids {
            self.close(&id);
        }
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

#[tauri::command(async)]
pub fn terminal_open(
    app: AppHandle,
    store: State<'_, Store>,
    terminals: State<'_, Terminals>,
    workspace_id: String,
    cols: u16,
    rows: u16,
) -> Result<String> {
    let root = project_root(&store, &workspace_id)?;
    require_trusted(&store, &workspace_id)?;
    let exits = app.clone();
    terminals.open(
        &root,
        cols,
        rows,
        move |id, data| {
            let _ = app.emit_to(
                UI_WEBVIEW,
                "terminal:data",
                json!({ "id": id, "data": data }),
            );
        },
        move |id, code| {
            let _ = exits.emit_to(
                UI_WEBVIEW,
                "terminal:exit",
                json!({ "id": id, "code": code }),
            );
        },
    )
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

    #[cfg(windows)]
    #[test]
    fn runs_resizes_and_closes_a_real_shell() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let (done, exited) = mpsc::channel();
        let all = Terminals::default();
        let id = all
            .open(
                dir.path(),
                80,
                24,
                move |_, d| {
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
        while !seen.contains("nagi-ok") && start.elapsed() < Duration::from_secs(30) {
            if let Ok(d) = rx.recv_timeout(Duration::from_millis(500)) {
                seen.push_str(&d);
            }
        }
        assert!(seen.contains("nagi-ok"), "output was: {seen:?}");
        all.resize(&id, 120, 40).unwrap();
        all.close(&id);
        exited.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(all.write(&id, "x").is_err());
    }
}
