//! What Nagi itself says through Windows while its window is not in front, such as that a
//! conversation has finished. The interface shows it as any page would, through WebView2.
use crate::error::Result;
use tauri::{Manager, Url, Webview, Window};
#[cfg(windows)]
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler,
};
#[cfg(windows)]
use windows_core::{Interface, PWSTR};

/// Lets the interface show notifications and hear dictation, and nothing else that would need
/// asking. Nothing is remembered. Web pages live in other webviews with their own rules.
pub fn allow(ui: &Webview) -> tauri::Result<()> {
    #[cfg(not(windows))]
    {
        let _ = ui;
        Ok(())
    }
    #[cfg(windows)]
    {
        // Not asked of the webview, which has not opened its page yet.
        let own = own_address(ui).origin();
        ui.with_webview(move |platform| unsafe {
            let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let from = Url::parse(&take_pwstr(uri)).map(|url| url.origin());
                let hears =
                    kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE && from == Ok(own.clone());
                if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS || hears {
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
}

/// Where the interface is served from: Tauri's own host, or the development server.
#[cfg_attr(not(windows), allow(dead_code))]
fn own_address(ui: &Webview) -> Url {
    let development = tauri::is_dev().then(|| ui.config().build.dev_url.clone());
    let built = || Url::parse("http://tauri.localhost").expect("a valid address");
    development.flatten().unwrap_or_else(built)
}

/// Brings the window that told it to the front, for someone who chose such a notification.
#[tauri::command(async)]
pub fn app_to_front(window: Window) -> Result<()> {
    window.unminimize()?;
    window.set_focus()?;
    Ok(())
}
