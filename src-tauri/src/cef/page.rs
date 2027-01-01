//! Tabs on Chromium. Same duties as `browser/native.rs` has for WebView2. What Chromium tells
//! comes on its own thread, which is also the window's, so nothing here waits.
// Named here because CEF has its own `Browser` and `Value`.
use super::{
    page::*,
    tools::{heard_zoom, note_zoom, zoom_for},
    Browser,
};
use super::{Value, *};
use crate::cef::{
    course::{crashed, Course, End},
    frames, icon, mist, view,
};
use crate::{
    menu::{Clicked, Own, Place, RightClick},
    site::Rule,
};
use std::{os::raw::c_int, sync::Arc};
use tauri::Emitter;
use tauri_runtime_cef::{
    cef::{self, *},
    ChromeCommandGroup, PageAnswer, PageClient, PagePopup, PageRequest, RuntimeStyle,
    WebviewBuilderCefExt,
};

/// Chromium's number for a certificate that whoever gave it out has taken back.
const REVOKED: i32 = -206;
/// The step between Chromium's zoom levels.
const STEP: f64 = 1.2;

pub(super) enum Action {
    Back,
    Forward,
    Stop,
    Resume,
    /// Lets a hidden page answer. Its window stays hidden, so nothing is drawn.
    Peek,
    EndPeek,
}

pub(super) fn action(w: &Webview, action: Action) -> Result<()> {
    view::run(w, move |browser| match action {
        Action::Back => browser.go_back(),
        Action::Forward => browser.go_forward(),
        Action::Stop => browser.stop_load(),
        Action::Resume | Action::Peek => view::freeze(browser, false, |_| {}),
        // The idle check puts it back to sleep.
        Action::EndPeek => {}
    })
}

pub(super) fn call_cdp(
    w: &Webview,
    method: &str,
    params: &Value,
    deadline: Instant,
    max_bytes: usize,
) -> Result<Value> {
    view::call(w, method, params, deadline, max_bytes)
}

pub(super) fn in_documents(
    w: &Webview,
    _id: &str,
    _instance: u64,
    js: String,
    only: Option<usize>,
    timeout: Duration,
) -> Result<Vec<(usize, String)>> {
    let (tx, rx) = mpsc::channel();
    let end = Instant::now() + timeout;
    view::run(w, move |browser| frames::media(browser, &js, only, tx))?;
    let next = || {
        rx.recv_timeout(end.saturating_duration_since(Instant::now()))
            .ok()
    };
    Ok(std::iter::from_fn(next).collect())
}

pub(super) fn pressed(w: &Webview, js: &str, timeout: Duration) -> Result<()> {
    let params = json!({ "expression": js, "userGesture": true, "timeout": 500 });
    call_cdp(
        w,
        "Runtime.evaluate",
        &params,
        Instant::now() + timeout,
        64 * 1024,
    )
    .map(drop)
}

