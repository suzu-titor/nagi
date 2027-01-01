//! The application rail: websites with a page of their own. Each page is a webview labelled
//! `app-*` in the tabs' profile, so one sign-in serves both, and with no capability at all.
mod native;
mod places;

use crate::{
    browser::{self, web_url, Bounds},
    error::{AppError, Result},
    store::Store,
    MAIN_WINDOW, UI_WEBVIEW,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, MutexGuard, Once,
    },
    time::{Duration, Instant},
};
use tauri::{
    webview::{NewWindowFeatures, NewWindowResponse, ScrollBarStyle, WebviewBuilder},
    window::WindowBuilder,
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    Rect, Theme, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window,
    WindowEvent,
};

pub(crate) use native::watch_focus;
pub(crate) use places::note_windows;

/// How long a page whose panel is closed stays awake, and how long it stays at all.
const SLEEP_AFTER: Duration = Duration::from_secs(30);
const CLOSE_AFTER: Duration = Duration::from_secs(300);
/// A first page that has nothing to show by then is shown as it is.
const ARRIVE_WITHIN: Duration = Duration::from_secs(30);
/// How far to the side a page waits until it has something to show. It keeps its full size and
/// counts as seen, so it loads as it would on screen.
const OUT_OF_SIGHT: f64 = 20_000.0;
/// The rail holds no more, and the core does not rely on the interface to say so.
const LIMIT: usize = 24;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    id: String,
    title: String,
    url: String,
    background: bool,
    notify: bool,
    muted: bool,
}

#[derive(Clone)]
struct Entry {
    title: String,
    url: Url,
    background: bool,
    notify: bool,
    muted: bool,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    id: String,
    url: String,
    title: String,
    favicon: Option<String>,
    live: bool,
    asleep: bool,
    loading: bool,
    /// It has had something to show. Before that the panel says it is opening.
    ready: bool,
    can_go_back: bool,
    can_go_forward: bool,
    audible: bool,
    popped: bool,
    error: Option<Value>,
}

struct Page {
    state: AppState,
    instance: u64,
    /// Since when its panel has been closed. None while it is on screen.
    hidden: Option<Instant>,
    /// Counts the times it was woken, so a late answer to "sleep" is undone.
    woken: u64,
    /// Whether the last new window it asked for came from the person.
    by_person: bool,
    /// It fell asleep with something written in it, which closing the page would lose.
    written: bool,
}

impl Page {
    /// A page that falls silent is idle from that moment, not from when its panel closed, so
    /// that the gap between two songs does not end it.
    fn sounds(&mut self, audible: bool) {
        if self.state.audible && !audible && self.hidden.is_some() {
            self.hidden = Some(Instant::now());
        }
        self.state.audible = audible;
    }
}

