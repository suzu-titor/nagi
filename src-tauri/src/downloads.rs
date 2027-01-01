//! Browser downloads: WebView2 DownloadStarting handling, progress, pause/resume/cancel,
//! shell open/reveal, and SQLite history. Never opens files automatically; preserves MOTW.
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::{
    collections::HashMap,
    sync::{mpsc, LazyLock, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};

const MAX_FILENAME: usize = 180;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const RESERVED_STEMS: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM¹", "COM²", "COM³", "LPT¹", "LPT²", "LPT³", "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3",
    "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadState {
    InProgress,
    Paused,
    Completed,
    Cancelled,
    Failed,
}

impl DownloadState {
    fn as_str(self) -> &'static str {
        match self {
            Self::InProgress => "in_progress",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "in_progress" => Self::InProgress,
            "paused" => Self::Paused,
            "completed" => Self::Completed,
            "cancelled" => Self::Cancelled,
            _ => Self::Failed,
        }
    }

    fn is_active(self) -> bool {
        matches!(self, Self::InProgress | Self::Paused)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub id: String,
    pub url: String,
    pub file_name: String,
    pub path: String,
    pub mime_type: String,
    pub bytes_received: i64,
    pub total_bytes: Option<i64>,
    pub state: DownloadState,
    pub can_resume: bool,
    pub error: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub file_exists: bool,
}

fn read_row(row: &Row<'_>) -> rusqlite::Result<Download> {
    let path: String = row.get(3)?;
    let state = DownloadState::parse(&row.get::<_, String>(7)?);
    Ok(Download {
        id: row.get(0)?,
        url: row.get(1)?,
        file_name: row.get(2)?,
        path,
        mime_type: row.get(4)?,
        bytes_received: row.get(5)?,
        total_bytes: row.get(6)?,
        state,
        can_resume: row.get::<_, i64>(8)? != 0,
        error: row.get(9)?,
        started_at: row.get(10)?,
        ended_at: row.get(11)?,
        file_exists: false,
    })
}

/// Looks whether the file is still there, which only matters once it is done. Never while the
/// store is held: a folder on a network that does not answer takes seconds.
fn look_for(mut dl: Download) -> Download {
    dl.file_exists = !dl.state.is_active() && Path::new(&dl.path).is_file();
    dl
}

fn missing() -> AppError {
    AppError::NotFound("That download is no longer in the list.".into())
}

/// Marks unfinished downloads from a previous run as interrupted.
pub fn recover(store: &Store) -> Result<()> {
    let now = now_ms();
    store.conn().execute(
        "UPDATE downloads
         SET state = 'failed',
             can_resume = 0,
             error = COALESCE(error, 'Interrupted when Nagi closed.'),
             ended_at = COALESCE(ended_at, ?1)
         WHERE state IN ('in_progress', 'paused')",
        [now],
    )?;
    // Going on with one needs WebView2's own hold of it, which ended with the last run.
    store.conn().execute(
        "UPDATE downloads SET can_resume = 0 WHERE can_resume != 0",
        [],
    )?;
    Ok(())
}

