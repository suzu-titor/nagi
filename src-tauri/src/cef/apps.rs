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
use tauri::Manager;
use tauri_runtime_cef::{
    cef::{self, *},
    ChromeCommandGroup, PageAnswer, PageClient, PagePopup, PageRequest, RuntimeStyle,
    WebviewBuilderCefExt, WebviewWindowBuilderCefExt,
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

/// Tells the page that the person chose its notice, so the site hears the click.
pub(super) fn clicked(app: &AppHandle, id: &str) -> Result<()> {
    let Some(page) = app.get_webview(&label(id)) else {
        return Ok(());
    };
    view::run(&page, |browser| {
        view::script(
            browser,
            "window.__nagiNoticeClick && window.__nagiNoticeClick()",
        );
    })?;
    Ok(())
}
pub(super) fn forget(_: &AppHandle, _: &str) {}

/// The page's own Notification is replaced so Nagi can show it and hear the click.
/// A request to this host never leaves the computer: `request` answers it.
const NOTICE: &str = r#"(() => {
  if (window.__nagiNotice) return;
  window.__nagiNotice = true;
  const Orig = window.Notification;
  if (!Orig) return;
  let last = null;
  function Notice(title, options) {
    const body = (options && options.body) || "";
    last = this;
    this.title = title;
    this.close = () => {};
    this.addEventListener = () => {};
    const ask = "https://nagi-notice.invalid/show?title=" + encodeURIComponent(String(title))
      + "&body=" + encodeURIComponent(String(body));
    fetch(ask).catch(() => {});
  }
  Notice.permission = Orig.permission;
  Notice.requestPermission = Orig.requestPermission.bind(Orig);
  Notice.maxActions = Orig.maxActions;
  window.Notification = Notice;
  window.__nagiNoticeClick = () => {
    if (last && typeof last.onclick === "function") last.onclick();
  };
})()"#;

fn heard_notice(app: &AppHandle, id: &str, url: &str) {
    let Ok(parsed) = url::Url::parse(url) else {
        return;
    };
    let mut title = String::new();
    let mut text = String::new();
    for (key, value) in parsed.query_pairs() {
        if key == "title" {
            title = value.chars().take(120).collect();
        }
        if key == "body" {
            text = value.chars().take(200).collect();
        }
    }
    let allowed = lock(&app.state::<SideApps>().entries)
        .get(id)
        .is_some_and(|e| e.notify);
    if !allowed {
        return;
    }
    let _ = app.emit_to(
        UI_WEBVIEW,
        "apps:notification",
        json!({ "id": id, "title": title, "body": text }),
    );
}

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
        view::script(browser, NOTICE);
    }
    fn arrived(&self, browser: &cef::Browser, url: &str) {
        if web_url(url).is_err() {
            return;
        }
        view::whiten(browser);
        self.course.arrives();
        sound::arrived(browser);
        view::script(browser, NOTICE);
        if self.course.is_first() {
            view::tell(browser, "", "Page.resetNavigationHistory", json!({}));
        }
    }
    fn closed(&self, browser: &cef::Browser) {
        frames::forget(browser);
        sound::closed(browser);
        if self.is_current() {
            crate::downloads::lost(&self.app, &label(&self.id));
        }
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
        Some(SignIn::popup_for(&self.app))
    }
    fn key_down(&self, key: u32, scan: u32) -> bool {
        let key = crate::keys::by_place(key, scan);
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
        if asked.url.starts_with("https://nagi-notice.invalid/") {
            heard_notice(&self.app, &self.id, &asked.url);
            return PageAnswer::Refuse;
        }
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
        .devtools(true)
        .initialization_script(NOTICE)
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

/// The assistant's sign-in window shares the pages' profile, never the interface's privileges.
pub(crate) fn sign_in_page(
    app: &AppHandle,
    over: &tauri::Window,
    url: Url,
    title: &str,
    closed: impl Fn() + Send + 'static,
) -> Option<String> {
    const SIZE: (f64, f64) = (520.0, 700.0);
    let client = SignIn::new(app, true);
    let label = client.id.clone();
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::External(url))
            .data_directory(engine::profile(&app.state::<Store>().1, "pages"))
            .browser_extensions_enabled(true)
            .browser_runtime_style(RuntimeStyle::Chrome)
            .page_client(Arc::new(client))
            .inner_size(SIZE.0, SIZE.1)
            .min_inner_size(360.0, 400.0)
            .title(format!("Sign in to {title}"))
            .on_navigation(|url| url.as_str() == "about:blank" || web_url(url.as_str()).is_ok())
            .on_new_window(|url, _| {
                if url.as_str() == "about:blank" || web_url(url.as_str()).is_ok() {
                    NewWindowResponse::Allow
                } else {
                    NewWindowResponse::Deny
                }
            });
    let place = over.scale_factor().ok().zip(over.outer_position().ok());
    if let Some(((scale, at), size)) = place.zip(over.outer_size().ok()) {
        let (at, size) = (at.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        let x = at.x + (size.width - SIZE.0) / 2.0;
        let y = at.y + ((size.height - SIZE.1) / 2.0).max(0.0);
        builder = builder.position(x, y);
    }
    if let Ok(owner) = over.hwnd() {
        builder = builder.owner_raw(owner);
    }
    let window = builder.build().ok()?;
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            closed();
        }
    });
    Some(label)
}

/// Only the assistant's own window may open a further sign-in page. Chromium keeps its opener.
struct SignIn {
    app: AppHandle,
    id: String,
    assistant: bool,
}

impl SignIn {
    fn new(app: &AppHandle, assistant: bool) -> Self {
        let n = app.state::<SideApps>().next.fetch_add(1, Ordering::Relaxed);
        Self {
            app: app.clone(),
            id: format!("signin-{n}"),
            assistant,
        }
    }

    fn popup_for(app: &AppHandle) -> Arc<dyn PageClient> {
        Arc::new(Self::new(app, false))
    }
}

impl PageClient for SignIn {
    fn popup(&self, _: &PagePopup) -> bool {
        !self.assistant
    }
    fn popup_client(&self) -> Option<Arc<dyn PageClient>> {
        self.assistant.then(|| Self::popup_for(&self.app))
    }
    fn wants_to_close(&self) {
        if self.assistant {
            let (app, id) = (self.app.clone(), self.id.clone());
            std::thread::spawn(move || {
                if let Some(window) = app.get_webview_window(&id) {
                    let _ = window.destroy();
                }
            });
        }
    }
    fn may_open(&self, url: &Url) -> bool {
        url.as_str() == "about:blank" || web_url(url.as_str()).is_ok()
    }
    fn created(&self, browser: &cef::Browser) {
        frames::follow(browser, |_, _, _, _| {});
        settle_profile(browser, &self.app);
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
