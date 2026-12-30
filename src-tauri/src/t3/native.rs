//! What WebView2 asks about Build's page. COM objects stay on the window's thread.
use super::VIEW;
use crate::{
    browser,
    error::{AppError, Result},
};
use serde_json::json;
use std::time::Duration;
use tauri::{AppHandle, Manager, Webview};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows_core::Interface;

/// Keys that mean something in Build. There they do what Build says, as the person sees it in
/// its menus; everywhere else they stay Nagi's.
const THEIRS: &[&str] = &[
    "ctrl+b",
    "ctrl+j",
    "ctrl+t",
    "ctrl+d",
    "ctrl+n",
    "ctrl+w",
    "ctrl+r",
    "ctrl+k",
    "ctrl+p",
    "ctrl+f",
    "ctrl+u",
    "ctrl+s",
    "ctrl+o",
    "ctrl+z",
    "ctrl+[",
    "ctrl+]",
    "ctrl+=",
    "ctrl+shift+=",
    "ctrl+-",
    "ctrl+0",
    "ctrl+enter",
    "ctrl+tab",
    "ctrl+shift+tab",
    "ctrl+alt+b",
    "ctrl+alt+e",
    "ctrl+alt+a",
    "ctrl+alt+n",
    "ctrl+alt+[",
    "ctrl+alt+]",
    "ctrl+shift+f6",
    "ctrl+f6",
    "f6",
    "shift+f6",
    "f3",
    "shift+f3",
    "f5",
    "alt+left",
    "alt+right",
    "alt+up",
];

/// Whether Build keeps a key that Nagi would take from any other page.
fn is_theirs(combo: &str) -> bool {
    let digit = |start: &str| {
        combo
            .strip_prefix(start)
            .is_some_and(|key| key.len() == 1 && key.as_bytes()[0].is_ascii_digit())
    };
    // Nearly every letter with Ctrl and Shift is one of Build's.
    let letter = combo
        .strip_prefix("ctrl+shift+")
        .is_some_and(|key| key.len() == 1 && key.as_bytes()[0].is_ascii_lowercase());
    // Ctrl and Shift with a number leads to a mode of Nagi's, here as anywhere.
    THEIRS.contains(&combo) || digit("ctrl+") || letter
}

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
                    super::view::tell_host(&a, "t3:shortcut", json!({ "combo": combo }));
                }
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::is_theirs;

    #[test]
    fn build_keeps_its_own_keys_and_leaves_nagi_the_way_out() {
        for combo in ["ctrl+k", "ctrl+1", "ctrl+shift+o", "ctrl+w", "ctrl+tab"] {
            assert!(is_theirs(combo), "{combo}");
        }
        for combo in [
            "alt+space",
            "ctrl+,",
            "f11",
            "ctrl+l",
            "ctrl+\\",
            "ctrl+alt+3",
        ] {
            assert!(!is_theirs(combo), "{combo}");
        }
    }
}
