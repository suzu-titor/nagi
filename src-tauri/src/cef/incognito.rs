//! The pages of incognito windows on Chromium. All of them share a profile that is only ever in
//! memory and goes with the last window.
use super::*;
use crate::{
    cef::{
        course::{crashed, Course, End},
        frames, icon, mist, view as on_page,
    },
    menu::{Clicked, Place, RightClick},
    site::{PermissionKind, Rule},
};
use std::sync::Arc;
use tauri_runtime_cef::{
    cef::{
        Browser, ContextMenuHandler, DownloadHandler, ImplBrowser, ImplFrame, PermissionHandler,
    },
    ChromeCommandGroup, PageAnswer, PageClient, PagePopup, PageRequest, RuntimeStyle,
    WebviewBuilderCefExt,
};

struct Follower {
    page: Page,
    course: Course,
    _watched: Option<Watched>,
}

impl Follower {
    fn news(&self, browser: &Browser) {
        let url = browser.main_frame().map(|frame| frame.url());
        let url = url.map(|url| tauri_runtime_cef::cef::CefString::from(&url).to_string());
        if let Some(Ok(url)) = url.map(|url| web_url(&url)) {
            self.page.tell(json!({
                "url": url.as_str(),
                "back": browser.can_go_back() != 0,
                "forward": browser.can_go_forward() != 0,
            }));
        }
    }
    /// It becomes a tab beside this one, never a window of Chromium's.
    fn wants_window(&self, url: &str, from: &str, asked: bool) {
        let Ok(url) = web_url(url) else { return };
        let mist = self.page.app.state::<shield::Shield>();
        if !mist.stops_window(url.as_str(), from) {
            let kind = if asked { "popup" } else { "held" };
            self.page.tell(json!({ kind: url.as_str() }));
        }
    }
}

impl PageClient for Follower {
    fn created(&self, browser: &Browser) {
        frames::follow(browser, |_, _, _, _| {});
        native::scheme(browser, is_dark(&self.page.app));
        let prefs = self.page.app.state::<crate::prefs::PrefsState>().get();
        crate::site::apply_tracking_on_core(browser, prefs.privacy.tracking);
        on_page::prefer(browser, "credentials_enable_service", false.into());
        // A private window must not offer or keep what was typed in the ordinary one.
        on_page::prefer(browser, "autofill.profile_enabled", false.into());
        on_page::prefer(browser, "autofill.credit_card_enabled", false.into());
    }
    fn closed(&self, browser: &Browser) {
        frames::forget(browser);
        mist::closed(browser);
        crate::site::left(browser);
    }
    fn before_page(&self, browser: &Browser, url: &str) {
        if web_url(url).is_err() {
            return;
        }
        self.course.begins();
        self.page.tell(json!({ "loading": true, "error": null }));
        mist::before_page(&self.page.app, &self.page.id, browser, url);
    }
    fn before_frame(&self, browser: &Browser, url: &str) {
        mist::before_frame(&self.page.app, &self.page.id, browser, url);
    }
    fn arrived(&self, browser: &Browser, url: &str) {
        if web_url(url).is_err() {
            return;
        }
        on_page::whiten(browser);
        self.course.arrives();
        if self.course.is_first() {
            let method = "Page.resetNavigationHistory";
            on_page::tell(browser, "", method, json!({}));
        }
        native::usual_zoom(browser, usual_zoom(&self.page.app));
    }
    fn load_failed(&self, code: i32, _: &str) {
        self.course.fails(code);
    }
    fn loading(&self, browser: &Browser, loading: bool, _: bool, _: bool) {
        self.news(browser);
        if loading {
            return;
        }
        on_page::whiten(browser);
        match self.course.ends() {
            Some(End::Failed(error)) => {
                self.page.tell(json!({ "loading": false, "error": error }));
            }
            Some(_) => self.page.tell(json!({ "loading": false })),
            None => {}
        }
    }
    fn address(&self, browser: &Browser, _: &str) {
        self.news(browser);
    }
    fn favicon(&self, browser: &Browser, urls: Vec<String>) {
        let page = self.page.clone();
        icon::get(browser, &urls, move |icon| {
            page.tell(json!({ "icon": icon }));
        });
    }
    fn fullscreen(&self, on: bool) {
        crate::frame::page_fills(&self.page.app, &self.page.id, on);
    }
    fn popup(&self, asked: &PagePopup) -> bool {
        self.wants_window(&asked.url, &asked.page, asked.user_gesture);
        true
    }
    /// Hands Nagi's own keys to the window. Finding and zooming stay Chromium's.
    fn key_down(&self, key: u32, scan: u32) -> bool {
        let key = crate::keys::by_place(key, scan);
        let keys = self.page.app.state::<crate::keys::Forwarded>();
        let combo = crate::keys::pressed(key).filter(|c| keys.has(c) && !keys.is_tool(c));
        let taken = combo.is_some();
        if let Some(combo) = combo {
            self.page.tell(json!({ "combo": combo }));
        }
        taken
    }
    fn crashed(&self) {
        self.course.ends();
        self.page
            .tell(json!({ "loading": false, "error": crashed() }));
    }
    fn wants_to_close(&self) {
        self.page.tell(json!({ "close": true }));
    }
    fn request(&self, asked: &PageRequest) -> PageAnswer {
        mist::request(&self.page.app, &self.page.id, asked)
    }
    fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
        Some(RightClick::new(Arc::new(Self {
            page: self.page.clone(),
            course: Course::default(),
            _watched: None,
        })))
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(crate::downloads::private_handler(&self.page.app))
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        // Windows keeps notices with the name of the site. What is answered to the rest goes
        // with the profile.
        Some(crate::site::permissions(&self.page.app, |kind, _| {
            if kind == PermissionKind::Notifications {
                Rule::Say(false)
            } else {
                Rule::Chromium
            }
        }))
    }
}

impl Clicked for Follower {
    fn app(&self) -> &AppHandle {
        &self.page.app
    }
    fn place(&self) -> Option<Place> {
        Some(Place {
            ui: None,
            page: Some(self.page.id.clone()),
        })
    }
    fn open(&self, url: String) {
        self.wants_window(&url, "", true);
    }
}

pub(super) fn prepare(builder: WebviewBuilder, page: &Page) -> WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .allow_chrome_commands([ChromeCommandGroup::Document])
        .page_client(Arc::new(Follower {
            page: page.clone(),
            course: Course::default(),
            _watched: Some(Watched(page.clone())),
        }))
}

/// Followed since before it was made. An address without a folder has no other profile.
pub(super) fn begin(_: &Webview, _: Page, _: Uuid) -> Result<()> {
    Ok(())
}

pub(super) fn zoom(w: &Webview, step: i32) -> Result<()> {
    let usual = usual_zoom(w.app_handle());
    on_page::run(w, move |browser| {
        let next = match step {
            0 => usual,
            _ => tools::step(native::zoom_now(browser), step > 0),
        };
        native::zoom(browser, next);
    })
}
