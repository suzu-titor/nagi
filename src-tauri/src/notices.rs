//! What Nagi itself says through Windows while its window is not in front, such as that a
//! conversation has finished. The interface shows it as any page would, through WebView2.
use crate::error::Result;
use tauri::{Url, Webview, Window};
#[cfg(windows)]
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler,
};
#[cfg(windows)]
use windows_core::{Interface, PWSTR};

/// Lets the interface show notifications and hear dictation, and nothing else that would need
/// asking. Nothing is remembered. Web pages live in other webviews with their own rules.
#[cfg(windows)]
pub fn allow(ui: &Webview) -> tauri::Result<()> {
    // Not asked of the webview, which has not opened its page yet.
    let own = own_address(ui.config());
    ui.with_webview(move |platform| unsafe {
        let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let from = Url::parse(&take_pwstr(uri));
            if !from.is_ok_and(|url| same_interface(&own, &url)) {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                return Ok(());
            }
            if matches!(
                kind,
                COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
                    | COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
            ) {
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
#[cfg(not(windows))]
pub fn allow(_: &Webview) -> tauri::Result<()> {
    Ok(())
}

/// Where the interface is served from: Tauri's own host, or the development server.
fn own_address(config: &tauri::Config) -> Url {
    let development = tauri::is_dev().then(|| config.build.dev_url.clone());
    let built = || Url::parse("http://tauri.localhost").expect("a valid address");
    development.flatten().unwrap_or_else(built)
}

fn same_interface(own: &Url, target: &Url) -> bool {
    target.scheme() == own.scheme() && target.origin() == own.origin()
}

/// A privileged webview must never turn into a web tab.
pub fn navigation(config: &tauri::Config) -> impl Fn(&Url) -> bool + Send + 'static + use<> {
    let own = own_address(config);
    move |target| same_interface(&own, target)
}

/// Brings the window that told it to the front, for someone who chose such a notification.
#[tauri::command(async)]
pub fn app_to_front(window: Window) -> Result<()> {
    window.unminimize()?;
    window.set_focus()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_interface_origin_can_navigate_or_request_permissions() {
        let own = Url::parse("http://tauri.localhost").unwrap();
        for (url, expected) in [
            ("http://tauri.localhost/index.html#settings", true),
            ("http://tauri.localhost:8080/", false),
            ("http://tauri.localhost.example.invalid/", false),
            ("https://example.invalid/", false),
            ("blob:http://tauri.localhost/file", false),
            ("about:blank", false),
        ] {
            assert_eq!(same_interface(&own, &Url::parse(url).unwrap()), expected);
        }
    }
}