/// Returns whether the sound the page makes could be reached.
pub(super) fn set_sound(w: &Webview, t: &Tab, instance: u64) -> Result<bool> {
    let level = (t.volume, t.muted);
    let (tx, rx) = mpsc::channel();
    view::run(w, move |browser| sound::set(browser, instance, level, tx))?;
    // Ends when every document has answered, or has been waited for long enough.
    let end = Instant::now() + Duration::from_millis(800);
    while let Ok(heard) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
        if heard {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Every page shares one profile, and this is the profile's.
pub(crate) fn scheme(browser: &cef::Browser, dark: bool) {
    if let Some(context) = browser.host().and_then(|h| h.request_context()) {
        let variant = if dark {
            ColorVariant::DARK
        } else {
            ColorVariant::LIGHT
        };
        // Each time it is set, all pages that are open lose their white.
        if context.chrome_color_scheme_mode() != variant {
            context.set_chrome_color_scheme(variant, 0);
        }
    }
}

pub(super) fn set_dark(w: &Webview, dark: bool) -> Result<()> {
    view::run(w, move |browser| scheme(browser, dark))?;
    for (label, page) in w.app_handle().webviews() {
        if label.starts_with("tab-") || label.starts_with("app-") {
            let _ = tauri_runtime_cef::WebviewCefExt::with_cef_webview(&page, |page| {
                view::whiten(&page.browser())
            });
        }
    }
    Ok(())
}

pub(super) fn zoom_now(browser: &cef::Browser) -> f64 {
    STEP.powf(browser.host().map_or(0., |host| host.zoom_level()))
}

/// The person's own size, for a site that has not been given another.
pub(super) fn usual_zoom(browser: &cef::Browser, usual: f64) {
    if browser.host().is_some_and(|host| host.zoom_level() == 0.) {
        zoom(browser, usual);
    }
}

/// Chromium's own bar for finding words on a page, for pages that have no field of Nagi's.
pub(super) fn open_find(w: &Webview) -> Result<()> {
    w.set_focus()?;
    view::run(w, |browser| chrome_does(browser, c"IDC_FIND"))
}

/// Something Chrome itself offers for a page, by its own name for it.
fn chrome_does(browser: &cef::Browser, command: &std::ffi::CStr) {
    if let Some(host) = browser.host() {
        let command = unsafe { sys::cef_id_for_command_id_name(command.as_ptr()) };
        host.execute_chrome_command(command, WindowOpenDisposition::CURRENT_TAB);
    }
}

/// Whether Chromium says when the page loads and paints.
fn lifecycle(browser: &cef::Browser, on: bool) {
    let what = json!({ "enabled": on });
    view::tell(browser, "", "Page.setLifecycleEventsEnabled", what);
}

pub(super) fn zoom(browser: &cef::Browser, factor: f64) {
    if let Some(host) = browser.host() {
        host.set_zoom_level(factor.ln() / STEP.ln());
    }
}

pub(super) fn set_zoom(w: &Webview, factor: f64) -> Result<()> {
    view::run(w, move |browser| zoom(browser, factor))
}

pub(super) fn set_memory_low_view(w: &Webview, low: bool) -> Result<()> {
    view::run(w, move |browser| {
        if low {
            view::use_less(browser);
        }
    })
}

/// Opens one of the browser's own windows about a page.
pub(super) fn tool(w: &Webview, tool: trail::Tool) -> Result<()> {
    let command = match tool {
        trail::Tool::Print => c"IDC_PRINT",
        trail::Tool::Save => c"IDC_SAVE_PAGE",
        trail::Tool::Inspect => c"IDC_DEV_TOOLS",
    };
    view::run(w, |browser| chrome_does(browser, command))
}

pub(crate) fn snapshot(w: &Webview) -> Result<Option<String>> {
    let (tx, rx) = mpsc::channel();
    view::run(w, move |browser| {
        view::picture(browser, "jpeg", move |picture| {
            let _ = tx.send(picture);
        });
    })?;
    Ok(rx.recv_timeout(Duration::from_millis(650)).ok().flatten())
}

pub(super) fn mute(w: &Webview, muted: bool) -> Result<()> {
    view::run(w, move |browser| view::mute(browser, muted))
}

pub(super) fn suspend(
    w: &Webview,
    app: AppHandle,
    id: String,
    instance: u64,
    generation: u64,
    save_memory: bool,
) -> Result<()> {
    let (cancel_app, cancel_id) = (app.clone(), id.clone());
    let started = view::run(w, move |browser| {
        // A closed tab is muted at the host, even if its media still plays.
        let left = app
            .state::<Browser>()
            .pages()
            .get(&id)
            .is_some_and(|p| p.left);
        if !left && sound::audible(browser) {
            complete_suspend(&app, &id, instance, generation, false);
            return;
        }
        if save_memory {
            view::use_less(browser);
        }
        let again = browser.clone();
        view::freeze(browser, true, move |frozen| {
            let (action, _) = complete_suspend(&app, &id, instance, generation, frozen);
            if action == SuspendAction::ResumeNeeded {
                view::freeze(&again, false, |_| {});
            }
        });
    });
    if started.is_err() {
        complete_suspend(&cancel_app, &cancel_id, instance, generation, false);
    }
    started
}

/// What each tab searches for, for the steps to the next and the one before.
static SOUGHT: std::sync::LazyLock<Mutex<HashMap<i32, (String, bool)>>> =
    std::sync::LazyLock::new(Mutex::default);

fn sought() -> MutexGuard<'static, HashMap<i32, (String, bool)>> {
    SOUGHT.lock().unwrap_or_else(|e| e.into_inner())
}

fn seek(browser: &cef::Browser, text: &str, match_case: bool, back: bool) {
    if let Some(host) = browser.host() {
        let text = CefString::from(text);
        let flag = c_int::from;
        // Without the last, it would count the matches and go to none of them.
        host.find(Some(&text), flag(!back), flag(match_case), 1);
    }
}

pub(super) fn find(
    w: &Webview,
    _app: &AppHandle,
    _id: &str,
    text: String,
    match_case: bool,
) -> Result<()> {
    view::run(w, move |browser| {
        // Chromium goes on from the last match unless it is told that this is a new search.
        if let Some(host) = browser.host() {
            host.stop_finding(1);
        }
        seek(browser, &text, match_case, false);
        sought().insert(browser.identifier(), (text, match_case));
    })
}

pub(super) fn find_next(w: &Webview, back: bool) -> Result<()> {
    view::run(w, move |browser| {
        let last = sought().get(&browser.identifier()).cloned();
        if let Some((text, match_case)) = last {
            seek(browser, &text, match_case, back);
        }
    })
}

pub(super) fn end_find(w: &Webview) -> Result<()> {
    view::run(w, |browser| {
        sought().remove(&browser.identifier());
        if let Some(host) = browser.host() {
            host.stop_finding(1);
        }
    })
}

/// CEF 158's Find() counts the match and leaves the page where it is, so the next one stays
/// out of sight. The match rectangle is in the page's own pixels: bring that place into view.
fn show_match(browser: &cef::Browser, selection: Option<&cef::Rect>) {
    const SHOW: &str = r#"(() => {
      const sel = getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      const node = sel.getRangeAt(0).startContainer;
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      el?.scrollIntoView({ block: "center", inline: "nearest" });
    })()"#;
    view::script(browser, SHOW);
    if let Some(rect) = selection.filter(|rect| rect.height > 0 || rect.width > 0) {
        let js = format!(
            "(() => {{ const top = {}; if (top < 8 || top > innerHeight - 48) scrollBy(0, top - innerHeight / 2); }})()",
            rect.y
        );
        view::script(browser, &js);
    }
}