pub fn insert(store: &Store, dl: &Download) -> Result<()> {
    store.conn().execute(
        "INSERT INTO downloads (
            id, url, file_name, path, mime_type, bytes_received, total_bytes,
            state, can_resume, error, started_at, ended_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            dl.id,
            dl.url,
            dl.file_name,
            dl.path,
            dl.mime_type,
            dl.bytes_received,
            dl.total_bytes,
            dl.state.as_str(),
            i64::from(dl.can_resume),
            dl.error,
            dl.started_at,
            dl.ended_at,
        ],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn update_record(
    store: &Store,
    id: &str,
    bytes_received: i64,
    total_bytes: Option<i64>,
    state: DownloadState,
    can_resume: bool,
    error: Option<&str>,
    ended_at: Option<i64>,
) -> Result<Option<Download>> {
    let conn = store.conn();
    let changed = conn.execute(
        "UPDATE downloads
         SET bytes_received = ?2,
             total_bytes = COALESCE(?3, total_bytes),
             state = ?4,
             can_resume = ?5,
             error = ?6,
             ended_at = ?7
         WHERE id = ?1",
        params![
            id,
            bytes_received,
            total_bytes,
            state.as_str(),
            i64::from(can_resume),
            error,
            ended_at,
        ],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    let found = conn
        .query_row(
            "SELECT id, url, file_name, path, mime_type, bytes_received, total_bytes,
                    state, can_resume, error, started_at, ended_at
             FROM downloads WHERE id = ?1",
            [id],
            read_row,
        )
        .optional()?;
    drop(conn);
    Ok(found.map(look_for))
}

pub fn list_all(store: &Store) -> Result<Vec<Download>> {
    let conn = store.conn();
    let mut stmt = conn.prepare(
        "SELECT id, url, file_name, path, mime_type, bytes_received, total_bytes,
                state, can_resume, error, started_at, ended_at
         FROM downloads
         ORDER BY started_at DESC, id DESC",
    )?;
    let rows = stmt
        .query_map([], read_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    drop(conn);
    Ok(rows.into_iter().map(look_for).collect())
}

pub fn get_one(store: &Store, id: &str) -> Result<Download> {
    let found = store
        .conn()
        .query_row(
            "SELECT id, url, file_name, path, mime_type, bytes_received, total_bytes,
                    state, can_resume, error, started_at, ended_at
             FROM downloads WHERE id = ?1",
            [id],
            read_row,
        )
        .optional()?;
    found.map(look_for).ok_or_else(missing)
}

pub fn remove_one(store: &Store, id: &str) -> Result<()> {
    let conn = store.conn();
    let state: Option<String> = conn
        .query_row("SELECT state FROM downloads WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?;
    if DownloadState::parse(&state.ok_or_else(missing)?).is_active() {
        return Err(AppError::Invalid(
            "Cancel this download before removing it from the list.".into(),
        ));
    }
    conn.execute("DELETE FROM downloads WHERE id = ?1", [id])?;
    Ok(())
}

/// Clears finished download rows from the list without deleting files on disk. Returns their ids.
pub fn clear_list(store: &Store, since: Option<i64>) -> Result<Vec<String>> {
    let conn = store.conn();
    let mut rows = conn.prepare(
        "DELETE FROM downloads
         WHERE state NOT IN ('in_progress', 'paused') AND started_at >= ?1 RETURNING id",
    )?;
    let gone = rows.query_map([since.unwrap_or(i64::MIN)], |r| r.get(0))?;
    Ok(gone.collect::<rusqlite::Result<_>>()?)
}

/// The whole list, with what is still coming in, for when Nagi ends and leaves nothing behind.
pub fn clear_all(store: &Store) -> Result<()> {
    store.conn().execute("DELETE FROM downloads", [])?;
    Ok(())
}

/// Sanitizes an untrusted filename from a server or WebView2 into a safe Windows filename.
pub fn sanitize_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| {
            // Direction overrides can make a downloaded extension read backwards.
            if c.is_control()
                || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        return "download".into();
    }
    let truncated: String = trimmed.chars().take(MAX_FILENAME).collect();
    let truncated = truncated.trim().trim_end_matches(['.', ' ']);
    if truncated.is_empty() {
        return "download".into();
    }
    let stem = truncated.split('.').next().unwrap_or(truncated).trim();
    if RESERVED_STEMS.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        format!("file_{truncated}")
    } else {
        truncated.to_owned()
    }
}

/// Picks a non-colliding path in `dir` (`name.ext`, `name (1).ext`, ...).
pub fn unique_target_path(dir: &Path, file_name: &str) -> PathBuf {
    free_target_path(dir, file_name, Path::exists)
}

fn free_target_path(dir: &Path, file_name: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let safe = sanitize_filename(file_name);
    let candidate = dir.join(&safe);
    if !taken(&candidate) {
        return candidate;
    }
    let (stem, ext) = match safe.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, Some(e)),
        _ => (safe.as_str(), None),
    };
    for n in 1..10_000u32 {
        let name = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        let next = dir.join(name);
        if !taken(&next) {
            return next;
        }
    }
    dir.join(format!("{}-{}", new_id(), safe))
}

#[cfg(windows)]
pub fn default_download_dir() -> Result<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_Downloads, SHGetKnownFolderPath, KF_FLAG_DEFAULT},
    };
    unsafe {
        if let Ok(pwstr) = SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None) {
            let s = pwstr.to_string().unwrap_or_default();
            CoTaskMemFree(Some(pwstr.0.cast()));
            if !s.is_empty() {
                return Ok(PathBuf::from(s));
            }
        }
    }
    std::env::var_os("USERPROFILE")
        .map(|p| PathBuf::from(p).join("Downloads"))
        .ok_or_else(|| AppError::Unavailable("Could not locate your Downloads folder.".into()))
}

#[cfg(not(windows))]
pub fn default_download_dir() -> Result<PathBuf> {
    Ok(std::env::temp_dir())
}

pub fn resolve_download_dir(configured: Option<&str>) -> Result<PathBuf> {
    if let Some(raw) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_absolute() && (p.is_dir() || std::fs::create_dir_all(&p).is_ok()) {
            return Ok(p);
        }
    }
    let fallback = default_download_dir()?;
    let _ = std::fs::create_dir_all(&fallback);
    Ok(fallback)
}

/// The names given out lately. A file is only there once its first bytes are, and two downloads
/// that begin together must not get the same one.
#[cfg(windows)]
static GIVEN: LazyLock<Mutex<Vec<(PathBuf, Instant)>>> = LazyLock::new(Mutex::default);
#[cfg(windows)]
const GIVEN_FOR: Duration = Duration::from_secs(120);

