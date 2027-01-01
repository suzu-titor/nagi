//! What Chromium is told about passwords. Its own store keeps them, and a password manager is
//! taken from its folder by Chrome's page for extensions, which is the only way that lasts.
use super::{sheet::Sheet, Keeper, Passwords, MANAGERS};
use crate::{
    cef::{
        chrome::{self, Room},
        frames, view,
    },
    engine,
    error::{AppError, Result},
};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex, PoisonError,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, Webview};
use tauri_runtime_cef::{cef::*, PageClient, RuntimeStyle, WebviewBuilderCefExt};
use windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;

const LIMIT: Duration = Duration::from_secs(30);

/// Whether Chromium offers to save what is typed. The runtime turns that off for each view.
pub fn offer(browser: &Browser, app: &AppHandle) {
    let keeper = app.state::<Passwords>().lock().keeper;
    let on = keeper == Keeper::Nagi;
    view::prefer(browser, "credentials_enable_service", on.into());
}

/// Makes the profile follow the choice.
pub fn apply(browser: &Browser, app: &AppHandle) {
    offer(browser, app);
    let here = view::preference(browser, "extensions.settings").unwrap_or_default();
    let app = app.clone();
    std::thread::spawn(move || {
        static ONE: Mutex<()> = Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = settle(&app, &here);
    });
}

/// Turns off managers that are no longer chosen and puts in the one that is, or its newer copy.
/// Chromium takes no extension out without asking in a window of its own. One that is off runs
/// nothing, and what it has saved is still there should it be chosen again.
fn settle(app: &AppHandle, here: &Value) -> Result<()> {
    let folder = super::folder(app);
    let chosen = folder.as_ref().map(|(manager, _)| manager.id);
    let turn: Vec<(&str, bool)> = MANAGERS
        .iter()
        .filter(|m| is_on(here, m.id).is_some_and(|on| on != (chosen == Some(m.id))))
        .map(|m| (m.id, chosen == Some(m.id)))
        .collect();
    if !turn.is_empty() {
        let turn = serde_json::to_string(&turn).unwrap_or_default();
        let js = format!(
            "Promise.all({turn}.map(([id, on]) => chrome.management.setEnabled(id, on)))\
             .then(() => true)"
        );
        chrome::ask(app, Room::Extensions, None, &js, LIMIT)?;
    }
    if let Some((manager, folder)) = folder {
        let from = here[manager.id]["path"].as_str().map(PathBuf::from);
        if from.as_ref() != Some(&folder) {
            // An extension that is not from Chrome's own store runs only in developer mode.
            const LOAD: &str = "chrome.developerPrivate.updateProfileConfiguration\
                ({ inDeveloperMode: true })\
                .then(() => chrome.developerPrivate.loadUnpacked\
                ({ failQuietly: true, populateError: true }))\
                .then(error => { if (error) throw new Error(error.error); return true; })";
            chrome::ask(app, Room::Extensions, Some(&folder), LOAD, LIMIT)?;
        }
    }
    Ok(())
}

/// Whether an extension runs, by Chromium's own notes. None when it is not there.
fn is_on(here: &Value, id: &str) -> Option<bool> {
    let it = here.get(id).filter(|it| it["path"].is_string())?;
    let why_off = &it["disable_reasons"];
    let on = why_off.as_array().is_none_or(Vec::is_empty) && why_off.as_u64().unwrap_or(0) == 0;
    Some(on)
}

/// How often a manager that is not ready is asked again, and how long each time is waited.
const TRIES: u32 = 40;
const PAUSE: i64 = 400;

/// Follows the manager's own page, which Chromium trusts with the extension's rights.
struct Popup {
    sheet: Arc<Sheet>,
    tries: AtomicU32,
    failed: AtomicBool,
}

impl PageClient for Popup {
    fn created(&self, browser: &Browser) {
        frames::follow(browser, |_, _, _, _| {});
    }
    fn closed(&self, browser: &Browser) {
        frames::forget(browser);
    }
    fn popup(&self, _: &tauri_runtime_cef::PagePopup) -> bool {
        // The view's own handler makes it a tab.
        false
    }
    fn key_down(&self, key: u32, _: u32) -> bool {
        let escape = key == u32::from(VK_ESCAPE.0);
        if escape {
            self.sheet.escape();
        }
        escape
    }
    fn load_failed(&self, code: i32, _: &str) {
        // -3 is a load that something else replaced.
        self.failed.fetch_or(code != -3, Ordering::Relaxed);
    }
    fn loading(&self, browser: &Browser, loading: bool, _: bool, _: bool) {
        if loading {
            return;
        }
        // Chromium may still be putting the manager in, and blocks its pages until then.
        let failed = self.failed.swap(false, Ordering::Relaxed);
        if failed && self.tries.fetch_add(1, Ordering::Relaxed) < TRIES {
            let mut again = Again::new(browser.clone(), self.sheet.address.to_string());
            post_delayed_task(ThreadId::UI, Some(&mut again), PAUSE);
            return;
        }
        if let Some(start) = &self.sheet.start {
            view::script(browser, start);
        }
        let sheet = self.sheet.clone();
        // Not from here: showing it waits for this very thread.
        std::thread::spawn(move || sheet.arrived());
    }
}

wrap_task! {
    struct Again {
        browser: Browser,
        address: String,
    }

    impl Task {
        fn execute(&self) {
            if let Some(frame) = self.browser.main_frame() {
                frame.load_url(Some(&CefString::from(self.address.as_str())));
            }
        }
    }
}

pub(super) fn prepare(
    builder: engine::WebviewBuilder,
    sheet: &Arc<Sheet>,
) -> engine::WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .page_client(Arc::new(Popup {
            sheet: sheet.clone(),
            tries: AtomicU32::new(0),
            failed: AtomicBool::new(false),
        }))
}

/// Nothing is left to do: it went to its page by itself.
pub(super) fn begin(_: &Webview, _: &Arc<Sheet>) -> Result<()> {
    Ok(())
}

pub fn forget(app: &AppHandle) -> Result<()> {
    const FORGET: &str = "chrome.passwordsPrivate.getSavedPasswordList().then(async list => {\
        for (const one of list) await chrome.passwordsPrivate.removeCredential(one.id, one.storedIn);\
        return (await chrome.passwordsPrivate.getSavedPasswordList()).length; })";
    match chrome::ask(app, Room::Settings, None, FORGET, LIMIT)?.as_u64() {
        Some(0) => Ok(()),
        _ => Err(AppError::Unavailable(
            "The saved passwords could not be forgotten. Try again.".into(),
        )),
    }
}
