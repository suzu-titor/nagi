//! Two of Chrome's own pages, for what Chromium offers nowhere else: taking an extension from a
//! folder, and clearing what sites have left behind. One is opened out of sight for as long as
//! the question takes, goes nowhere else and is asked by Nagi alone.
use super::{frames, view};
use crate::{
    engine,
    error::{AppError, Result},
    store::{new_id, Store},
    MAIN_WINDOW,
};
use serde_json::{json, Value};
use std::{
    os::raw::c_int,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{webview::NewWindowResponse, AppHandle, LogicalPosition, LogicalSize, Manager, Url};
use tauri_runtime_cef::{cef::*, PageClient, PagePopup, RuntimeStyle, WebviewBuilderCefExt};

#[derive(Clone, Copy)]
pub(crate) enum Room {
    Extensions,
    Settings,
}

impl Room {
    fn host(self) -> &'static str {
        match self {
            Self::Extensions => "extensions",
            Self::Settings => "settings",
        }
    }
}

wrap_dialog_handler! {
    // Answers the question for a folder, which only the page itself can ask.
    struct Folder {
        path: PathBuf,
    }

    impl DialogHandler {
        fn on_file_dialog(
            &self,
            _browser: Option<&mut Browser>,
            _mode: FileDialogMode,
            _title: Option<&CefString>,
            _default: Option<&CefString>,
            _filters: Option<&mut CefStringList>,
            _extensions: Option<&mut CefStringList>,
            _descriptions: Option<&mut CefStringList>,
            callback: Option<&mut FileDialogCallback>,
        ) -> c_int {
            if let Some(callback) = callback {
                let mut paths = CefStringList::new();
                paths.append(&self.path.to_string_lossy());
                callback.cont(Some(&mut paths));
            }
            1
        }
    }
}

struct Visit {
    room: Room,
    folder: Option<PathBuf>,
    there: Mutex<mpsc::Sender<()>>,
}

impl PageClient for Visit {
    fn may_open(&self, url: &Url) -> bool {
        url.scheme() == "chrome" && url.host_str() == Some(self.room.host())
            || url.as_str() == "about:blank"
    }
    fn created(&self, browser: &Browser) {
        frames::follow(browser, |_, _, _, _| {});
    }
    fn closed(&self, browser: &Browser) {
        frames::forget(browser);
    }
    fn loading(&self, browser: &Browser, loading: bool, _: bool, _: bool) {
        let at = browser.main_frame().map(|frame| frame.url());
        let at = at.map(|url| CefString::from(&url).to_string());
        if !loading && at.is_some_and(|at| at.starts_with("chrome://")) {
            let _ = self
                .there
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .send(());
        }
    }
    fn popup(&self, _: &PagePopup) -> bool {
        true
    }
    fn dialog_handler(&self) -> Option<DialogHandler> {
        Some(Folder::new(self.folder.clone().unwrap_or_default()))
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(super::refuse::Downloads::new())
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        Some(super::refuse::Permissions::new())
    }
}

/// Runs a script in one of the pages and gives back what it comes to. It may wait for things.
pub(crate) fn ask(
    app: &AppHandle,
    room: Room,
    folder: Option<&Path>,
    js: &str,
    timeout: Duration,
) -> Result<Value> {
    let none = || AppError::Unavailable("Chromium did not answer in time.".into());
    let end = Instant::now() + timeout;
    let (tx, there) = mpsc::channel();
    let address = Url::parse(&format!("chrome://{}/", room.host())).map_err(|_| none())?;
    let builder = engine::WebviewBuilder::new(
        format!("chromium-{}", new_id()),
        tauri::WebviewUrl::External(address),
    )
    .data_directory(engine::profile(&app.state::<Store>().1, "pages"))
    .focused(false)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .browser_runtime_style(RuntimeStyle::Chrome)
    .page_client(Arc::new(Visit {
        room,
        folder: folder.map(Path::to_owned),
        there: Mutex::new(tx),
    }));
    let window = app.get_window(MAIN_WINDOW).ok_or_else(none)?;
    let page = engine::add_child(
        &window,
        builder,
        LogicalPosition::new(-4000., 0.),
        LogicalSize::new(400., 300.),
    )?;
    let answer = there
        .recv_timeout(end.saturating_duration_since(Instant::now()))
        .map_err(|_| none())
        .and_then(|()| {
            let params = json!({ "expression": js, "awaitPromise": true, "returnByValue": true });
            view::call(&page, "Runtime.evaluate", &params, end, 1024 * 1024)
        });
    let _ = page.hide();
    let _ = page.close();
    let mut answer = answer?;
    if answer.get("exceptionDetails").is_some() {
        let why = answer.pointer("/exceptionDetails/exception/description");
        let why = why.and_then(Value::as_str).unwrap_or_default();
        return Err(AppError::Unavailable(format!(
            "Chromium could not do that ({}).",
            why.lines().next().unwrap_or_default()
        )));
    }
    Ok(answer["result"]["value"].take())
}