/// A path in `dir` that no file and no other download has.
#[cfg(windows)]
fn claim_target_path(dir: &Path, file_name: &str) -> PathBuf {
    let mut given = GIVEN.lock().unwrap_or_else(|e| e.into_inner());
    given.retain(|(_, at)| at.elapsed() < GIVEN_FOR);
    let taken = |path: &Path| path.exists() || given.iter().any(|(one, _)| one == path);
    let target = free_target_path(dir, file_name, taken);
    given.push((target.clone(), Instant::now()));
    target
}

/// Which page each download that is under way came from, by the label of its view. WebView2 ends a
/// download with its page and says nothing about it, so such a page has to stay.
#[cfg(windows)]
static OWNERS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);
#[cfg(windows)]
fn owners() -> MutexGuard<'static, HashMap<String, String>> {
    OWNERS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether closing this page would end a download.
pub(crate) fn holds(label: &str) -> bool {
    #[cfg(windows)]
    return owners().values().any(|owner| owner == label);
    #[cfg(not(windows))]
    {
        let _ = label;
        false
    }
}

/// A download is over, and with the last one a page that only stayed for it may go.
#[cfg(windows)]
fn release(app: &AppHandle, id: &str) {
    let owner = owners().remove(id);
    if let Some(label) = owner.filter(|label| !holds(label)) {
        crate::browser::downloads_over(app, label);
    }
}

/// The page is gone, and what it was still downloading went with it.
pub(crate) fn lost(app: &AppHandle, label: &str) {
    #[cfg(windows)]
    platform::lost(app, label.to_owned());
    #[cfg(not(windows))]
    let _ = (app, label);
}

/// Writes down that a download under way is over, when WebView2 does not say so itself.
#[cfg(any(windows, test))]
fn end_record(
    store: &Store,
    id: &str,
    state: DownloadState,
    error: Option<&str>,
) -> Result<Option<Download>> {
    let changed = store.conn().execute(
        "UPDATE downloads SET state = ?2, can_resume = 0, error = ?3, ended_at = ?4
         WHERE id = ?1 AND (state IN ('in_progress', 'paused') OR can_resume != 0)",
        params![id, state.as_str(), error, now_ms()],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    get_one(store, id).map(Some)
}

#[cfg(windows)]
type Write = Box<dyn FnOnce(&AppHandle) + Send>;
#[cfg(windows)]
static WRITES: OnceLock<mpsc::Sender<Write>> = OnceLock::new();

/// Does it on a thread of its own, one after the other, so that no page waits for the database or
/// a slow disk, and nothing older is written over something newer.
#[cfg(windows)]
fn write_soon(app: &AppHandle, write: impl FnOnce(&AppHandle) + Send + 'static) {
    let writes = WRITES.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Write>();
        let app = app.clone();
        std::thread::spawn(move || {
            for write in rx {
                write(&app);
            }
        });
        tx
    });
    let _ = writes.send(Box::new(write));
}

