//! What the browser engine is told about passwords. Runs on the thread that owns the pages.
use super::{sheet::Sheet, Keeper, Passwords, MANAGERS};
use crate::{
    engine,
    error::{AppError, Result},
};
use std::{
    sync::{mpsc, Arc},
    time::Duration,
};
use tauri::{AppHandle, Manager, Webview};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
use windows_core::{Interface, BOOL, HSTRING, PWSTR};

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

/// Takes out managers that are no longer chosen and puts in the one that is. The browser keeps it
/// from then on. Putting the same copy in again would start the manager anew and cut it off from
/// the pages that are open, which it could then not fill in, so that is only done for a newer one.
/// What a manager has saved stays.
unsafe fn settle(
    app: &AppHandle,
    profile: &ICoreWebView2Profile7,
    list: &ICoreWebView2BrowserExtensionList,
) -> windows_core::Result<()> {
    let chosen = super::folder(app);
    let keeper = app.state::<Passwords>().lock().keeper.manager();
    let mut there = false;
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
        } else if ours {
            let mut on = BOOL::default();
            extension.IsEnabled(&mut on)?;
            there = on.as_bool();
        }
    }
    if let Some((_, folder)) = chosen {
        if there && super::is_in(&folder) {
            return Ok(());
        }
        let copy = folder.clone();
        profile.AddBrowserExtension(
            &HSTRING::from(folder.as_path()),
            &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |status, _| {
                if status.is_ok() {
                    super::put_in(&copy);
                }
                Ok(())
            })),
        )?;
    }
    Ok(())
}

/// How often a manager that is not ready is asked again, and how long each time is waited.
const TRIES: u32 = 40;
const PAUSE: Duration = Duration::from_millis(400);

fn ask_again(page: Webview, target: HSTRING) {
    std::thread::spawn(move || {
        std::thread::sleep(PAUSE);
        let _ = page.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = core.Navigate(&target);
            }
        });
    });
}

/// Nothing can follow the page before it is there.
pub(super) fn prepare(builder: engine::WebviewBuilder, _: &Arc<Sheet>) -> engine::WebviewBuilder {
    builder
}

/// Sends the page to the manager's own.
pub(super) fn begin(page: &Webview, sheet: &Arc<Sheet>) -> Result<()> {
    let smart_screen = crate::browser::smart_screen_active(&sheet.app);
    let (ready, sheet) = (page.clone(), sheet.clone());
    page.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetIsWebMessageEnabled(false);
            let _ = settings.SetAreHostObjectsAllowed(false);
        }
        crate::browser::apply_reputation_check(&core, smart_screen);
        let mut tries = TRIES;
        let target = HSTRING::from(sheet.address.as_str());
        let (again, following) = (target.clone(), sheet.clone());
        let done = NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(core), Some(args)) = (core, args) else {
                return Ok(());
            };
            let (mut at, mut arrived) = (PWSTR::null(), BOOL::default());
            core.Source(&mut at)?;
            args.IsSuccess(&mut arrived)?;
            if !take_pwstr(at).starts_with("chrome-extension:") {
                return Ok(());
            }
            // The browser may still be putting the manager in, and blocks its pages until then.
            if !arrived.as_bool() && tries > 0 {
                tries -= 1;
                // It is not merely on its way. The browser may have lost it.
                if tries == TRIES / 2 {
                    super::take_out(&following.app);
                    apply(&core, &following.app);
                }
                ask_again(ready.clone(), again.clone());
                return Ok(());
            }
            if let Some(start) = &following.start {
                let nothing = ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(())));
                core.ExecuteScript(&HSTRING::from(start), &nothing)?;
            }
            following.arrived();
            Ok(())
        }));
        let _ = core.add_NavigationCompleted(&done, &mut 0);
        let keys = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut key) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0);
            args.KeyEventKind(&mut kind)?;
            args.VirtualKey(&mut key)?;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && key == u32::from(VK_ESCAPE.0) {
                args.SetHandled(true)?;
                sheet.escape();
            }
            Ok(())
        }));
        let _ = controller.add_AcceleratorKeyPressed(&keys, &mut 0);
        let _ = core.Navigate(&target);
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