wrap_find_handler! {
    struct Found {
        app: AppHandle,
        id: String,
    }

    impl FindHandler {
        fn on_find_result(
            &self,
            browser: Option<&mut cef::Browser>,
            _identifier: c_int,
            count: c_int,
            selection: Option<&cef::Rect>,
            at: c_int,
            _last: c_int,
        ) {
            let found = json!({ "tabId": self.id, "count": count.max(0), "at": at.max(0) });
            tell_about(&self.app, &self.id, "browser:find", found);
            if count > 0 && at > 0 {
                if let Some(browser) = browser {
                    show_match(browser, selection);
                }
            }
        }
    }
}

/// Reports that the size of the page changed, which it also does when the person turns the
/// wheel with Ctrl held. The size itself is asked of the browser.
const ZOOM_TRACKER: &str = r#"(() => {
  if (window !== window.top) return;
  let ratio = devicePixelRatio;
  addEventListener('resize', () => {
    if (devicePixelRatio === ratio) return;
    ratio = devicePixelRatio;
    if (typeof __nagiScroll === 'function') __nagiScroll('"zoom"');
  }, { passive: true });
})()"#;

struct Page {
    app: AppHandle,
    id: String,
    instance: u64,
    sound: (i64, bool),
    course: Arc<Course>,
}

