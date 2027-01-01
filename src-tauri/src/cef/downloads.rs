//! Downloads on Chromium. It asks where a file goes and then reports on it until it is there.
use super::*;
use crate::error::Result;
use std::{cell::RefCell, collections::HashMap};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_runtime_cef::cef::*;

struct Active {
    id: String,
    path: PathBuf,
    callback: Option<DownloadItemCallback>,
    last_progress: Instant,
    state: DownloadState,
}

struct Asking {
    callback: BeforeDownloadCallback,
    /// Chromium's own number for the file.
    number: u32,
    about: About,
}

struct About {
    url: String,
    mime_type: String,
    total_bytes: Option<i64>,
}

// Everything of Chromium's stays on its own thread.
thread_local! {
    static ACTIVE: RefCell<HashMap<u32, Active>> = RefCell::new(HashMap::new());
    static ASKING: RefCell<HashMap<String, Asking>> = RefCell::new(HashMap::new());
}

fn text(raw: &CefStringUserfree) -> String {
    CefString::from(raw).to_string()
}

/// Chromium's numbers for what stopped a download, `cef_download_interrupt_reason_t`.
fn interrupt_message(reason: i32) -> &'static str {
    match reason {
        2 => "Windows did not allow saving to that folder.",
        3 => "Not enough disk space.",
        6 => "The file is too large for this drive.",
        7 => "Blocked as unsafe.",
        11 => "Blocked by Windows security policy.",
        12 => "Blocked because the security check could not finish.",
        20..=24 => "The network connection was interrupted.",
        34 | 36 => "The server refused this download.",
        41 => "Interrupted when Nagi closed.",
        _ => "This download could not finish.",
    }
}

fn emit_updated(app: &AppHandle, dl: &Download) {
    crate::windowing::tell(app, "download:updated", dl);
}

wrap_download_handler! {
    pub(crate) struct Downloads {
        app: AppHandle,
        label: String,
    }

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> std::os::raw::c_int {
            1
        }

        fn on_before_download(
            &self,
            _browser: Option<&mut Browser>,
            download_item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> std::os::raw::c_int {
            if let (Some(item), Some(callback)) = (download_item, callback) {
                let name = suggested_name.map(ToString::to_string).unwrap_or_default();
                begin(&self.app, &self.label, item, &name, callback);
            }
            1
        }

        fn on_download_updated(
            &self,
            _browser: Option<&mut Browser>,
            download_item: Option<&mut DownloadItem>,
            callback: Option<&mut DownloadItemCallback>,
        ) {
            if let Some(item) = download_item {
                updated(&self.app, item, callback);
            }
        }
    }
}

wrap_download_handler! {
    // Files from an incognito page go to the same folder and into no list.
    pub(crate) struct Private {
        app: AppHandle,
    }

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> std::os::raw::c_int {
            1
        }

        fn on_before_download(
            &self,
            _browser: Option<&mut Browser>,
            _item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> std::os::raw::c_int {
            let prefs = self.app.state::<crate::prefs::PrefsState>().get();
            let dir = resolve_download_dir(prefs.general.downloads.as_deref());
            if let (Ok(dir), Some(callback)) = (dir, callback) {
                let name = suggested_name.map(ToString::to_string).unwrap_or_default();
                let target = claim_target_path(&dir, &sanitize_filename(&name));
                let path = CefString::from(target.to_string_lossy().as_ref());
                callback.cont(Some(&path), prefs.general.ask_where_to_save.into());
            }
            1
        }

        fn on_download_updated(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            _callback: Option<&mut DownloadItemCallback>,
        ) {
            if let Some(item) = item.filter(|item| item.is_complete() != 0) {
                mark(Path::new(&text(&item.full_path())), "");
            }
        }
    }
}

