//! Build's page on Chromium. It is followed from before it exists.
use super::{keys::is_theirs, VIEW};
use crate::{
    cef::{frames, view as on_page},
    engine::WebviewBuilder,
    error::Result,
    menu::{Clicked, Place, RightClick},
    site::{PermissionKind, Rule},
};
use serde_json::json;
use std::sync::Arc;
use tauri::{AppHandle, Manager, Webview};
use tauri_runtime_cef::{
    cef::{Browser, ContextMenuHandler, DownloadHandler, PermissionHandler},
    ChromeCommandGroup, PageClient, PagePopup, RuntimeStyle, WebviewBuilderCefExt,
};

struct Build(AppHandle);

impl PageClient for Build {
    fn created(&self, browser: &Browser) {
        frames::follow(browser, |_, _, _, _| {});
        on_page::prefer(browser, "credentials_enable_service", false.into());
    }
    fn closed(&self, browser: &Browser) {
        frames::forget(browser);
        crate::downloads::lost(&self.0, VIEW);
        crate::site::left(browser);
    }
    fn before_page(&self, browser: &Browser, _: &str) {
        crate::site::left(browser);
    }
    fn fullscreen(&self, on: bool) {
        crate::frame::page_fills(&self.0, VIEW, on);
    }
    fn popup(&self, _: &PagePopup) -> bool {
        // The handler of `on_new_window` decides, and it never gives a window.
        false
    }
    fn key_down(&self, key: u32, scan: u32) -> bool {
        let key = crate::keys::by_place(key, scan);
        let keys = self.0.state::<crate::keys::Forwarded>();
        let combo = crate::keys::pressed(key).filter(|c| keys.has(c) && !is_theirs(c));
        let taken = combo.is_some();
        if let Some(combo) = combo {
            let shortcut = json!({ "combo": combo });
            super::view::tell_host(&self.0, "t3:shortcut", shortcut);
        }
        taken
    }
    fn crashed(&self) {
        // Nothing is lost: conversations are the server's and drafts are saved.
        let app = self.0.clone();
        std::thread::spawn(move || super::view::reload(&app));
    }
    fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
        Some(RightClick::new(Arc::new(Self(self.0.clone()))))
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(crate::downloads::handler(&self.0, VIEW))
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        // Pasting is all it needs. Notices are Nagi's own, and it neither listens nor looks.
        Some(crate::site::permissions(&self.0, |kind, _| {
            Rule::Say(kind == PermissionKind::Clipboard)
        }))
    }
}

impl Clicked for Build {
    fn app(&self) -> &AppHandle {
        &self.0
    }
    fn place(&self) -> Option<Place> {
        Some(Place {
            ui: None,
            page: Some(VIEW.into()),
        })
    }
    fn open(&self, url: String) {
        if let Ok(url) = url.parse() {
            super::view::window_wanted(&self.0, &url);
        }
    }
}

pub(super) fn prepare(builder: WebviewBuilder, app: &AppHandle) -> WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .allow_chrome_commands([ChromeCommandGroup::Document])
        .devtools(cfg!(debug_assertions))
        .page_client(Arc::new(Build(app.clone())))
}

pub(super) fn install(_: &Webview, _: &AppHandle) -> Result<()> {
    Ok(())
}

pub(super) fn save_memory(w: &Webview, low: bool) {
    if low {
        let _ = on_page::run(w, on_page::use_less);
    }
}
