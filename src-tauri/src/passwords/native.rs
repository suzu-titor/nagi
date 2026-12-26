//! What the browser engine is told about passwords. Runs on the thread that owns the pages.
use super::{Keeper, PasswordManager, Passwords, MANAGERS};
use crate::{
    error::{AppError, Result},
    store::Store,
    UI_WEBVIEW,
};
use std::{sync::mpsc, time::Duration};
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{Interface, HSTRING, PWSTR};

const WINDOW: &str = "passwords";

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

/// A manager says that its button has no popup now, and a browser then lets it open a page of
/// its own. Here the small window goes to that page. The manager may still be starting, so it
/// is asked for a while, and only from its popup.
fn ask_for_start(page: &str) -> String {
    format!(
        r#"if (!location.pathname.startsWith("/app/") && globalThis.chrome?.action) {{
  let left = 20;
  const ask = async () => {{
    if (!(await chrome.action.getPopup({{}}))) location.replace("{page}");
    else if (--left) setTimeout(ask, 400);
  }};
  ask();
}}"#
    )
}

/// A link to the web, such as the one to sign in, is a page like any other.
fn to_a_tab(app: &AppHandle, url: &str) {
    if let Ok(url) = crate::browser::web_url(url) {
        if let Some(window) = app.get_window(crate::MAIN_WINDOW) {
            let _ = window.set_focus();
        }
        let url = serde_json::json!({ "url": url.as_str() });
        let _ = app.emit_to(UI_WEBVIEW, "app:open-url", url);
    }
}

/// The manager's own page in a small window. It reaches nothing of Nagi's, and links in it to
/// the web open in Nagi's tabs, never here.
pub fn open(app: &AppHandle, manager: &PasswordManager) -> Result<()> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        window.unminimize()?;
        window.set_focus()?;
        return Ok(());
    }
    // It has to be in the profile before its page can open.
    crate::browser::with_pages_profile(app, |_| Ok(()))?;
    let own = format!("chrome-extension://{}/", manager.id);
    let address = format!("{own}{}", manager.popup);
    let start = manager
        .start
        .map(|page| ask_for_start(&format!("{own}{page}")));
    let (from_link, from_window) = (app.clone(), app.clone());
    let smart_screen = crate::browser::smart_screen_active(app);
    let mut builder = WebviewWindowBuilder::new(
        app,
        WINDOW,
        WebviewUrl::External("about:blank".parse().expect("a fixed address")),
    )
    .data_directory(app.state::<Store>().1.join("pages"))
    .browser_extensions_enabled(true)
    .title(manager.name)
    .inner_size(400.0, 640.0)
    .min_inner_size(360.0, 420.0)
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .on_navigation(move |u| {
        let stays = u.as_str() == "about:blank" || u.as_str().starts_with(&own);
        if !stays {
            to_a_tab(&from_link, u.as_str());
        }
        stays
    })
    .on_new_window(move |u, _| {
        to_a_tab(&from_window, u.as_str());
        NewWindowResponse::Deny
    });
    if let Some(args) = crate::browser::pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let window = builder.build()?;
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
        let _ = core.Navigate(&HSTRING::from(address));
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
