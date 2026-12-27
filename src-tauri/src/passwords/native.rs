//! What the browser engine is told about passwords. Runs on the thread that owns the pages.
use super::{Keeper, Passwords, MANAGERS};
use crate::{
    engine,
    error::{AppError, Result},
};
use std::{sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager, Url, WebviewWindow};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{Interface, HSTRING, PWSTR};

fn profile(core: &ICoreWebView2) -> windows_core::Result<ICoreWebView2Profile> {
    unsafe { core.cast::<ICoreWebView2_13>()?.Profile() }
}

/// Makes the profile follow the choice. A runtime too old for a part of it goes without.
pub fn apply(core: &ICoreWebView2, app: &AppHandle) {
    let keeper = app.state::<Passwords>().lock().keeper;
    let Ok(profile) = profile(core) else { return };
    unsafe {
        if let Ok(profile) = profile.cast::<ICoreWebView2Profile6>() {
            let _ = profile.SetIsPasswordAutosaveEnabled(keeper == Keeper::Nagi);
        }
        let Ok(profile) = profile.cast::<ICoreWebView2Profile7>() else {
            return;
        };
        let (app, own) = (app.clone(), profile.clone());
        let _ = profile.GetBrowserExtensions(&ProfileGetBrowserExtensionsCompletedHandler::create(
            Box::new(move |status, list| {
                if status.is_ok() {
                    if let Some(list) = list {
                        settle(&app, &own, &list)?;
                    }
                }
                Ok(())
            }),
        ));
    }
}

/// Takes out managers that are no longer chosen and puts in the one that is. It is put in again
/// at each start, which is how a newer copy replaces an older one; what it has saved stays.
unsafe fn settle(
    app: &AppHandle,
    profile: &ICoreWebView2Profile7,
    list: &ICoreWebView2BrowserExtensionList,
) -> windows_core::Result<()> {
    let chosen = super::folder(app);
    let keeper = app.state::<Passwords>().lock().keeper.manager();
    let mut count = 0;
    list.Count(&mut count)?;
    for i in 0..count {
        let extension = list.GetValueAtIndex(i)?;
        let mut id = PWSTR::null();
        extension.Id(&mut id)?;
        let id = take_pwstr(id);
        let ours = MANAGERS.iter().any(|m| m.id == id);
        if ours && keeper.is_none_or(|k| k.id != id) {
            extension.Remove(&BrowserExtensionRemoveCompletedHandler::create(Box::new(
                |_| Ok(()),
            )))?;
        }
    }
    if let Some((_, folder)) = chosen {
        profile.AddBrowserExtension(
            &HSTRING::from(folder.as_path()),
            &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(|_, _| Ok(()))),
        )?;
    }
    Ok(())
}

/// Nothing can follow the window's page before it is there.
pub(super) fn prepare<'a>(
    builder: engine::WindowBuilder<'a>,
    _: Option<String>,
) -> engine::WindowBuilder<'a> {
    builder
}

/// Sends the window to the manager's own page. `start` runs in it each time it has loaded.
pub(super) fn begin(
    window: &WebviewWindow,
    app: &AppHandle,
    address: Url,
    start: Option<String>,
) -> Result<()> {
    let smart_screen = crate::browser::smart_screen_active(app);
    window.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetIsWebMessageEnabled(false);
            let _ = settings.SetAreHostObjectsAllowed(false);
        }
        crate::browser::apply_reputation_check(&core, smart_screen);
        if let Some(start) = start {
            let done = NavigationCompletedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    let nothing = ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(())));
                    core.ExecuteScript(&HSTRING::from(&start), &nothing)?;
                }
                Ok(())
            }));
            let _ = core.add_NavigationCompleted(&done, &mut 0);
        }
        let _ = core.Navigate(&HSTRING::from(address.as_str()));
    })?;
    Ok(())
}

pub fn forget(app: &AppHandle) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    crate::browser::with_pages_profile(app, move |core| unsafe {
        profile(core)?
            .cast::<ICoreWebView2Profile2>()?
            .ClearBrowsingData(
                COREWEBVIEW2_BROWSING_DATA_KINDS_PASSWORD_AUTOSAVE,
                &ClearBrowsingDataCompletedHandler::create(Box::new(move |status| {
                    let _ = tx.send(status.is_ok());
                    Ok(())
                })),
            )
    })?;
    match rx.recv_timeout(Duration::from_secs(20)) {
        Ok(true) => Ok(()),
        _ => Err(AppError::Unavailable(
            "The saved passwords could not be forgotten. Try again.".into(),
        )),
    }
}