#[cfg(windows)]
mod platform {
    use super::*;
    use crate::error::Result;
    use std::cell::RefCell;
    use tauri_plugin_dialog::{DialogExt, FilePath};
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
    use windows::Win32::UI::{
        Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteW},
        WindowsAndMessaging::SW_SHOWNORMAL,
    };
    use windows_core::{w, Interface, BOOL, HSTRING, PWSTR};

    struct ActiveDownload {
        operation: ICoreWebView2DownloadOperation,
        last_progress: Instant,
        /// Every byte is here and SmartScreen has been given time to clear the file.
        checking: bool,
        /// SmartScreen did not clear it, so Nagi stopped it.
        held: bool,
    }

    const GONE: &str = "Stopped, because the page it came from is gone.";
    const HELD: &str = "Microsoft SmartScreen did not clear this file, so Nagi did not keep it.";

    /// How long SmartScreen may think about a file that has arrived.
    const CHECK_TIME: Duration = Duration::from_secs(20);

    /// A file SmartScreen does not clear waits for an answer in WebView2's own download window,
    /// which Nagi does not show. Stops it instead, so it is not left on the disk.
    fn stop_if_held(app: &AppHandle, id: &str, bytes: i64, total: i64) {
        if total <= 0 || bytes < total || !crate::browser::smart_screen_active(app) {
            return;
        }
        let first = ACTIVE.with(|map| {
            map.borrow_mut()
                .get_mut(id)
                .is_some_and(|entry| !std::mem::replace(&mut entry.checking, true))
        });
        if !first {
            return;
        }
        let (app, id) = (app.clone(), id.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(CHECK_TIME);
            let _ = app.run_on_main_thread(move || {
                // Copied out first: cancelling fires a state event that needs the map itself.
                let operation = ACTIVE.with(|map| {
                    map.borrow_mut().get_mut(&id).map(|entry| {
                        entry.held = true;
                        entry.operation.clone()
                    })
                });
                if let Some(operation) = operation {
                    let _ = unsafe { operation.Cancel() };
                }
            });
        });
    }

    struct PendingSavePrompt {
        args: ICoreWebView2DownloadStartingEventArgs,
        deferral: ICoreWebView2Deferral,
        url: String,
        mime_type: String,
        total_bytes: Option<i64>,
    }

    // WebView2 COM objects stay on the main STA thread.
    thread_local! {
        static ACTIVE: RefCell<HashMap<String, ActiveDownload>> = RefCell::new(HashMap::new());
        static PENDING_SAVE: RefCell<HashMap<String, PendingSavePrompt>> = RefCell::new(HashMap::new());
    }

    fn interrupt_message(reason: COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON) -> &'static str {
        match reason {
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_ACCESS_DENIED => {
                "Windows did not allow saving to that folder."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_NO_SPACE => "Not enough disk space.",
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_TOO_LARGE => {
                "The file is too large for this drive."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_MALICIOUS => {
                "Blocked as unsafe by Microsoft SmartScreen."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_BLOCKED_BY_POLICY => {
                "Blocked by Windows security policy."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_SECURITY_CHECK_FAILED => {
                "Blocked because the security check could not finish."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_DISCONNECTED
            | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_FAILED
            | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_TIMEOUT
            | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_SERVER_DOWN => {
                "The network connection was interrupted."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FORBIDDEN
            | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNAUTHORIZED => {
                "The server refused this download."
            }
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_SHUTDOWN => "Interrupted when Nagi closed.",
            _ => "This download could not finish.",
        }
    }

    fn emit_updated(app: &AppHandle, dl: &Download) {
        crate::windowing::tell(app, "download:updated", dl);
    }

    unsafe fn start_tracking(
        app: AppHandle,
        op: ICoreWebView2DownloadOperation,
        url: String,
        mime_type: String,
        path: PathBuf,
        total_bytes: Option<i64>,
        owner: String,
    ) {
        let id = new_id();
        owners().insert(id.clone(), owner);
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| "download".into());
        let path_str = path.to_string_lossy().into_owned();
        let mut received = 0i64;
        let _ = op.BytesReceived(&mut received);
        let initial = Download {
            id: id.clone(),
            url,
            file_name,
            path: path_str,
            mime_type,
            bytes_received: received.max(0),
            total_bytes,
            state: DownloadState::InProgress,
            can_resume: false,
            error: None,
            started_at: now_ms(),
            ended_at: None,
            file_exists: false,
        };
        write_soon(&app, move |app| {
            let _ = insert(&app.state::<Store>(), &initial);
            emit_updated(app, &initial);
        });

        ACTIVE.with(|map| {
            map.borrow_mut().insert(
                id.clone(),
                ActiveDownload {
                    operation: op.clone(),
                    last_progress: Instant::now(),
                    checking: false,
                    held: false,
                },
            );
        });

        // Progress updates (throttled).
        let (app_p, id_p) = (app.clone(), id.clone());
        let mut token = 0;
        let _ = op.add_BytesReceivedChanged(
            &BytesReceivedChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(op) = sender else {
                    return Ok(());
                };
                let mut bytes = 0i64;
                let _ = op.BytesReceived(&mut bytes);
                let mut total = -1i64;
                let _ = op.TotalBytesToReceive(&mut total);
                stop_if_held(&app_p, &id_p, bytes, total);
                let should_emit = ACTIVE.with(|map| {
                    let mut m = map.borrow_mut();
                    let Some(entry) = m.get_mut(&id_p) else {
                        return false;
                    };
                    if entry.last_progress.elapsed() >= PROGRESS_INTERVAL {
                        entry.last_progress = Instant::now();
                        true
                    } else {
                        false
                    }
                });
                if !should_emit {
                    return Ok(());
                }
                let total_opt = (total >= 0).then_some(total);
                let id = id_p.clone();
                write_soon(&app_p, move |app| {
                    let (store, bytes) = (app.state::<Store>(), bytes.max(0));
                    let state = DownloadState::InProgress;
                    let done =
                        update_record(&store, &id, bytes, total_opt, state, false, None, None);
                    if let Ok(Some(dl)) = done {
                        emit_updated(app, &dl);
                    }
                });
                Ok(())
            })),
            &mut token,
        );

        // State transitions (paused, completed, cancelled, failed).
        let (app_s, id_s) = (app, id);
        let _ = op.add_StateChanged(
            &StateChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(op) = sender else {
                    return Ok(());
                };
                let mut raw_state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
                let _ = op.State(&mut raw_state);
                let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NONE;
                let _ = op.InterruptReason(&mut reason);
                let mut can_resume = BOOL::default();
                let _ = op.CanResume(&mut can_resume);
                let mut bytes = 0i64;
                let _ = op.BytesReceived(&mut bytes);
                let mut total = -1i64;
                let _ = op.TotalBytesToReceive(&mut total);
                let total_opt = (total >= 0).then_some(total);

                let (state, error, ended_at, keep_active) = match raw_state {
                    COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS => {
                        (DownloadState::InProgress, None, None, true)
                    }
                    COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED => {
                        // Never auto-open completed files.
                        (DownloadState::Completed, None, Some(now_ms()), false)
                    }
                    _ => {
                        let held =
                            ACTIVE.with(|map| map.borrow().get(&id_s).is_some_and(|e| e.held));
                        if held {
                            (DownloadState::Failed, Some(HELD), Some(now_ms()), false)
                        } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED {
                            (DownloadState::Paused, None, None, true)
                        } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED {
                            (DownloadState::Cancelled, None, Some(now_ms()), false)
                        } else {
                            let resumable = can_resume.as_bool();
                            (
                                DownloadState::Failed,
                                Some(interrupt_message(reason)),
                                Some(now_ms()),
                                resumable,
                            )
                        }
                    }
                };

                if !keep_active {
                    ACTIVE.with(|map| {
                        map.borrow_mut().remove(&id_s);
                    });
                    release(&app_s, &id_s);
                }

                let (id, resumes) = (id_s.clone(), can_resume.as_bool() && keep_active);
                write_soon(&app_s, move |app| {
                    let (store, bytes) = (app.state::<Store>(), bytes.max(0));
                    let done = update_record(
                        &store, &id, bytes, total_opt, state, resumes, error, ended_at,
                    );
                    if let Ok(Some(dl)) = done {
                        emit_updated(app, &dl);
                    }
                });
                Ok(())
            })),
            &mut token,
        );
    }

    /// `keep` is false for incognito: WebView2 shows those downloads itself while the window is
    /// open, and Nagi writes nothing down.
    pub unsafe fn attach(
        core: &ICoreWebView2,
        app: AppHandle,
        label: String,
        keep: bool,
    ) -> windows_core::Result<()> {
        let Ok(wv4) = core.cast::<ICoreWebView2_4>() else {
            return Ok(());
        };
        let mut token = 0;
        // For programs from a site that is new, WebView2 waits for an answer in its own download
        // window, which Nagi does not show, so the download would never end. Nagi never opens a
        // file by itself, and Windows still checks it, marked as from the web, when it is opened.
        // With SmartScreen on, WebView2 decides by what Microsoft knows about the file.
        if !crate::browser::smart_screen_active(&app) {
            if let Ok(wv26) = core.cast::<ICoreWebView2_26>() {
                let _ = wv26.add_SaveFileSecurityCheckStarting(
                    &SaveFileSecurityCheckStartingEventHandler::create(Box::new(|_, args| {
                        args.map_or(Ok(()), |args| args.SetSuppressDefaultPolicy(true))
                    })),
                    &mut token,
                );
            }
        }
        wv4.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                // Hide WebView2's built-in download UI; Nagi handles downloads.
                args.SetHandled(keep)?;
                let op = args.DownloadOperation()?;

                let mut uri_ptr = PWSTR::null();
                let raw_uri = if op.Uri(&mut uri_ptr).is_ok() {
                    take_pwstr(uri_ptr)
                } else {
                    String::new()
                };
                // Files a page makes itself have `data:` addresses that can hold the whole file.
                let url = crate::history::clean_history_url(&raw_uri)
                    .unwrap_or_else(|_| raw_uri.chars().take(200).collect());

                let mut mime_ptr = PWSTR::null();
                let mime_type = if op.MimeType(&mut mime_ptr).is_ok() {
                    take_pwstr(mime_ptr)
                } else {
                    String::new()
                };

                let mut total = -1i64;
                let _ = op.TotalBytesToReceive(&mut total);
                let total_bytes = (total >= 0).then_some(total);

                let mut path_ptr = PWSTR::null();
                let suggested = if args.ResultFilePath(&mut path_ptr).is_ok() {
                    take_pwstr(path_ptr)
                } else {
                    String::new()
                };

                let prefs = app
                    .try_state::<crate::prefs::PrefsState>()
                    .map(|p| p.get())
                    .unwrap_or_default();
                let safe_name = sanitize_filename(&suggested);
                let (folder, asks) = (prefs.general.downloads, prefs.general.ask_where_to_save);

                // The folder can be on a drive that takes its time, and the person takes theirs. The
                // thread of every page waits for neither.
                let deferral = args.GetDeferral()?;
                let prompt_id = new_id();
                if keep {
                    owners().insert(prompt_id.clone(), label.clone());
                }
                PENDING_SAVE.with(|map| {
                    map.borrow_mut().insert(
                        prompt_id.clone(),
                        PendingSavePrompt {
                            args,
                            deferral,
                            url,
                            mime_type,
                            total_bytes,
                        },
                    );
                });
                let (app_dialog, owner) = (app.clone(), label.clone());
                std::thread::spawn(move || {
                    let chosen = match resolve_download_dir(folder.as_deref()) {
                        Ok(dir) if asks => app_dialog
                            .dialog()
                            .file()
                            .set_directory(&dir)
                            .set_file_name(&safe_name)
                            .blocking_save_file()
                            .and_then(|fp| match fp {
                                FilePath::Path(p) => Some(p),
                                FilePath::Url(_) => None,
                            }),
                        Ok(dir) => Some(claim_target_path(&dir, &safe_name)),
                        Err(_) => None,
                    };
                    let app_main = app_dialog.clone();
                    let _ = app_dialog.run_on_main_thread(move || {
                        let Some(pending) =
                            PENDING_SAVE.with(|map| map.borrow_mut().remove(&prompt_id))
                        else {
                            return release(&app_main, &prompt_id);
                        };
                        let after = app_main.clone();
                        if let Some(target) = chosen {
                            let target_w = HSTRING::from(target.as_os_str());
                            if pending.args.SetResultFilePath(&target_w).is_ok() {
                                if let Some(op) =
                                    pending.args.DownloadOperation().ok().filter(|_| keep)
                                {
                                    start_tracking(
                                        app_main,
                                        op,
                                        pending.url,
                                        pending.mime_type,
                                        target,
                                        pending.total_bytes,
                                        owner,
                                    );
                                }
                            } else {
                                let _ = pending.args.SetCancel(true);
                            }
                        } else {
                            let _ = pending.args.SetCancel(true);
                        }
                        let _ = pending.deferral.Complete();
                        // The download itself holds the page by now, if there is one.
                        release(&after, &prompt_id);
                    });
                });
                Ok(())
            })),
            &mut token,
        )
    }

    /// Not looked for first, since that could keep every page waiting. WebView2 makes it if needed.
    pub fn apply_default_folder(core: &ICoreWebView2, configured: Option<&str>) {
        let named = configured.map(str::trim).filter(|s| !s.is_empty());
        let named = named.map(PathBuf::from).filter(|p| p.is_absolute());
        let Some(dir) = named.or_else(|| default_download_dir().ok()) else {
            return;
        };
        unsafe {
            if let Ok(profile) = core.cast::<ICoreWebView2_13>().and_then(|w| w.Profile()) {
                let path_w = HSTRING::from(dir.as_os_str());
                let _ = profile.SetDefaultDownloadFolderPath(&path_w);
            }
        }
    }

    /// Ends what is still held for downloads that were taken off the list, such as one that failed
    /// and could have gone on. What it had saved so far goes with it.
    pub fn let_go(app: &AppHandle, ids: Vec<String>) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let gone: Vec<_> = ACTIVE.with(|map| {
                ids.iter()
                    .filter_map(|id| map.borrow_mut().remove(id))
                    .collect()
            });
            for one in gone {
                let _ = unsafe { one.operation.Cancel() };
            }
            for id in &ids {
                release(&handle, id);
            }
        });
    }

    /// Takes note of an end that no event tells of.
    fn end(app: &AppHandle, id: String, state: DownloadState, error: Option<&'static str>) {
        ACTIVE.with(|map| map.borrow_mut().remove(&id));
        release(app, &id);
        write_soon(app, move |app| {
            if let Ok(Some(dl)) = end_record(&app.state::<Store>(), &id, state, error) {
                emit_updated(app, &dl);
            }
        });
    }

    pub fn lost(app: &AppHandle, label: String) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let ids: Vec<_> = owners()
                .iter()
                .filter(|(_, owner)| **owner == label)
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                end(&handle, id, DownloadState::Failed, Some(GONE));
            }
        });
    }

    #[derive(Clone, Copy, PartialEq)]
    pub enum Control {
        Pause,
        Resume,
        Cancel,
    }

    fn act(operation: Option<ICoreWebView2DownloadOperation>, action: Control) -> Result<()> {
        let Some(op) = operation else {
            return Err(AppError::NotFound(
                "This download is no longer active.".into(),
            ));
        };
        unsafe {
            match action {
                Control::Pause => op.Pause(),
                Control::Resume => {
                    let mut can = BOOL::default();
                    let _ = op.CanResume(&mut can);
                    if !can.as_bool() {
                        return Err(AppError::Invalid("This download cannot be resumed.".into()));
                    }
                    op.Resume()
                }
                Control::Cancel => op.Cancel(),
            }
        }
        .map_err(|e| AppError::Unavailable(format!("Could not update download ({e}).")))
    }

    pub fn control(app: &AppHandle, id: String, action: Control) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            // Copied out first: a state event that fires during the call needs the map itself.
            let operation = ACTIVE.with(|map| map.borrow().get(&id).map(|e| e.operation.clone()));
            let mut done = act(operation, action);
            // WebView2 has let go of it. Nothing comes any more, whatever the list says.
            if matches!(done, Err(AppError::Unavailable(_) | AppError::NotFound(_))) {
                if action == Control::Cancel {
                    end(&handle, id, DownloadState::Cancelled, None);
                    done = Ok(());
                } else {
                    end(&handle, id, DownloadState::Failed, Some(GONE));
                }
            }
            let _ = tx.send(done);
        })?;
        rx.recv_timeout(Duration::from_secs(4))
            .map_err(|_| AppError::Unavailable("Download action timed out.".into()))?
    }

    pub fn cancel_all_pending(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| {
            for (_, pending) in PENDING_SAVE.with(|map| std::mem::take(&mut *map.borrow_mut())) {
                unsafe {
                    let _ = pending.args.SetCancel(true);
                    let _ = pending.deferral.Complete();
                }
            }
            for (_, entry) in ACTIVE.with(|map| std::mem::take(&mut *map.borrow_mut())) {
                unsafe {
                    let _ = entry.operation.Cancel();
                }
            }
        });
    }

    pub fn open_file(path: &Path) -> Result<()> {
        let path_w = HSTRING::from(path.as_os_str());
        let rc = unsafe { ShellExecuteW(None, w!("open"), &path_w, None, None, SW_SHOWNORMAL) };
        if (rc.0 as isize) <= 32 {
            return Err(AppError::Io(std::io::Error::last_os_error()));
        }
        Ok(())
    }

    pub fn show_in_folder(path: &Path) -> Result<()> {
        if path.exists() {
            let path_w = HSTRING::from(path.as_os_str());
            unsafe {
                let pidl = ILCreateFromPathW(&path_w);
                if !pidl.is_null() {
                    let res = SHOpenFolderAndSelectItems(pidl, None, 0);
                    ILFree(Some(pidl.cast_const()));
                    if res.is_ok() {
                        return Ok(());
                    }
                }
            }
        }
        let parent = path.parent().filter(|p| p.is_dir()).ok_or_else(|| {
            AppError::NotFound("That file and its folder no longer exist.".into())
        })?;
        open_file(parent)
    }
}