impl Page {
    fn update(&self, f: impl FnOnce(&mut Runtime)) {
        update_instance(&self.app, &self.id, self.instance, f)
    }
    fn is_current(&self) -> bool {
        is_current(&self.app, &self.id, self.instance)
    }
    fn act(&self, action: &'static str) -> Arc<dyn Fn() + Send + Sync> {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        Arc::new(move || {
            if is_current(&app, &id, instance) {
                let chosen = json!({ "tabId": id, "action": action });
                tell_about(&app, &id, "browser:action", chosen);
            }
        })
    }
    fn keep(&self) -> Arc<dyn Fn() + Send + Sync> {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        Arc::new(move || {
            let (app, id) = (app.clone(), id.clone());
            std::thread::spawn(move || {
                if !is_current(&app, &id, instance) {
                    return;
                }
                if let Ok(Some(value)) = browser_capture_selection(app.clone(), id.clone()) {
                    tell_about(&app, &id, "browser:capture", value);
                }
            });
        })
    }
    fn history(&self, browser: &cef::Browser) {
        let (back, forward) = (browser.can_go_back() != 0, browser.can_go_forward() != 0);
        self.update(|p| (p.can_go_back, p.can_go_forward) = (back, forward));
    }
    /// The view's own empty page came first. Drops it, so that "back" does not lead there.
    fn drop_empty_page(&self, browser: &cef::Browser) {
        if !self.course.is_first() {
            return;
        }
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        let now = browser.clone();
        let method = "Page.resetNavigationHistory";
        view::ask(browser, "", method, json!({}), move |_| {
            let back = now.can_go_back() != 0;
            update_instance(&app, &id, instance, |p| p.can_go_back = back);
        });
    }
    /// Notes whether the page is a PDF. The browser says so, not the page.
    fn note_kind(&self, browser: &cef::Browser) {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        view::ask(browser, "", "Page.getFrameTree", json!({}), move |raw| {
            let tree = view::read(raw).unwrap_or_default();
            let pdf = tree.pointer("/frameTree/frame/mimeType") == Some(&json!("application/pdf"));
            update_instance(&app, &id, instance, |p| p.pdf = pdf);
        });
    }
    fn loaded(&self, browser: &cef::Browser) {
        let mut scroll = 0.;
        self.update(|p| {
            p.loading = false;
            p.error = None;
            // One without anything to see, or a PDF, never says that it has painted.
            p.drawn = true;
            scroll = std::mem::take(&mut p.restore);
            p.returning = (scroll > 0.).then(|| Instant::now() + RETURNING);
        });
        self.note_kind(browser);
        record_history_visit(&self.app, &self.id, self.instance);
        if scroll > 0. {
            view::script(browser, &return_to(scroll));
        }
    }
}

