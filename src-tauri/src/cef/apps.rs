//! The application rail on Chromium. What it reports comes on the window's own thread.
use super::*;
use crate::{
    browser::settle_profile,
    cef::{
        course::{crashed, Course, End},
        frames, icon, mist, sound, view,
    },
    error::Result,
    menu::{Clicked, Place, RightClick},
    site::{PermissionKind, Rule},
};
use std::sync::Arc;
use tauri_runtime_cef::{
    cef::{self, *},
    ChromeCommandGroup, PageAnswer, PageClient, PagePopup, PageRequest, RuntimeStyle,
    WebviewBuilderCefExt,
};

pub(super) fn resume(w: &Webview) -> Result<()> {
    view::run(w, |browser| view::freeze(browser, false, |_| {}))
}

pub(super) fn use_less_memory(w: &Webview) {
    let _ = view::run(w, view::use_less);
}

pub(super) fn mute(w: &Webview, muted: bool) -> Result<()> {
    view::run(w, move |browser| view::mute(browser, muted))
}

pub(super) fn go(w: &Webview, forward: bool) -> Result<()> {
    view::run(w, move |browser| {
        if forward {
            browser.go_forward()
        } else {
            browser.go_back()
        }
    })
}

/// Asks a closed panel's page to sleep. Woken meanwhile, it wakes again at once.
pub(super) fn suspend(w: &Webview, app: &AppHandle, id: &str, instance: u64, woken: u64) {
    let (app, id) = (app.clone(), id.to_owned());
    let _ = view::run(w, move |browser| {
        // Asked again here, in case the news that it started playing is still on its way.
        if sound::audible(browser) {
            return update(&app, &id, instance, |p| p.sounds(true));
        }
        let again = browser.clone();
        view::freeze(browser, true, move |frozen| {
            let still = lock(&app.state::<SideApps>().pages)
                .get(&id)
                .is_some_and(|p| p.instance == instance && p.woken == woken);
            if frozen && still {
                update(&app, &id, instance, |p| p.state.asleep = true);
            } else if frozen {
                view::freeze(&again, false, |_| {});
            }
        });
    });
}

/// Chromium shows an app's notifications itself and hears of the click itself.
pub(super) fn clicked(_: &AppHandle, _: &str) -> Result<()> {
    Ok(())
}
pub(super) fn forget(_: &AppHandle, _: &str) {}

struct Side {
    app: AppHandle,
    id: String,
    instance: u64,
    muted: bool,
    course: Course,
}

impl Side {
    fn update(&self, f: impl FnOnce(&mut Page)) {
        update(&self.app, &self.id, self.instance, f);
    }
    fn is_current(&self) -> bool {
        is_current(&self.app, &self.id, self.instance)
    }
    fn history(&self, browser: &cef::Browser) {
        let (back, forward) = (browser.can_go_back() != 0, browser.can_go_forward() != 0);
        self.update(|p| (p.state.can_go_back, p.state.can_go_forward) = (back, forward));
    }
}

/// Notifications follow the app's own switch, and only for the app's own site, never for
/// something it embeds. The rest is asked in Nagi, or by Chromium itself in a window of its own.
fn rule(app: &AppHandle, id: &str, kind: PermissionKind, origin: &str) -> Rule {
    if kind != PermissionKind::Notifications {
        return if state_of(app, id).popped {
            Rule::Chromium
        } else {
            Rule::Ask(id.to_owned())
        };
    }
    let apps = app.state::<SideApps>();
    let entry = lock(&apps.entries).get(id).cloned();
    let page = lock(&apps.pages).get(id).map(|p| p.state.url.clone());
    Rule::Say(entry.is_some_and(|entry| {
        let own = [Some(entry.url.to_string()), page];
        let mut own = own.iter().flatten();
        entry.notify && own.any(|url| crate::site::normalize_origin(url).is_ok_and(|o| o == origin))
    }))
}