#[cfg(windows)]
pub(crate) unsafe fn attach_download_handler(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    // The view the page is in.
    label: &str,
) -> windows_core::Result<()> {
    let prefs = app
        .try_state::<crate::prefs::PrefsState>()
        .map(|p| p.get())
        .unwrap_or_default();
    platform::apply_default_folder(core, prefs.general.downloads.as_deref());
    platform::attach(core, app, label.to_owned(), true)
}

/// Downloads of an incognito page go to the same folder, and into no list.
#[cfg(windows)]
pub(crate) unsafe fn attach_private(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
) -> windows_core::Result<()> {
    platform::attach(core, app, String::new(), false)
}

#[cfg(windows)]
pub fn apply_default_folder_if_live(app: &AppHandle, configured: Option<&str>) -> Result<()> {
    let configured = configured.map(str::to_owned);
    crate::browser::with_live_pages_core(app, move |core| {
        platform::apply_default_folder(core, configured.as_deref());
        Ok(())
    })
}

#[cfg(not(windows))]
pub fn apply_default_folder_if_live(_app: &AppHandle, _configured: Option<&str>) -> Result<()> {
    Ok(())
}

/// After the list was cut, ends what still holds on to a download that was on it.
pub fn let_go(app: &AppHandle, ids: Vec<String>) {
    if ids.is_empty() {
        return;
    }
    crate::windowing::tell(app, "downloads:removed", &ids);
    #[cfg(windows)]
    platform::let_go(app, ids);
}