fn begin(
    app: &AppHandle,
    label: &str,
    item: &DownloadItem,
    name: &str,
    callback: &BeforeDownloadCallback,
) {
    let raw = text(&item.url());
    let total = item.total_bytes();
    let about = About {
        // Files a page makes itself have `data:` addresses that can hold the whole file.
        url: crate::history::clean_history_url(&raw)
            .unwrap_or_else(|_| raw.chars().take(200).collect()),
        mime_type: text(&item.mime_type()),
        total_bytes: (total > 0).then_some(total),
    };
    let prefs = app
        .try_state::<crate::prefs::PrefsState>()
        .map(|p| p.get())
        .unwrap_or_default();
    // Without an answer, Chromium drops the file.
    let Ok(dir) = resolve_download_dir(prefs.general.downloads.as_deref()) else {
        return;
    };
    let safe_name = sanitize_filename(name);
    let asking = Asking {
        callback: callback.clone(),
        number: item.id(),
        about,
    };
    let prompt = new_id();
    owners().insert(prompt.clone(), label.to_owned());
    if !prefs.general.ask_where_to_save {
        return keep(app, prompt, asking, claim_target_path(&dir, &safe_name));
    }
    ASKING.with_borrow_mut(|all| all.insert(prompt.clone(), asking));
    let app = app.clone();
    std::thread::spawn(move || {
        let chosen = app
            .dialog()
            .file()
            .set_directory(&dir)
            .set_file_name(&safe_name)
            .blocking_save_file()
            .and_then(|fp| match fp {
                FilePath::Path(p) => Some(p),
                FilePath::Url(_) => None,
            });
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let asking = ASKING.with_borrow_mut(|all| all.remove(&prompt));
            if let (Some(asking), Some(target)) = (asking, chosen) {
                keep(&handle, prompt, asking, target);
            } else {
                release(&handle, &prompt);
            }
        });
    });
}

fn keep(app: &AppHandle, id: String, asking: Asking, target: PathBuf) {
    let file_name = target.file_name().and_then(|s| s.to_str());
    let initial = Download {
        id: id.clone(),
        url: asking.about.url,
        file_name: file_name.unwrap_or("download").to_owned(),
        path: target.to_string_lossy().into_owned(),
        mime_type: asking.about.mime_type,
        bytes_received: 0,
        total_bytes: asking.about.total_bytes,
        state: DownloadState::InProgress,
        can_resume: false,
        error: None,
        started_at: now_ms(),
        ended_at: None,
        file_exists: false,
    };
    write_soon(app, move |app| {
        let _ = insert(&app.state::<Store>(), &initial);
        emit_updated(app, &initial);
    });
    let active = Active {
        id,
        path: target.clone(),
        callback: None,
        last_progress: Instant::now(),
        state: DownloadState::InProgress,
    };
    ACTIVE.with_borrow_mut(|all| all.insert(asking.number, active));
    let path = CefString::from(target.to_string_lossy().as_ref());
    asking.callback.cont(Some(&path), 0);
}

/// What an item says has become of it, why it failed, and whether it can go on.
fn state_of(item: &DownloadItem) -> (DownloadState, Option<&'static str>, bool) {
    // Chromium's number for a person who changed their mind.
    const CANCELED: i32 = 40;
    let reason = item.interrupt_reason().get_raw();
    if item.is_complete() != 0 {
        (DownloadState::Completed, None, false)
    } else if item.is_canceled() != 0 || reason == CANCELED {
        (DownloadState::Cancelled, None, false)
    } else if item.is_interrupted() != 0 {
        // A line that broke can be taken up again. What the disk or the server refused cannot.
        let again = (20..=24).contains(&reason) || reason == 50;
        (
            DownloadState::Failed,
            Some(interrupt_message(reason)),
            again,
        )
    } else if item.is_paused() != 0 {
        (DownloadState::Paused, None, true)
    } else {
        (DownloadState::InProgress, None, false)
    }
}

fn updated(app: &AppHandle, item: &DownloadItem, callback: Option<&mut DownloadItemCallback>) {
    let number = item.id();
    let (state, error, can_resume) = state_of(item);
    let due = ACTIVE.with_borrow_mut(|all| {
        let active = all.get_mut(&number)?;
        if let Some(callback) = callback {
            active.callback = Some(callback.clone());
        }
        let news = active.state != state || active.last_progress.elapsed() >= PROGRESS_INTERVAL;
        if !news {
            return None;
        }
        active.state = state;
        active.last_progress = Instant::now();
        Some((active.id.clone(), active.path.clone()))
    });
    let Some((id, path)) = due else { return };
    if !state.is_active() && !can_resume {
        let gone = ACTIVE.with_borrow_mut(|all| all.remove(&number));
        drop(gone);
        release(app, &id);
    }
    if state == DownloadState::Completed {
        mark(&path, &text(&item.url()));
    }
    let total = item.total_bytes();
    let bytes = item.received_bytes().max(0);
    write_soon(app, move |app| {
        let changed = update_record(
            &app.state::<Store>(),
            &id,
            bytes,
            (total > 0).then_some(total),
            state,
            can_resume,
            error,
            (!state.is_active()).then(now_ms),
        );
        if let Ok(Some(dl)) = changed {
            emit_updated(app, &dl);
        }
    });
}