impl PageClient for Side {
    fn created(&self, browser: &cef::Browser) {
        frames::follow(browser, sound::heard);
        settle_profile(browser, &self.app);
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        sound::watch(&self.app, browser, move |audible| {
            update(&app, &id, instance, |p| p.sounds(audible));
        });
        view::mute(browser, self.muted);
    }
    fn closed(&self, browser: &cef::Browser) {
        frames::forget(browser);
        sound::closed(browser);
        mist::closed(browser);
        crate::site::left(browser);
    }
    fn before_page(&self, browser: &cef::Browser, url: &str) {
        if web_url(url).is_err() {
            return;
        }
        crate::site::cancel_prompts_for_tab(&self.app, &self.id);
        crate::site::left(browser);
        self.course.begins();
        self.update(|p| {
            p.state.loading = true;
            p.state.error = None;
        });
        mist::before_page(&self.app, &self.id, browser, url);
    }
    fn before_frame(&self, browser: &cef::Browser, url: &str) {
        mist::before_frame(&self.app, &self.id, browser, url);
    }
    fn arrived(&self, browser: &cef::Browser, url: &str) {
        if web_url(url).is_err() {
            return;
        }
        view::whiten(browser);
        self.course.arrives();
        sound::arrived(browser);
        if self.course.is_first() {
            view::tell(browser, "", "Page.resetNavigationHistory", json!({}));
        }
    }
    fn load_failed(&self, code: i32, _url: &str) {
        self.course.fails(code);
    }
    fn loading(&self, browser: &cef::Browser, loading: bool, _: bool, _: bool) {
        self.history(browser);
        let Some(end) = (!loading).then(|| self.course.ends()).flatten() else {
            return;
        };
        view::whiten(browser);
        self.update(|p| {
            p.state.loading = false;
            p.state.error = match end {
                End::Failed(error) => {
                    // A failed load must come on screen at once.
                    p.state.ready = true;
                    Some(error)
                }
                End::Loaded | End::Stayed => None,
            };
        });
    }
    fn address(&self, browser: &cef::Browser, url: &str) {
        if let Ok(url) = web_url(url) {
            self.update(|p| p.state.url = url.into());
        }
        self.history(browser);
    }
    fn favicon(&self, browser: &cef::Browser, urls: Vec<String>) {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        icon::get(browser, &urls, move |icon| {
            if icon.is_some() {
                update(&app, &id, instance, |p| p.state.favicon = icon);
            }
        });
    }
    fn fullscreen(&self, on: bool) {
        crate::frame::page_fills(&self.app, &self.id, on);
    }
    fn popup(&self, asked: &PagePopup) -> bool {
        let apps = self.app.state::<SideApps>();
        if let Some(page) = lock(&apps.pages)
            .get_mut(&self.id)
            .filter(|p| p.instance == self.instance)
        {
            page.by_person = asked.user_gesture;
        }
        // The handler of `on_new_window` decides.
        false
    }
    fn popup_client(&self) -> Option<Arc<dyn PageClient>> {
        let n = self
            .app
            .state::<SideApps>()
            .next
            .fetch_add(1, Ordering::Relaxed);
        Some(Arc::new(SignIn {
            app: self.app.clone(),
            id: format!("signin-{n}"),
        }))
    }
    fn key_down(&self, key: u32) -> bool {
        if !self.is_current() {
            return false;
        }
        let keys = self.app.state::<crate::keys::Forwarded>();
        // An app searches and zooms with Chromium's own keys.
        let Some(combo) =
            crate::keys::pressed(key).filter(|combo| keys.has(combo) && !keys.is_tool(combo))
        else {
            return false;
        };
        let shortcut = json!({ "id": self.id, "combo": combo });
        let _ = self.app.emit_to(UI_WEBVIEW, "apps:shortcut", shortcut);
        true
    }
    fn crashed(&self) {
        self.course.ends();
        self.update(|p| {
            p.state.loading = false;
            p.state.error = Some(crashed());
        });
    }
    /// A page that closes itself leaves nothing to show. Opening the app loads it again.
    fn wants_to_close(&self) {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        std::thread::spawn(move || {
            let apps = app.state::<SideApps>();
            let _gate = lock(&apps.gate);
            if is_current(&app, &id, instance) {
                destroy(&app, &id);
            }
        });
    }
    fn request(&self, asked: &PageRequest) -> PageAnswer {
        mist::request(&self.app, &self.id, asked)
    }
    fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
        Some(RightClick::new(Arc::new(Click {
            app: self.app.clone(),
            id: self.id.clone(),
            instance: self.instance,
        })))
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(crate::downloads::handler(&self.app, &label(&self.id)))
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        Some(crate::site::permissions(&self.app, move |kind, origin| {
            if is_current(&app, &id, instance) {
                rule(&app, &id, kind, origin)
            } else {
                Rule::Say(false)
            }
        }))
    }
}