pub fn shutdown(app: &AppHandle) {
    #[cfg(windows)]
    platform::cancel_all_pending(app);
}

#[tauri::command(async)]
pub fn downloads_list(store: State<'_, Store>) -> Result<Vec<Download>> {
    list_all(&store)
}

#[tauri::command(async)]
pub fn downloads_default_dir() -> Result<String> {
    Ok(default_download_dir()?.to_string_lossy().into_owned())
}

#[tauri::command(async)]
pub fn download_pause(app: AppHandle, id: String) -> Result<()> {
    #[cfg(windows)]
    {
        platform::control(&app, id, platform::Control::Pause)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id);
        Err(AppError::Unavailable(
            "Downloads are only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn download_resume(app: AppHandle, id: String) -> Result<()> {
    #[cfg(windows)]
    {
        platform::control(&app, id, platform::Control::Resume)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id);
        Err(AppError::Unavailable(
            "Downloads are only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn download_cancel(app: AppHandle, id: String) -> Result<()> {
    #[cfg(windows)]
    {
        platform::control(&app, id, platform::Control::Cancel)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id);
        Err(AppError::Unavailable(
            "Downloads are only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn download_open(store: State<'_, Store>, id: String) -> Result<()> {
    let dl = get_one(&store, &id)?;
    if dl.state != DownloadState::Completed {
        return Err(AppError::Invalid(
            "Wait for this download to finish before opening it.".into(),
        ));
    }
    let path = Path::new(&dl.path);
    if !path.is_file() {
        return Err(AppError::NotFound("This file was moved or deleted.".into()));
    }
    #[cfg(windows)]
    {
        platform::open_file(path)
    }
    #[cfg(not(windows))]
    {
        Err(AppError::Unavailable(
            "Opening downloads is only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn download_show(store: State<'_, Store>, id: String) -> Result<()> {
    let dl = get_one(&store, &id)?;
    #[cfg(windows)]
    {
        platform::show_in_folder(Path::new(&dl.path))
    }
    #[cfg(not(windows))]
    {
        let _ = dl;
        Err(AppError::Unavailable(
            "Showing downloads is only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn download_remove(app: AppHandle, store: State<'_, Store>, id: String) -> Result<()> {
    remove_one(&store, &id)?;
    let_go(&app, vec![id]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_filenames_and_avoids_collisions() {
        assert_eq!(sanitize_filename("report.pdf"), "report.pdf");
        assert_eq!(
            sanitize_filename("../../evil<name>?.txt"),
            "evil_name__.txt"
        );
        assert_eq!(sanitize_filename("CON.txt"), "file_CON.txt");
        assert_eq!(sanitize_filename("lpt².log"), "file_lpt².log");
        assert_eq!(sanitize_filename("note\u{202e}fdp.exe"), "note_fdp.exe");
        assert_eq!(sanitize_filename("ملف.pdf"), "ملف.pdf");
        assert_eq!(sanitize_filename("   ...  "), "download");
        assert_eq!(sanitize_filename("C:\\temp\\notes.md"), "notes.md");

        let dir = tempfile::tempdir().unwrap();
        let first = unique_target_path(dir.path(), "sample.txt");
        assert_eq!(first, dir.path().join("sample.txt"));
        std::fs::write(&first, b"one").unwrap();
        let second = unique_target_path(dir.path(), "sample.txt");
        assert_eq!(second, dir.path().join("sample (1).txt"));
        std::fs::write(&second, b"two").unwrap();
        let third = unique_target_path(dir.path(), "sample.txt");
        assert_eq!(third, dir.path().join("sample (2).txt"));
    }

    #[test]
    fn a_download_that_lost_its_page_is_over_and_a_finished_one_stays() {
        let store = Store::in_memory().unwrap();
        let row = |id: &str, state| Download {
            id: id.into(),
            url: "https://example.org/a.zip".into(),
            file_name: "a.zip".into(),
            path: "/nowhere/a.zip".into(),
            mime_type: String::new(),
            bytes_received: 5,
            total_bytes: Some(10),
            state,
            can_resume: false,
            error: None,
            started_at: 1,
            ended_at: None,
            file_exists: false,
        };
        insert(&store, &row("half", DownloadState::InProgress)).unwrap();
        insert(&store, &row("done", DownloadState::Completed)).unwrap();
        let ended = end_record(&store, "half", DownloadState::Failed, Some("gone")).unwrap();
        let ended = ended.unwrap();
        assert_eq!(
            (ended.state, ended.error.as_deref(), ended.bytes_received),
            (DownloadState::Failed, Some("gone"), 5)
        );
        assert!(ended.ended_at.is_some());
        // It can be taken off the list now.
        remove_one(&store, "half").unwrap();
        let failed = DownloadState::Failed;
        assert!(end_record(&store, "done", failed, None).unwrap().is_none());
    }

    #[test]
    fn persists_recovers_and_clears_download_records_without_deleting_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("done.txt");
        std::fs::write(&file, b"hello").unwrap();

        let store = Store::in_memory().unwrap();
        let done = Download {
            id: "d1".into(),
            url: "https://example.invalid/done.txt".into(),
            file_name: "done.txt".into(),
            path: file.to_string_lossy().into_owned(),
            mime_type: "text/plain".into(),
            bytes_received: 5,
            total_bytes: Some(5),
            state: DownloadState::Completed,
            can_resume: false,
            error: None,
            started_at: 1_000,
            ended_at: Some(1_100),
            file_exists: true,
        };
        let active = Download {
            id: "d2".into(),
            url: "https://example.invalid/big.bin".into(),
            file_name: "big.bin".into(),
            path: dir.path().join("big.bin").to_string_lossy().into_owned(),
            mime_type: "application/octet-stream".into(),
            bytes_received: 100,
            total_bytes: Some(1_000),
            state: DownloadState::InProgress,
            can_resume: false,
            error: None,
            started_at: 2_000,
            ended_at: None,
            file_exists: false,
        };
        insert(&store, &done).unwrap();
        insert(&store, &active).unwrap();

        // Active download cannot be removed from list until cancelled/finished.
        assert!(matches!(
            remove_one(&store, "d2"),
            Err(AppError::Invalid(_))
        ));
        // Clear list only removes finished records and never deletes files on disk.
        assert_eq!(clear_list(&store, None).unwrap().len(), 1);
        assert!(file.exists());
        assert_eq!(list_all(&store).unwrap().len(), 1);

        // Recovery marks unfinished downloads as failed on restart.
        recover(&store).unwrap();
        let recovered = get_one(&store, "d2").unwrap();
        assert_eq!(recovered.state, DownloadState::Failed);
        assert!(!recovered.can_resume);
        assert!(recovered.error.is_some());
        remove_one(&store, "d2").unwrap();
        assert!(list_all(&store).unwrap().is_empty());
    }

    #[test]
    fn resolves_default_downloads_folder() {
        let dir = default_download_dir().unwrap();
        assert!(dir.is_absolute());
    }
}
