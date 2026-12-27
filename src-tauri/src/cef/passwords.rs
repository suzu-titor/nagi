//! What Chromium is told about passwords. Its own store keeps them, and a password manager is
//! taken from its folder by Chrome's page for extensions, which is the only way that lasts.
use super::{Keeper, Passwords, MANAGERS};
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
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};
use tauri::{AppHandle, Manager, Url, WebviewWindow};
use tauri_runtime_cef::{cef::Browser, PageClient, WebviewWindowBuilderCefExt};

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

/// Follows the manager's own page, which Chromium trusts with the extension's rights.
struct Popup {
    start: Option<String>,
}

impl PageClient for Popup {
    fn created(&self, browser: &Browser) {
        frames::follow(browser, |_, _, _, _| {});
    }
    fn closed(&self, browser: &Browser) {
        frames::forget(browser);
    }
    fn popup(&self, _: &tauri_runtime_cef::PagePopup) -> bool {
        // The window's own handler makes it a tab.
        false
    }
    fn loading(&self, browser: &Browser, loading: bool, _: bool, _: bool) {
        if let Some(start) = self.start.as_deref().filter(|_| !loading) {
            view::script(browser, start);
        }
    }
}

pub(super) fn prepare(
    builder: engine::WindowBuilder<'_>,
    start: Option<String>,
) -> engine::WindowBuilder<'_> {
    builder.page_client(Arc::new(Popup { start }))
}

/// Nothing is left to do: it went to its page by itself.
pub(super) fn begin(_: &WebviewWindow, _: &AppHandle, _: Url, _: Option<String>) -> Result<()> {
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