impl PageClient for Page {
    fn created(&self, browser: &cef::Browser) {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        let course = self.course.clone();
        frames::follow(browser, move |browser, session, event, params| {
            if event == "Page.lifecycleEvent" {
                // Said once. The empty page that every view opens with has nothing to paint.
                if session.is_empty() && params["name"] == "firstPaint" {
                    update_instance(&app, &id, instance, |p| p.drawn = true);
                    lifecycle(browser, false);
                }
                return;
            }
            if event != "Runtime.bindingCalled" {
                return sound::heard(browser, session, event, params);
            }
            if session.is_empty() && params["payload"] == "\"zoom\"" {
                if course.is_sized() {
                    heard_zoom(&app, &id, instance, zoom_now(browser));
                }
            } else if session.is_empty() {
                heard_scroll(&app, &id, instance, params);
            }
        });
        lifecycle(browser, true);
        settle_profile(browser, &self.app);
        let (app, id) = (self.app.clone(), self.id.clone());
        sound::watch(&self.app, browser, move |audible| {
            update_instance(&app, &id, instance, |p| p.audible = audible && !p.left);
        });
        frames::add(browser, "media", media::MEDIA_JS.to_owned());
        sound::prepare(browser, instance, self.sound.0, self.sound.1);
        let binding = json!({ "name": SCROLL_BINDING, "executionContextName": SCROLL_WORLD });
        view::tell(browser, "", "Runtime.addBinding", binding);
        for source in [SCROLL_TRACKER, ZOOM_TRACKER] {
            let script = json!({ "source": source, "worldName": SCROLL_WORLD });
            let method = "Page.addScriptToEvaluateOnNewDocument";
            view::tell(browser, "", method, script);
        }
    }
    fn closed(&self, browser: &cef::Browser) {
        frames::forget(browser);
        sound::closed(browser);
        if self.is_current() {
            crate::downloads::lost(&self.app, &format!("tab-{}", self.id));
        }
        mist::closed(browser);
        crate::site::left(browser);
        sought().remove(&browser.identifier());
    }
    fn before_page(&self, browser: &cef::Browser, url: &str) {
        let Ok(next) = web_url(url) else { return };
        crate::site::cancel_prompts_for_tab(&self.app, &self.id);
        crate::site::left(browser);
        self.course.begins();
        self.update(|p| {
            p.loading = true;
            p.warning = false;
            p.error = None;
            p.last_history_url = None;
            p.navigation = p.navigation.wrapping_add(1);
            if !same_origin(&p.url, next.as_str()) {
                p.favicon = None;
                p.favicon_gen = p.favicon_gen.wrapping_add(1);
            }
        });
        mist::before_page(&self.app, &self.id, browser, url);
    }
    fn before_frame(&self, browser: &cef::Browser, url: &str) {
        mist::before_frame(&self.app, &self.id, browser, url);
    }
    fn arrived(&self, browser: &cef::Browser, url: &str) {
        if web_url(url).is_err() || !self.is_current() {
            return;
        }
        view::whiten(browser);
        self.course.arrives();
        self.drop_empty_page(browser);
        sound::arrived(browser);
        let factor = zoom_for(&self.app, url);
        note_zoom(&self.app, &self.id, self.instance, factor);
        zoom(browser, factor);
    }
    fn load_failed(&self, code: i32, url: &str) {
        // An error answer with no body is still that page. Chromium reports it as a failed load.
        if code == -379 {
            if let Ok(url) = web_url(url) {
                self.course.arrives();
                self.update(|p| p.url = url.into());
            }
            return;
        }
        if let (true, Ok(url)) = (self.course.fails(code), web_url(url)) {
            // Chromium tells of an address only where a page arrives.
            self.update(|p| p.url = url.into());
        }
    }
    fn loading(&self, browser: &cef::Browser, loading: bool, _back: bool, _forward: bool) {
        self.history(browser);
        if loading {
            return;
        }
        // Chrome's theme can come to a new view after its page.
        view::whiten(browser);
        match self.course.ends() {
            Some(End::Loaded) => self.loaded(browser),
            Some(End::Stayed) => self.update(|p| p.loading = false),
            Some(End::Failed(error)) => {
                self.drop_empty_page(browser);
                self.update(|p| {
                    p.loading = false;
                    p.error = Some(error);
                });
            }
            None => {}
        }
    }
    fn address(&self, browser: &cef::Browser, url: &str) {
        let Ok(url) = web_url(url) else { return };
        let mut moved = false;
        self.update(|p| {
            p.navigation = p.navigation.wrapping_add(1);
            let next: String = url.into();
            // Within the page itself, which loads nothing.
            moved = !p.loading && p.url != next;
            p.url = next;
        });
        self.history(browser);
        if moved {
            record_history_visit(&self.app, &self.id, self.instance);
        }
    }
    fn favicon(&self, browser: &cef::Browser, urls: Vec<String>) {
        let Some(generation) = begin_favicon(&self.app, &self.id, self.instance) else {
            return;
        };
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        icon::get(browser, &urls, move |icon| {
            update_favicon(&app, &id, instance, generation, icon);
        });
    }
    fn fullscreen(&self, on: bool) {
        crate::frame::page_fills(&self.app, &self.id, on);
    }
    fn popup(&self, asked: &PagePopup) -> bool {
        if self.is_current() {
            if let Ok(url) = web_url(&asked.url) {
                let page = Some(asked.page.clone());
                let (user, behind) = (asked.user_gesture, asked.behind);
                asks_for_window(&self.app, &self.id, url, page, user, behind);
            } else {
                self.outside(asked);
            }
        }
        true
    }
    fn key_down(&self, key: u32, scan: u32) -> bool {
        let key = crate::keys::by_place(key, scan);
        self.is_current() && key_taken(&self.app, &self.id, key)
    }
    fn focused(&self) {
        let _ = self.app.emit_to(crate::UI_WEBVIEW, "apps:page-focused", ());
    }
    fn crashed(&self) {
        self.course.ends();
        self.update(|p| {
            p.loading = false;
            p.error = Some(crashed());
        });
    }
    fn hangs(&self) {
        if self.is_current() {
            let tab = json!({ "tabId": self.id });
            tell_about(&self.app, &self.id, "browser:hangs", tab);
        }
    }
    fn outside(&self, asked: &PagePopup) {
        if self.is_current() {
            let (link, from) = (asked.url.clone(), &asked.page);
            outside::asked(&self.app, &self.id, link, from, asked.user_gesture);
        }
    }
    fn trusts(&self, code: i32, url: &str) -> bool {
        code != REVOKED && trust::went_on(url)
    }
    fn wants_to_close(&self) {
        // A page the person opened by going there must not close the tab under them.
        if self.is_current() && self.course.may_close() {
            let tab = json!({ "tabId": self.id });
            tell_about(&self.app, &self.id, "browser:close", tab);
        }
    }
    fn request(&self, asked: &PageRequest) -> PageAnswer {
        mist::request(&self.app, &self.id, asked)
    }
    fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
        let page = Self {
            app: self.app.clone(),
            id: self.id.clone(),
            course: Arc::default(),
            ..*self
        };
        Some(RightClick::new(Arc::new(page)))
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(crate::downloads::handler(
            &self.app,
            &format!("tab-{}", self.id),
        ))
    }
    fn find_handler(&self) -> Option<FindHandler> {
        Some(Found::new(self.app.clone(), self.id.clone()))
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        let (app, id, instance) = (self.app.clone(), self.id.clone(), self.instance);
        Some(crate::site::permissions(&self.app, move |_, _| {
            if is_current(&app, &id, instance) {
                Rule::Ask(id.clone())
            } else {
                Rule::Say(false)
            }
        }))
    }
}

