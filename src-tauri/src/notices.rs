//! What Nagi itself says through Windows while its window is not in front, such as that a
//! conversation has finished. The interface shows it as any page would, through WebView2.
use crate::{error::Result, MAIN_WINDOW};
use tauri::{AppHandle, Manager, Webview};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler};
use windows_core::Interface;

/// Lets the interface show notifications, and nothing else that would need asking.
pub fn allow(ui: &Webview) -> tauri::Result<()> {
    ui.with_webview(|platform| unsafe {
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
                if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    args.SetSavesInProfile(false)?;
                }
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
            }
            Ok(())
        }));
        if let Ok(core) = platform.controller().CoreWebView2() {
            let _ = core.add_PermissionRequested(&handler, &mut 0);
        }
    })
}

/// Brings Nagi's window to the front, for someone who chose such a notification.
#[tauri::command(async)]
pub fn app_to_front(app: AppHandle) -> Result<()> {
    if let Some(window) = app.get_window(MAIN_WINDOW) {
        window.unminimize()?;
        window.set_focus()?;
    }
    Ok(())
}
