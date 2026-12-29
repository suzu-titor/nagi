//! What WebView2 asks about Build's page. COM objects stay on the window's thread.
use super::{keys::is_theirs, VIEW};
use crate::{
    browser,
    engine::WebviewBuilder,
    error::{AppError, Result},
    UI_WEBVIEW,
};
use serde_json::json;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Webview};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows_core::Interface;

fn run(
    w: &Webview,
    f: impl FnOnce(ICoreWebView2Controller, ICoreWebView2) -> windows_core::Result<()> + Send + 'static,
) -> Result<()> {
    let (tx, rx) = std::sync::mpsc::channel();
    w.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let result = controller
            .CoreWebView2()
            .and_then(|core| f(controller, core));
        let _ = tx.send(result);
    })?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| AppError::Unavailable("Build's page did not respond.".into()))?
        .map_err(|e| AppError::Unavailable(format!("Build's page could not open ({e}).")))
}

pub(super) fn save_memory(w: &Webview, low: bool) {
    let _ = run(w, move |_, core| {
        browser::set_memory_low(&core, low);
        Ok(())
    });
}

/// WebView2 is told once the page is there.
pub(super) fn prepare(builder: WebviewBuilder, _: &AppHandle) -> WebviewBuilder {
    builder
}

pub(super) fn install(w: &Webview, app: &AppHandle) -> Result<()> {
    let app = app.clone();
    run(w, move |controller, core| unsafe {
        let mut token = 0;
        let settings = core.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(true)?;
        crate::frame::watch_page(&core, app.clone(), VIEW.into())?;
        crate::downloads::attach_download_handler(&core, app.clone())?;
        core.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        // Pasting is all it needs. Notices are Nagi's own, and it neither listens nor looks.
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                    args.PermissionKind(&mut kind)?;
                    let may = kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ;
                    if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                        args.SetSavesInProfile(false)?;
                    }
                    args.SetState(if may {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    })?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let a = app.clone();
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
                if let (Some(sender), Some(args)) = (sender, args) {
                    crate::menu::ask(&a, VIEW.into(), &sender, &args)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let a = app.clone();
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    args.ProcessFailedKind(&mut kind)?;
                    if matches!(
                        kind,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    ) {
                        // Nothing is lost: conversations are the server's and drafts are saved.
                        let app = a.clone();
                        std::thread::spawn(move || super::view::reload(&app));
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let a = app.clone();
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                if !matches!(
                    kind,
                    COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                ) {
                    return Ok(());
                }
                let mut key = 0;
                args.VirtualKey(&mut key)?;
                let down = |k: VIRTUAL_KEY| GetKeyState(k.0 as i32) < 0;
                // Ctrl with the right Alt is AltGr, which types characters.
                let altgr = down(VK_CONTROL) && down(VK_RMENU);
                if down(VK_LWIN) || down(VK_RWIN) || altgr {
                    return Ok(());
                }
                let combo =
                    crate::keys::combo_name(key, down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU));
                let keys = a.state::<crate::keys::Forwarded>();
                if let Some(combo) = combo.filter(|c| keys.has(c) && !is_theirs(c)) {
                    args.SetHandled(true)?;
                    let _ = a.emit_to(UI_WEBVIEW, "t3:shortcut", json!({ "combo": combo }));
                }
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    })
}