struct Click {
    app: AppHandle,
    id: String,
    instance: u64,
}

impl Clicked for Click {
    fn app(&self) -> &AppHandle {
        &self.app
    }
    fn place(&self) -> Option<Place> {
        // In a window of its own there is no interface to draw the menu.
        let shown =
            is_current(&self.app, &self.id, self.instance) && !state_of(&self.app, &self.id).popped;
        shown.then(|| Place {
            ui: None,
            page: Some(self.id.clone()),
        })
    }
    fn open(&self, url: String) {
        if let Ok(url) = web_url(&url) {
            let link = json!({ "id": self.id, "url": url.as_str() });
            let _ = self.app.emit_to(UI_WEBVIEW, "apps:link", link);
        }
    }
}

/// Has an app's page followed from before it exists.
pub(super) fn prepare(
    builder: WebviewBuilder,
    app: &AppHandle,
    id: &str,
    instance: u64,
    muted: bool,
) -> WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .allow_chrome_commands([ChromeCommandGroup::Document])
        .devtools(cfg!(debug_assertions))
        .page_client(Arc::new(Side {
            app: app.clone(),
            id: id.to_owned(),
            instance,
            muted,
            course: Course::default(),
        }))
}

/// Nothing is left to do: it went to its address by itself.
pub(super) fn begin(_: &Webview, _: &AppHandle, _: &str, _: u64, _: bool, _: Url) -> Result<()> {
    Ok(())
}

pub(super) fn sign_in(
    _: &AppHandle,
    _: &Url,
    _: engine::NewWindow,
) -> NewWindowResponse<engine::Engine> {
    NewWindowResponse::Allow
}

/// Not here yet: the interface then shows the address, which opens in a tab.
pub(crate) fn sign_in_page(
    _: &AppHandle,
    _: &tauri::Window<engine::Engine>,
    _: Url,
    _: &str,
    _: impl Fn() + Send + 'static,
) -> Option<String> {
    None
}

/// The window for signing in is Chromium's own. It shows where it is, keeps its opener and
/// closes when the page asks to. Pages in it open nothing else.
struct SignIn {
    app: AppHandle,
    id: String,
}

impl PageClient for SignIn {
    fn may_open(&self, url: &Url) -> bool {
        url.as_str() == "about:blank" || web_url(url.as_str()).is_ok()
    }
    fn created(&self, browser: &cef::Browser) {
        frames::follow(browser, |_, _, _, _| {});
    }
    fn closed(&self, browser: &cef::Browser) {
        frames::forget(browser);
        mist::closed(browser);
        crate::site::left(browser);
        crate::shield::forget_in(&self.app, &self.id);
        crate::downloads::lost(&self.app, &self.id);
    }
    fn before_page(&self, browser: &cef::Browser, url: &str) {
        crate::site::left(browser);
        mist::before_page(&self.app, &self.id, browser, url);
    }
    fn before_frame(&self, browser: &cef::Browser, url: &str) {
        mist::before_frame(&self.app, &self.id, browser, url);
    }
    fn request(&self, asked: &PageRequest) -> PageAnswer {
        mist::request(&self.app, &self.id, asked)
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(crate::downloads::handler(&self.app, &self.id))
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        Some(crate::site::permissions(&self.app, |_, _| Rule::Chromium))
    }
}