/// Remove the callbacks first. Cancelling can report a new state immediately.
fn forget(app: &AppHandle, ids: &[String]) {
    let gone = ACTIVE.with_borrow_mut(|all| {
        let numbers: Vec<_> = all
            .iter()
            .filter(|(_, a)| ids.contains(&a.id))
            .map(|(n, _)| *n)
            .collect();
        numbers
            .into_iter()
            .filter_map(|n| all.remove(&n))
            .collect::<Vec<_>>()
    });
    for active in gone {
        if let Some(callback) = active.callback {
            callback.cancel();
        }
    }
    for id in ids {
        drop(ASKING.with_borrow_mut(|all| all.remove(id)));
        release(app, id);
    }
}

pub fn let_go(app: &AppHandle, ids: Vec<String>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || forget(&handle, &ids));
}

pub fn lost(app: &AppHandle, label: String) {
    // A replacement page can already have the same label when the closure runs.
    let ids: Vec<_> = owners()
        .iter()
        .filter(|(_, owner)| **owner == label)
        .map(|(id, _)| id.clone())
        .collect();
    if ids.is_empty() {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        forget(&handle, &ids);
        for id in ids {
            write_soon(&handle, move |app| {
                let error = Some("Stopped, because the page it came from is gone.");
                if let Ok(Some(dl)) =
                    end_record(&app.state::<Store>(), &id, DownloadState::Failed, error)
                {
                    emit_updated(app, &dl);
                }
            });
        }
    });
}

/// Tells Windows that a file came from the web, so that it is checked when it is opened.
/// Chromium does this for the kinds of file it thinks are dangerous, and Nagi for all.
fn mark(path: &Path, url: &str) {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    if std::fs::metadata(&stream).is_ok() {
        return;
    }
    let host = url::Url::parse(url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .map(|url| format!("HostUrl={}\r\n", url.origin().ascii_serialization()))
        .unwrap_or_default();
    let _ = std::fs::write(&stream, format!("[ZoneTransfer]\r\nZoneId=3\r\n{host}"));
}

pub enum Control {
    Pause,
    Resume,
    Cancel,
}

pub fn control(app: &AppHandle, id: String, action: Control) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        // Copied out first: what is done may report back at once.
        let found = ACTIVE.with_borrow(|all| {
            all.values()
                .find(|active| active.id == id)
                .and_then(|active| active.callback.clone())
        });
        let done = match found {
            Some(callback) => {
                match action {
                    Control::Pause => callback.pause(),
                    Control::Resume => callback.resume(),
                    Control::Cancel => callback.cancel(),
                }
                Ok(())
            }
            None => Err(AppError::NotFound(
                "This download is no longer active.".into(),
            )),
        };
        let _ = tx.send(done);
    })?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| AppError::Unavailable("Download action timed out.".into()))?
}

pub fn cancel_all_pending(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        drop(ASKING.take());
        for active in ACTIVE.take().into_values() {
            if let Some(callback) = active.callback.filter(|_| active.state.is_active()) {
                callback.cancel();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_that_is_kept_says_that_it_came_from_the_web() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("report.pdf");
        std::fs::write(&file, "x").unwrap();
        mark(&file, "https://example.org/private/report.pdf?key=1");
        let mut stream = file.into_os_string();
        stream.push(":Zone.Identifier");
        let said = std::fs::read_to_string(stream).unwrap();
        assert!(said.contains("ZoneId=3") && said.contains("HostUrl=https://example.org\r\n"));
        assert!(!said.contains("private"));
    }
}