#[derive(Default)]
pub struct SideApps {
    /// Held by everything that makes, moves or ends a page. Page callbacks never take it.
    gate: Mutex<()>,
    entries: Mutex<HashMap<String, Entry>>,
    pages: Mutex<HashMap<String, Page>>,
    /// Where a closed page was, to open it there again.
    left_at: Mutex<HashMap<String, String>>,
    /// Where the windows were when last written down.
    places: Mutex<HashMap<String, places::Place>>,
    next: AtomicU64,
    watching: Once,
    restoring: Once,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn missing() -> AppError {
    AppError::NotFound("That app is no longer in the rail.".into())
}

fn label(id: &str) -> String {
    format!("app-{id}")
}

fn window_label(id: &str) -> String {
    format!("appwindow-{id}")
}

fn view(app: &AppHandle, id: &str) -> Result<Webview> {
    app.get_webview(&label(id)).ok_or_else(missing)
}

fn check(entry: &AppEntry) -> Result<(String, Entry)> {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-';
    if entry.id.is_empty() || entry.id.len() > 64 || !entry.id.chars().all(plain) {
        return Err(AppError::Invalid("That app has no usable name.".into()));
    }
    Ok((
        entry.id.clone(),
        Entry {
            title: entry.title.chars().take(80).collect(),
            url: web_url(&entry.url)?,
            background: entry.background,
            notify: entry.notify,
            muted: entry.muted,
        },
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rest {
    Awake,
    Sleep,
    Close,
}

/// What becomes of a page. `stays` is one that runs in the background, plays sound or has a
/// window of its own.
fn rest(
    hidden_for: Option<Duration>,
    stays: bool,
    asleep: bool,
    (sleep, close): (Duration, Duration),
) -> Rest {
    match hidden_for {
        Some(time) if !stays && time >= close => Rest::Close,
        Some(time) if !stays && !asleep && time >= sleep => Rest::Sleep,
        _ => Rest::Awake,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Notice {
    /// Notifications are off for this app.
    Drop,
    /// The person is looking at the app already.
    Seen,
    /// Nagi is in front, so it says it quietly itself.
    Inside,
    /// Nagi is not in front: WebView2 shows it through Windows.
    Windows,
}

fn notice(allowed: bool, nagi_in_front: bool, in_view: bool) -> Notice {
    match (allowed, nagi_in_front, in_view) {
        (false, _, _) => Notice::Drop,
        (_, false, _) => Notice::Windows,
        (_, true, true) => Notice::Seen,
        _ => Notice::Inside,
    }
}

/// Whether a new window a page asked for is a small window of its own, as signing in needs,
/// or a link that belongs in a tab.
fn wants_window(url: &Url, sized: bool) -> bool {
    // A blank window is one a script is about to send somewhere, then talk to.
    if sized || url.as_str() == "about:blank" {
        return true;
    }
    let (host, path) = (url.host_str().unwrap_or_default(), url.path());
    matches!(
        host,
        "accounts.google.com"
            | "appleid.apple.com"
            | "login.microsoftonline.com"
            | "login.live.com"
            | "accounts.spotify.com"
            | "auth.openai.com"
            | "oauth.telegram.org"
    ) || (host == "github.com" && path.starts_with("/login"))
        || (host == "discord.com" && path.starts_with("/oauth2"))
}

fn limits() -> (Duration, Duration) {
    // The desktop tests cannot wait five minutes.
    std::env::var("NAGI_APP_SLEEP_SECONDS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|s| (1..=3600).contains(s))
        .map(|s| (Duration::from_secs(s), Duration::from_secs(s * 3)))
        .unwrap_or((SLEEP_AFTER, CLOSE_AFTER))
}

fn tell(app: &AppHandle, state: AppState) {
    let _ = app.emit_to(UI_WEBVIEW, "apps:state", state);
}

fn state_of(app: &AppHandle, id: &str) -> AppState {
    let apps = app.state::<SideApps>();
    let found = lock(&apps.pages).get(id).map(|p| p.state.clone());
    found.unwrap_or_else(|| AppState {
        id: id.to_owned(),
        ..AppState::default()
    })
}

/// Changes a page's state, if it is still the same page, and tells the interface.
fn update(app: &AppHandle, id: &str, instance: u64, change: impl FnOnce(&mut Page)) {
    let apps = app.state::<SideApps>();
    let state = {
        let mut pages = lock(&apps.pages);
        let Some(page) = pages.get_mut(id).filter(|p| p.instance == instance) else {
            return;
        };
        change(page);
        page.state.clone()
    };
    tell(app, state);
}

fn is_current(app: &AppHandle, id: &str, instance: u64) -> bool {
    lock(&app.state::<SideApps>().pages)
        .get(id)
        .is_some_and(|p| p.instance == instance)
}

/// Ends a page and, if it had one, its window. The app stays in the rail.
fn destroy(app: &AppHandle, id: &str) {
    crate::site::cancel_prompts_for_tab(app, id);
    crate::shield::forget_in(app, id);
    native::forget(app, id);
    let had = lock(&app.state::<SideApps>().pages).remove(id);
    crate::frame::drop_corners(app, id);
    if had.as_ref().is_some_and(|page| page.state.popped) {
        places::forget_window(app, id);
    }
    if let Ok(w) = view(app, id) {
        let _ = w.hide();
        let _ = w.close();
        crate::downloads::lost(app, w.label());
    }
    if let Some(window) = app.get_window(&window_label(id)) {
        let _ = window.destroy();
    }
    if had.is_some() {
        tell(app, state_of(app, id));
    }
}

/// Makes the page, hidden. The caller holds the gate.
fn create(app: &AppHandle, id: &str) -> Result<Webview> {
    let apps = app.state::<SideApps>();
    let entry = lock(&apps.entries).get(id).cloned().ok_or_else(missing)?;
    let url = lock(&apps.left_at)
        .remove(id)
        .and_then(|at| web_url(&at).ok())
        .unwrap_or_else(|| entry.url.clone());
    let instance = apps.next.fetch_add(1, Ordering::Relaxed) + 1;
    let (title_app, title_id) = (app.clone(), id.to_owned());
    let (popup_app, popup_id) = (app.clone(), id.to_owned());
    let mut builder = WebviewBuilder::new(
        label(id),
        WebviewUrl::External("about:blank".parse().expect("a fixed address")),
    )
    .data_directory(app.state::<Store>().1.join("pages"))
    .browser_extensions_enabled(true)
    .focused(false)
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .initialization_script(IN_USE)
    .on_navigation(|u| web_url(u.as_str()).is_ok())
    .on_new_window(move |url, features| new_window(&popup_app, &popup_id, instance, url, features))
    .on_document_title_changed(move |_, title| {
        let title: String = title.chars().take(512).collect();
        if let Some(window) = title_app.get_window(&window_label(&title_id)) {
            let _ = window.set_title(&title);
        }
        update(&title_app, &title_id, instance, |p| p.state.title = title);
    });
    if let Some(args) = browser::pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let w = app.get_window(MAIN_WINDOW).ok_or_else(missing)?.add_child(
        builder,
        LogicalPosition::new(-100., -100.),
        LogicalSize::new(1., 1.),
    )?;
    lock(&apps.pages).insert(
        id.to_owned(),
        Page {
            state: AppState {
                id: id.to_owned(),
                url: url.to_string(),
                live: true,
                loading: true,
                ..AppState::default()
            },
            instance,
            hidden: Some(Instant::now()),
            woken: 0,
            by_person: false,
            written: false,
        },
    );
    let ready = w
        .hide()
        .map_err(AppError::from)
        .and_then(|()| native::install(&w, app, id, instance, entry.muted))
        .and_then(|()| {
            #[cfg(windows)]
            crate::shield::webview::prepare(&w, app, id, url.as_str());
            Ok(w.navigate(url)?)
        });
    if let Err(e) = ready {
        lock(&apps.pages).remove(id);
        let _ = w.close();
        return Err(e);
    }
    watch(app);
    tell(app, state_of(app, id));
    await_picture(app, id, instance);
    Ok(w)
}

fn page_or_new(app: &AppHandle, id: &str) -> Result<Webview> {
    if lock(&app.state::<SideApps>().pages).contains_key(id) {
        if let Ok(w) = view(app, id) {
            return Ok(w);
        }
    }
    destroy(app, id);
    create(app, id)
}

/// True once there are words, a picture or a field to look at. Large sites are an empty
/// page for seconds after their markup has arrived.
const HAS_PICTURE: &str = r#"(() => {
  const body = document.body;
  if (!body) return false;
  if (body.innerText.trim()) return true;
  for (const el of body.querySelectorAll('img,svg,canvas,video,input,iframe')) {
    const { width, height } = el.getBoundingClientRect();
    if (width > 16 && height > 16) return true;
  }
  return false;
})()"#;
/// Shows a page as soon as it has something to show, or when it has taken too long.
fn await_picture(app: &AppHandle, id: &str, instance: u64) {
    let (app, id) = (app.clone(), id.to_owned());
    let end = Instant::now() + ARRIVE_WITHIN;
    std::thread::spawn(move || {
        while is_current(&app, &id, instance) && !state_of(&app, &id).ready {
            let limit = Duration::from_millis(1500);
            let drawn = view(&app, &id)
                .and_then(|w| crate::browser::script_with_limit(&w, HAS_PICTURE, limit, 16))
                .is_ok_and(|drawn| drawn == true);
            if drawn || Instant::now() >= end {
                update(&app, &id, instance, |p| p.state.ready = true);
            } else {
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    });
}

/// Where a page goes: its place in the panel, or beside the window until it has something to show.
fn placed(bounds: Bounds, ready: bool) -> Result<Rect> {
    let here = bounds.rect()?;
    if ready {
        return Ok(here);
    }
    Bounds {
        x: bounds.x + OUT_OF_SIGHT,
        ..bounds
    }
    .rect()
}

/// Marks a page as wanted on screen, and undoes any sleep.
fn wake(app: &AppHandle, id: &str, w: &Webview) -> Result<()> {
    if let Some(page) = lock(&app.state::<SideApps>().pages).get_mut(id) {
        page.hidden = None;
        page.woken += 1;
        page.state.asleep = false;
    }
    native::resume(w)
}

/// A page asked for a new window. Signing in gets a real one; a link goes to a tab.
fn new_window(
    app: &AppHandle,
    id: &str,
    instance: u64,
    url: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    let by_person = {
        let apps = app.state::<SideApps>();
        let pages = lock(&apps.pages);
        match pages.get(id).filter(|p| p.instance == instance) {
            Some(page) => (page.by_person, page.state.url.clone()),
            None => return NewWindowResponse::Deny,
        }
    };
    let (by_person, opener) = by_person;
    // The person's rule for this site, as for a tab.
    let rule = crate::site::normalize_origin(&opener)
        .ok()
        .and_then(|origin| crate::site::get_popup_permission(&app.state::<Store>(), &origin).ok())
        .unwrap_or(crate::site::PermissionState::Default);
    let allowed = match rule {
        crate::site::PermissionState::Allow => true,
        crate::site::PermissionState::Deny => false,
        crate::site::PermissionState::Default => by_person,
    };
    if !allowed || (url.as_str() != "about:blank" && web_url(url.as_str()).is_err()) {
        return NewWindowResponse::Deny;
    }
    if !wants_window(&url, features.size().is_some()) {
        let _ = app.emit_to(
            UI_WEBVIEW,
            "apps:link",
            json!({ "id": id, "url": url.as_str() }),
        );
        return NewWindowResponse::Deny;
    }
    match sign_in_window(app, &url, features) {
        Some(window) => NewWindowResponse::Create { window },
        None => NewWindowResponse::Deny,
    }
}

/// A plain window that shows where it is, keeps its opener and has nothing of Nagi in it.
fn sign_in_window(
    app: &AppHandle,
    url: &Url,
    features: NewWindowFeatures,
) -> Option<WebviewWindow> {
    let n = app.state::<SideApps>().next.fetch_add(1, Ordering::Relaxed);
    let builder = WebviewWindowBuilder::new(
        app,
        format!("signin-{n}"),
        WebviewUrl::External("about:blank".parse().expect("a fixed address")),
    )
    .inner_size(520.0, 700.0)
    .min_inner_size(360.0, 400.0)
    .window_features(features)
    .title(url.host_str().unwrap_or("Sign in"))
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .on_navigation(|u| u.as_str() == "about:blank" || web_url(u.as_str()).is_ok())
    .on_new_window(|_, _| NewWindowResponse::Deny);
    let window = builder.build().ok()?;
    native::install_popup(&window, app);
    Some(window)
}

/// A page of its own to sign in on, over the window it was asked for in. It is of the tabs'
/// profile, so whoever is signed in there presses once. `closed` hears when the person closes it.
pub(crate) fn sign_in_page(
    app: &AppHandle,
    over: &Window,
    url: Url,
    title: &str,
    closed: impl Fn() + Send + 'static,
) -> Option<String> {
    const SIZE: (f64, f64) = (520.0, 700.0);
    let n = app.state::<SideApps>().next.fetch_add(1, Ordering::Relaxed);
    let label = format!("signin-{n}");
    let handle = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .data_directory(app.state::<Store>().1.join("pages"))
        .browser_extensions_enabled(true)
        .inner_size(SIZE.0, SIZE.1)
        .min_inner_size(360.0, 400.0)
        .title(format!("Sign in to {title}"))
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        .on_navigation(|u| u.as_str() == "about:blank" || web_url(u.as_str()).is_ok())
        // "Continue with Google" and the like open one of their own.
        .on_new_window(move |url, features| {
            sign_in_window(&handle, &url, features).map_or(NewWindowResponse::Deny, |window| {
                NewWindowResponse::Create { window }
            })
        });
    if let Some(args) = browser::pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let place = over.scale_factor().ok().zip(over.outer_position().ok());
    if let Some(((scale, at), size)) = place.zip(over.outer_size().ok()) {
        let (at, size) = (at.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        let x = at.x + (size.width - SIZE.0) / 2.0;
        let y = at.y + ((size.height - SIZE.1) / 2.0).max(0.0);
        builder = builder.position(x, y);
    }
    #[cfg(windows)]
    if let Ok(owner) = over.hwnd() {
        builder = builder.owner_raw(owner);
    }
    let window = builder.build().ok()?;
    native::install_popup(&window, app);
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            closed();
        }
    });
    Some(label)
}

/// Starts the one thread that puts closed panels to sleep and later ends their pages.
fn watch(app: &AppHandle) {
    let apps = app.state::<SideApps>();
    let app = app.clone();
    apps.watching.call_once(|| {
        std::thread::spawn(move || {
            let limits = limits();
            let poll = (limits.0 / 5).clamp(Duration::from_millis(200), Duration::from_secs(5));
            loop {
                std::thread::sleep(poll);
                settle(&app, limits);
                note_windows(&app);
            }
        });
    });
}

/// Notes in an app's page whether it uses the camera, the microphone or the screen, as a silent call
/// does, and whether the person has written something.
const IN_USE: &str = r#"(() => {
  let written = false;
  const note = () => { written = true };
  // What is typed in a frame, such as an editor from elsewhere, cannot be seen from here.
  window.addEventListener('blur', () => {
    if (document.activeElement?.tagName === 'IFRAME') note();
  });
  addEventListener('input', note, true);
  addEventListener('change', note, true);
  const tracks = new Set();
  const capture = () =>
    [...tracks].some(t => t.readyState === 'live') ||
    [...document.querySelectorAll('video,audio')].some(e => e.srcObject?.active);
  Object.defineProperty(window, '__nagiInUse', { get: () => ({ capture: capture(), written }) });
  const devices = navigator.mediaDevices;
  for (const method of ['getUserMedia', 'getDisplayMedia']) {
    if (!devices?.[method]) continue;
    const request = devices[method].bind(devices);
    devices[method] = async (...args) => {
      const stream = await request(...args);
      for (const t of stream.getTracks()) tracks.add(t);
      return stream;
    };
  }
})()"#;

/// What the page says of itself: whether it captures, and whether something is written in it. One
/// that does not answer is left alone.
fn in_use(app: &AppHandle, id: &str) -> Option<(bool, bool)> {
    let limit = Duration::from_millis(1200);
    let said = browser::script_with_limit(&view(app, id).ok()?, "window.__nagiInUse", limit, 1024);
    let said = said.ok()?;
    // A page that is not one of the web, such as a PDF, has nothing to say.
    let is = |what: &str| said.get(what).and_then(Value::as_bool).unwrap_or(false);
    Some((is("capture"), is("written")))
}

fn settle(app: &AppHandle, limits: (Duration, Duration)) {
    let apps = app.state::<SideApps>();
    let due: Vec<_> = {
        let _gate = lock(&apps.gate);
        due(app, limits)
    };
    for (id, instance, woken, what, asleep) in due {
        // Asked without the gate, so nothing waits for a page that is slow to answer.
        let written = if asleep {
            lock(&apps.pages).get(&id).is_some_and(|p| p.written)
        } else {
            match in_use(app, &id) {
                Some((false, written)) => written,
                _ => continue,
            }
        };
        let _gate = lock(&apps.gate);
        // Opened again meanwhile, or another page by now.
        let same = lock(&apps.pages)
            .get(&id)
            .is_some_and(|p| p.instance == instance && p.woken == woken && p.hidden.is_some());
        if !same {
            continue;
        }
        // What it still downloads would end with it.
        let closes = what == Rest::Close && !written && !crate::downloads::holds(&label(&id));
        if closes {
            let at = state_of(app, &id).url;
            lock(&apps.left_at).insert(id.clone(), at);
            destroy(app, &id);
        } else if !asleep {
            update(app, &id, instance, |p| p.written = written);
            if let Ok(w) = view(app, &id) {
                native::suspend(&w, app, &id, instance, woken);
            }
        }
    }
}

type Due = (String, u64, u64, Rest, bool);
/// The pages that have been out of sight for long enough.
fn due(app: &AppHandle, limits: (Duration, Duration)) -> Vec<Due> {
    let apps = app.state::<SideApps>();
    let entries = lock(&apps.entries).clone();
    let pages = lock(&apps.pages);
    pages
        .iter()
        .map(|(id, page)| {
            let stays = entries.get(id).is_none_or(|e| e.background)
                || page.state.audible
                || page.state.popped;
            let hidden = page.hidden.map(|since| since.elapsed());
            let what = rest(hidden, stays, page.state.asleep, limits);
            let asleep = page.state.asleep;
            (id.clone(), page.instance, page.woken, what, asleep)
        })
        .filter(|(_, _, _, what, _)| *what != Rest::Awake)
        .collect()
}

/// The window an app has for itself, while it has one.
#[cfg(windows)]
pub(crate) fn own_window(app: &AppHandle, id: &str) -> Option<tauri::Window> {
    state_of(app, id)
        .popped
        .then(|| app.get_window(&window_label(id)))
        .flatten()
}

#[tauri::command(async)]
pub fn apps_sync(app: AppHandle, apps: Vec<AppEntry>) -> Result<Vec<AppState>> {
    let side = app.state::<SideApps>();
    let _gate = lock(&side.gate);
    let mut next = HashMap::new();
    for entry in apps.iter().take(LIMIT) {
        let (id, entry) = check(entry)?;
        next.insert(id, entry);
    }
    let before = std::mem::replace(&mut *lock(&side.entries), next.clone());
    for (id, old) in &before {
        // Removed, or now another site: its page is not this app's any more.
        if next.get(id).is_none_or(|new| new.url != old.url) {
            lock(&side.left_at).remove(id);
            destroy(&app, id);
        }
    }
    // Before the pages in the background, which would keep these waiting.
    side.restoring.call_once(|| places::restore_windows(&app));
    for (id, entry) in &next {
        if before.get(id).is_some_and(|old| old.muted != entry.muted) {
            if let Ok(w) = view(&app, id) {
                native::mute(&w, entry.muted)?;
            }
        }
        if entry.background {
            // One app that cannot start does not keep the others from it.
            match page_or_new(&app, id) {
                Ok(w) if lock(&side.pages).get(id).is_some_and(|p| p.state.asleep) => {
                    if let Some(page) = lock(&side.pages).get_mut(id) {
                        page.woken += 1;
                        page.state.asleep = false;
                    }
                    let _ = native::resume(&w);
                }
                _ => {}
            }
        }
    }
    Ok(next.keys().map(|id| state_of(&app, id)).collect())
}

#[tauri::command(async)]
pub fn apps_open(app: AppHandle, id: String, bounds: Bounds, under: Option<bool>) -> Result<()> {
    bounds.rect()?;
    let side = app.state::<SideApps>();
    let _gate = lock(&side.gate);
    let w = page_or_new(&app, &id)?;
    if state_of(&app, &id).popped {
        if let Some(window) = app.get_window(&window_label(&id)) {
            window.set_focus()?;
        }
        return Ok(());
    }
    wake(&app, &id, &w)?;
    w.set_bounds(placed(bounds, state_of(&app, &id).ready)?)?;
    if under == Some(true) {
        crate::frame::slide_under(app.clone(), id.clone(), true);
    } else {
        // Before the page, which would otherwise be square for a moment.
        crate::frame::fit_corners(&app, &id);
    }
    w.show()?;
    if let Some(window) = app.get_window(MAIN_WINDOW) {
        browser::take_front(&app, &window, &w);
    }
    tell(&app, state_of(&app, &id));
    Ok(())
}

#[tauri::command(async)]
pub fn apps_bounds(app: AppHandle, id: String, bounds: Bounds) -> Result<()> {
    bounds.rect()?;
    let side = app.state::<SideApps>();
    let _gate = lock(&side.gate);
    let ready = lock(&side.pages)
        .get(&id)
        .filter(|p| p.hidden.is_none() && !p.state.popped)
        .map(|p| p.state.ready);
    if let Some(ready) = ready {
        view(&app, &id)?.set_bounds(placed(bounds, ready)?)?;
        crate::frame::fit_corners(&app, &id);
    }
    Ok(())
}

/// Takes the app beside the pages off the screen. Apps in windows of their own stay.
pub(crate) fn hide_panels(app: &AppHandle) {
    let ids: Vec<_> = lock(&app.state::<SideApps>().pages)
        .keys()
        .cloned()
        .collect();
    for id in ids {
        let _ = apps_hide(app.clone(), id);
    }
}
#[tauri::command(async)]
pub fn apps_hide(app: AppHandle, id: String) -> Result<()> {
    let side = app.state::<SideApps>();
    let _gate = lock(&side.gate);
    let popped = state_of(&app, &id).popped;
    let Ok(w) = view(&app, &id) else {
        return Ok(());
    };
    if popped {
        return Ok(());
    }
    w.hide()?;
    crate::frame::drop_corners(&app, &id);
    let (audible, background) = {
        let mut pages = lock(&side.pages);
        let audible = pages.get_mut(&id).is_some_and(|page| {
            page.hidden.get_or_insert_with(Instant::now);
            page.state.audible
        });
        let background = lock(&side.entries).get(&id).is_some_and(|e| e.background);
        (audible, background)
    };
    if browser::save_memory_enabled(&app) && !audible && !background {
        native::use_less_memory(&w);
    }
    browser::front_again(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn apps_snapshot(app: AppHandle, id: String) -> Result<Option<String>> {
    browser::snapshot(&view(&app, &id)?)
}

#[tauri::command(async)]
pub fn apps_reload(app: AppHandle, id: String) -> Result<()> {
    let w = view(&app, &id)?;
    w.reload()?;
    Ok(())
}

#[tauri::command(async)]
pub fn apps_back(app: AppHandle, id: String) -> Result<()> {
    native::go(&view(&app, &id)?, false)
}

#[tauri::command(async)]
pub fn apps_forward(app: AppHandle, id: String) -> Result<()> {
    native::go(&view(&app, &id)?, true)
}

#[tauri::command(async)]
pub fn apps_focus(app: AppHandle, id: String) -> Result<()> {
    let on_screen = lock(&app.state::<SideApps>().pages)
        .get(&id)
        .is_some_and(|p| p.hidden.is_none());
    if on_screen {
        view(&app, &id)?.set_focus()?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn apps_pop_out(app: AppHandle, id: String) -> Result<()> {
    let side = app.state::<SideApps>();
    let _gate = lock(&side.gate);
    pop(&app, &id, None)?;
    note_windows(&app);
    Ok(())
}

fn theme(app: &AppHandle) -> Theme {
    if browser::is_dark(app) {
        Theme::Dark
    } else {
        Theme::Light
    }
}

/// The frames of the windows follow the interface's theme.
pub(crate) fn follow_theme(app: &AppHandle) {
    let theme = theme(app);
    for (label, window) in app.windows() {
        if label.starts_with(&window_label("")) {
            let _ = window.set_theme(Some(theme));
        }
    }
}

/// Puts a page into another window, on the window's own thread. Tauri holds a lock on the page
/// while it does so, which its answer to a change of focus on that thread waits for. Asked from
/// any other thread, the two could wait for each other for ever.
pub(crate) fn move_to(app: &AppHandle, page: &Webview, window: &tauri::Window) -> Result<()> {
    let (tx, rx) = std::sync::mpsc::channel();
    let (page, window) = (page.clone(), window.clone());
    app.run_on_main_thread(move || {
        let _ = tx.send(page.reparent(&window));
    })?;
    // Without it the page is lost with all that is in it, so a busy computer gets its time.
    rx.recv_timeout(Duration::from_secs(30))
        .map_err(|_| AppError::Unavailable("The app's page did not move.".into()))??;
    Ok(())
}

/// Moves a page to a window of its own: one the person asked for now, in front, or one that
/// was open before, back in its place and behind whatever they are doing. The caller holds
/// the gate.
fn pop(app: &AppHandle, id: &str, before: Option<(places::Place, f64)>) -> Result<()> {
    let side = app.state::<SideApps>();
    let entry = lock(&side.entries).get(id).cloned().ok_or_else(missing)?;
    let w = page_or_new(app, id)?;
    if let Some(window) = app.get_window(&window_label(id)) {
        window.set_focus()?;
        return Ok(());
    }
    let title = state_of(app, id).title;
    let builder = WindowBuilder::new(app, window_label(id))
        .title(if title.is_empty() {
            &entry.title
        } else {
            &title
        })
        .min_inner_size(360.0, 420.0)
        .theme(Some(theme(app)));
    let window = match before {
        None => builder.inner_size(960.0, 720.0).center(),
        Some((at, scale)) => builder
            .inner_size(f64::from(at.width) / scale, f64::from(at.height) / scale)
            .position(f64::from(at.x) / scale, f64::from(at.y) / scale)
            .focused(false),
    }
    .build()?;
    let (closing, closed) = (app.clone(), id.to_owned());
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            // Not from here: moving the page waits for this very thread.
            let (app, id) = (closing.clone(), closed.clone());
            std::thread::spawn(move || {
                let _ = apps_pop_in(app, id);
            });
        }
    });
    crate::frame::drop_corners(app, id);
    let moved = before
        .map_or(Ok(()), |(at, _)| places::put(&window, at))
        .and_then(|()| wake(app, id, &w))
        .and_then(|()| move_to(app, &w, &window))
        .and_then(|()| {
            let size = window.inner_size()?;
            w.set_position(LogicalPosition::new(0.0, 0.0))?;
            w.set_size(size)?;
            w.set_auto_resize(true)?;
            w.show()?;
            if before.is_none() {
                w.set_focus()?;
            }
            Ok(())
        });
    if let Err(e) = moved {
        destroy(app, id);
        return Err(e);
    }
    if let Some(page) = lock(&side.pages).get_mut(id) {
        page.state.popped = true;
    }
    tell(app, state_of(app, id));
    Ok(())
}

#[tauri::command(async)]
pub fn apps_pop_in(app: AppHandle, id: String) -> Result<()> {
    let side = app.state::<SideApps>();
    let _gate = lock(&side.gate);
    if !state_of(&app, &id).popped {
        return Ok(());
    }
    let w = view(&app, &id)?;
    let main = app.get_window(MAIN_WINDOW).ok_or_else(missing)?;
    w.set_auto_resize(false)?;
    w.hide()?;
    move_to(&app, &w, &main)?;
    if let Some(window) = app.get_window(&window_label(&id)) {
        window.destroy()?;
    }
    if let Some(page) = lock(&side.pages).get_mut(&id) {
        page.state.popped = false;
        page.hidden = Some(Instant::now());
    }
    places::forget_window(&app, &id);
    tell(&app, state_of(&app, &id));
    Ok(())
}

#[tauri::command(async)]
pub fn apps_notification_clicked(app: AppHandle, id: String) -> Result<()> {
    native::clicked(&app, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: (Duration, Duration) = (SLEEP_AFTER, CLOSE_AFTER);
    fn after(seconds: u64) -> Option<Duration> {
        Some(Duration::from_secs(seconds))
    }

    #[test]
    fn a_page_waits_out_of_sight_at_its_full_size_until_it_has_something_to_show() {
        let panel = Bounds {
            x: 48.0,
            y: 82.0,
            width: 420.0,
            height: 700.0,
            scale: None,
        };
        let at = |ready| {
            let rect = placed(panel, ready).unwrap();
            let place = rect.position.to_logical::<f64>(1.0);
            let size = rect.size.to_logical::<f64>(1.0);
            (place.x, place.y, size.width, size.height)
        };
        assert_eq!(at(true), (48.0, 82.0, 420.0, 700.0));
        assert_eq!(at(false), (20_048.0, 82.0, 420.0, 700.0));
    }

    #[test]
    fn a_page_that_falls_silent_is_idle_from_then() {
        let long_ago = Instant::now().checked_sub(Duration::from_secs(60));
        let mut page = Page {
            state: AppState::default(),
            instance: 1,
            hidden: long_ago,
            woken: 0,
            by_person: false,
            written: false,
        };
        page.sounds(true);
        assert_eq!(page.hidden, long_ago, "starting to play changes nothing");
        page.sounds(false);
        assert!(page.hidden > long_ago);
        page.hidden = None;
        page.sounds(true);
        page.sounds(false);
        assert_eq!(page.hidden, None, "on screen it is not idle");
    }

    #[test]
    fn a_closed_panel_sleeps_after_thirty_seconds_and_closes_after_five_minutes() {
        assert_eq!(rest(None, false, false, LIMITS), Rest::Awake, "on screen");
        assert_eq!(rest(after(29), false, false, LIMITS), Rest::Awake);
        assert_eq!(rest(after(30), false, false, LIMITS), Rest::Sleep);
        assert_eq!(
            rest(after(60), false, true, LIMITS),
            Rest::Awake,
            "asleep already"
        );
        assert_eq!(rest(after(299), false, true, LIMITS), Rest::Awake);
        assert_eq!(rest(after(300), false, true, LIMITS), Rest::Close);
    }

    #[test]
    fn a_page_that_runs_in_the_background_or_plays_stays() {
        assert_eq!(rest(after(3600), true, false, LIMITS), Rest::Awake);
    }

    #[test]
    fn a_notification_goes_where_the_person_can_see_it() {
        assert_eq!(notice(false, true, false), Notice::Drop);
        assert_eq!(notice(false, false, false), Notice::Drop);
        assert_eq!(notice(true, false, false), Notice::Windows);
        assert_eq!(
            notice(true, false, true),
            Notice::Windows,
            "behind other windows"
        );
        assert_eq!(notice(true, true, false), Notice::Inside);
        assert_eq!(notice(true, true, true), Notice::Seen);
    }

    #[test]
    fn signing_in_gets_a_window_and_a_link_goes_to_a_tab() {
        let url = |s: &str| Url::parse(s).unwrap();
        assert!(wants_window(
            &url("https://accounts.google.com/o/oauth2/auth"),
            false
        ));
        assert!(wants_window(
            &url("https://github.com/login/oauth/authorize"),
            false
        ));
        assert!(wants_window(&url("about:blank"), false));
        assert!(
            wants_window(&url("https://example.com/share"), true),
            "a sized popup"
        );
        assert!(!wants_window(&url("https://github.com/nagi/nagi"), false));
        assert!(!wants_window(
            &url("https://example.com/accounts.google.com"),
            false
        ));
    }

    #[test]
    fn only_web_addresses_and_plain_names_become_apps() {
        let entry = |id: &str, url: &str| AppEntry {
            id: id.into(),
            title: "A".repeat(200),
            url: url.into(),
            background: false,
            notify: true,
            muted: false,
        };
        let (_, kept) = check(&entry("discord", "https://discord.com/app")).unwrap();
        assert_eq!(kept.title.len(), 80);
        for bad in [
            entry("", "https://example.com/"),
            entry("../ui", "https://example.com/"),
            entry("a b", "https://example.com/"),
            entry("x", "javascript:alert(1)"),
            entry("x", "file:///C:/Windows/win.ini"),
            entry("x", "http://tauri.localhost/"),
        ] {
            assert!(check(&bad).is_err(), "{} {}", bad.id, bad.url);
        }
    }

    #[test]
    fn app_pages_are_not_the_trusted_webview() {
        assert_ne!(label("ui"), UI_WEBVIEW);
        assert_ne!(window_label("ui"), UI_WEBVIEW);
    }
}
