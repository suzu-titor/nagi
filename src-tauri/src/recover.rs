//! Brings the interface back when WebView2 loses the process that draws it. Pages, apps
//! and agents live elsewhere and carry on, so only the interface is loaded again.

use crate::{apps, browser, MAIN_WINDOW, UI_WEBVIEW};
use std::{
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Webview};
#[cfg(windows)]
use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};

const TRIES: usize = 3;
const WITHIN: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Losses {
    at: Vec<Instant>,
    /// Set until the interface asks what to show: the project that was open, if any.
    open: Option<Option<String>>,
}

#[derive(Default)]
pub struct Recovery(Mutex<Losses>);

impl Recovery {
    /// Whether to load the interface again. One that keeps failing is left on WebView2's
    /// own page, which has a button, rather than loaded for ever.
    fn lost(&self, open: Option<String>, now: Instant) -> bool {
        let mut losses = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        losses.at.retain(|at| now.duration_since(*at) < WITHIN);
        losses.at.push(now);
        losses.open = Some(open);
        losses.at.len() <= TRIES
    }
    /// After a loss, once: the project to open again.
    pub fn take(&self) -> Option<Option<String>> {
        let mut losses = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        losses.open.take()
    }
}

pub fn watch(ui: &Webview) -> tauri::Result<()> {
    #[cfg(not(windows))]
    {
        let _ = ui;
        Ok(())
    }
    #[cfg(windows)]
    {
        let (app, label) = (ui.app_handle().clone(), ui.label().to_owned());
        ui.with_webview(move |platform| {
            let mut token = Default::default();
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    unsafe { args.ProcessFailedKind(&mut kind)? };
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        // The locks below are not for the thread that draws the window.
                        let app = app.clone();
                        let ui = label.clone();
                        std::thread::spawn(move || {
                            if ui == UI_WEBVIEW {
                                bring_back(&app);
                            } else {
                                crate::windowing::lost(&app, &ui);
                            }
                        });
                    }
                }
                Ok(())
            }));
            unsafe {
                if let Ok(core) = platform.controller().CoreWebView2() {
                    let _ = core.add_ProcessFailed(&handler, &mut token);
                }
            }
        })
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn bring_back(app: &AppHandle) {
    let open = browser::open_workspace(app);
    let again = app.state::<Recovery>().lost(open, Instant::now());
    crate::menu::dismiss(app);
    // They would lie over an interface that does not know of them yet.
    let _ = browser::activate(app, MAIN_WINDOW, None);
    apps::hide_panels(app);
    crate::t3::hide_now(app);
    if again {
        if let Some(ui) = app.get_webview(UI_WEBVIEW) {
            let _ = ui.reload();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lost_interface_comes_back_to_its_project_but_not_for_ever() {
        let recovery = Recovery::default();
        assert_eq!(recovery.take(), None, "an ordinary start");
        let now = Instant::now();
        assert!(recovery.lost(Some("w".into()), now));
        assert_eq!(recovery.take(), Some(Some("w".into())));
        assert_eq!(recovery.take(), None, "told once");
        assert!(recovery.lost(None, now));
        assert!(recovery.lost(None, now));
        assert!(!recovery.lost(None, now), "it keeps failing");
        assert!(recovery.lost(None, now + WITHIN));
    }
}