impl Clicked for Page {
    fn app(&self) -> &AppHandle {
        &self.app
    }
    fn place(&self) -> Option<Place> {
        self.is_current().then(|| Place {
            ui: None,
            page: Some(self.id.clone()),
        })
    }
    fn own(&self, selected: bool) -> Vec<Own> {
        let row = |label, act| Own { label, act };
        if is_warning(&self.app, &self.id) {
            Vec::new()
        } else if selected {
            vec![
                row("Keep in Notebook", self.keep()),
                row("Ask Nagi about this", self.act("ask")),
                row("Explain this", self.act("explain")),
            ]
        } else {
            vec![
                row("Ask about this page", self.act("ask")),
                row("Summarize this page", self.act("summarize")),
            ]
        }
    }
    fn open(&self, url: String) {
        if let Ok(url) = web_url(&url) {
            asks_for_window(&self.app, &self.id, url, None, true, true);
        }
    }
}

/// What the first page of a run sets for the profile that all of them share.
pub(crate) fn settle_profile(browser: &cef::Browser, app: &AppHandle) {
    scheme(browser, is_dark(app));
    crate::passwords::offer(browser, app);
    if app.state::<Browser>().claim_profile_init() {
        let prefs = app.try_state::<crate::prefs::PrefsState>();
        let tracking = prefs.map(|p| p.get().privacy.tracking).unwrap_or_default();
        crate::site::apply_tracking_on_core(browser, tracking);
        // Nagi keeps the history itself, where the person can see it and delete from it.
        view::prefer(browser, "history.saving_disabled", true.into());
        crate::passwords::apply(browser, app);
        // A password manager may open a page of its own, such as its welcome.
        let app = app.clone();
        tauri_runtime_cef::on_stray_page(move |url| {
            if let Ok(url) = web_url(url) {
                let url = json!({ "url": url.as_str() });
                let _ = app.emit_to(crate::UI_WEBVIEW, "app:open-url", url);
            }
        });
    }
}

/// Has a tab's page followed from before it exists.
pub(super) fn prepare(
    builder: WebviewBuilder,
    app: &AppHandle,
    t: &Tab,
    instance: u64,
) -> WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .allow_chrome_commands([ChromeCommandGroup::Document])
        .devtools(true)
        .page_client(Arc::new(Page {
            app: app.clone(),
            id: t.id.clone(),
            instance,
            sound: (t.volume, t.muted),
            course: Arc::default(),
        }))
}

