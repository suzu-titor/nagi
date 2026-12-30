//! What the system's web view asks about Build's page on Linux and macOS.
use crate::error::Result;
use tauri::{AppHandle, Webview};

pub(super) fn save_memory(_: &Webview, _low: bool) {}

#[cfg(target_os = "macos")]
pub(super) fn install(_: &Webview, _: &AppHandle) -> Result<()> {
    Ok(())
}

#[cfg(target_os = "linux")]
pub(super) fn install(w: &Webview, app: &AppHandle) -> Result<()> {
    use super::keys::is_theirs;
    use crate::{browser::combo_of, UI_WEBVIEW};
    use gtk::{glib::Propagation, prelude::WidgetExt};
    use serde_json::json;
    use tauri::{Emitter, Manager};
    use webkit2gtk::{PermissionRequestExt, WebViewExt};

    let app = app.clone();
    w.with_webview(move |platform| {
        let view = platform.inner();
        // Notices are Nagi's own, and it neither listens nor looks.
        view.connect_permission_request(|_, asked| {
            asked.deny();
            true
        });
        // Nothing is lost: conversations are the server's and drafts are saved.
        let again = app.clone();
        view.connect_web_process_terminated(move |_, _| {
            let app = again.clone();
            std::thread::spawn(move || super::view::reload(&app));
        });
        view.connect_key_press_event(move |_, event| {
            let keys = app.state::<crate::keys::Forwarded>();
            match combo_of(event).filter(|c| keys.has(c) && !is_theirs(c)) {
                Some(combo) => {
                    let _ = app.emit_to(UI_WEBVIEW, "t3:shortcut", json!({ "combo": combo }));
                    Propagation::Stop
                }
                None => Propagation::Proceed,
            }
        });
    })?;
    Ok(())
}