/// Nothing is left to do: it went to its address by itself.
pub(super) fn begin(_: &Webview, _: &AppHandle, _: &Tab, _: u64, _: Url) -> Result<()> {
    Ok(())
}

/// A view without a page, for when something is asked of the profile and no page is open.
struct Host(AppHandle);
impl PageClient for Host {
    fn created(&self, browser: &cef::Browser) {
        frames::follow(browser, |_, _, _, _| {});
        settle_profile(browser, &self.0);
    }
    fn closed(&self, browser: &cef::Browser) {
        frames::forget(browser);
    }
}

pub(super) fn prepare_profile_host(builder: WebviewBuilder, app: &AppHandle) -> WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .page_client(Arc::new(Host(app.clone())))
}

pub(super) fn install_profile_host(_: &Webview, _: &AppHandle) -> Result<()> {
    Ok(())
}

pub(super) fn with_core(
    w: &Webview,
    f: impl FnOnce(&cef::Browser) -> crate::engine::Done + Send + 'static,
) -> Result<()> {
    view::run(w, f)?.map_err(|_| failed())
}

/// What became of an address that a research opened.
pub(super) enum Arrived {
    Yes,
    /// The page went on to another one before it was there.
    Elsewhere,
    No,
}

/// A page nobody sees: it asks nothing, saves nothing and makes no sound.
struct Visitor {
    app: AppHandle,
    id: String,
    arrived: Mutex<mpsc::Sender<Arrived>>,
    course: Course,
}
impl PageClient for Visitor {
    fn created(&self, browser: &cef::Browser) {
        frames::follow(browser, |_, _, _, _| {});
        view::mute(browser, true);
    }
    fn closed(&self, browser: &cef::Browser) {
        frames::forget(browser);
        mist::closed(browser);
    }
    fn before_page(&self, browser: &cef::Browser, url: &str) {
        if web_url(url).is_ok() {
            self.course.begins();
            mist::before_page(&self.app, &self.id, browser, url);
        }
    }
    fn before_frame(&self, browser: &cef::Browser, url: &str) {
        mist::before_frame(&self.app, &self.id, browser, url);
    }
    fn arrived(&self, _: &cef::Browser, url: &str) {
        if web_url(url).is_ok() {
            self.course.arrives();
        }
    }
    fn load_failed(&self, code: i32, _url: &str) {
        self.course.fails(code);
    }
    fn loading(&self, _: &cef::Browser, loading: bool, _: bool, _: bool) {
        let end = if loading { None } else { self.course.ends() };
        if let Some(end) = end {
            let arrived = self.arrived.lock().unwrap_or_else(|e| e.into_inner());
            let _ = arrived.send(match end {
                End::Loaded => Arrived::Yes,
                End::Stayed => Arrived::Elsewhere,
                End::Failed(_) => Arrived::No,
            });
        }
    }
    fn request(&self, asked: &PageRequest) -> PageAnswer {
        mist::request(&self.app, &self.id, asked)
    }
    fn download_handler(&self) -> Option<DownloadHandler> {
        Some(crate::cef::refuse::Downloads::new())
    }
    fn jsdialog_handler(&self) -> Option<JsdialogHandler> {
        Some(crate::cef::refuse::Dialogs::new())
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        Some(crate::cef::refuse::Permissions::new())
    }
}

pub(super) fn prepare_lookup(
    builder: WebviewBuilder,
    app: &AppHandle,
    id: &str,
    arrived: &mpsc::Sender<Arrived>,
) -> WebviewBuilder {
    builder
        .browser_runtime_style(RuntimeStyle::Chrome)
        .page_client(Arc::new(Visitor {
            app: app.clone(),
            id: id.to_owned(),
            arrived: Mutex::new(arrived.clone()),
            course: Course::default(),
        }))
}

pub(super) fn begin_lookup(
    _: &Webview,
    _: &AppHandle,
    _: String,
    _: mpsc::Sender<Arrived>,
    _: Url,
) -> Result<()> {
    Ok(())
}
