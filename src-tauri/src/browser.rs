mod cdp;
pub mod incognito;
#[cfg(not(feature = "cef"))]
pub(crate) mod links;
mod lookup;
mod media;
#[cfg_attr(feature = "cef", path = "cef/page.rs")]
mod native;
pub mod outside;
mod page;
pub mod pdf;
mod read;
#[cfg_attr(feature = "cef", path = "cef/sound.rs")]
pub(crate) mod sound;
mod tabs;
mod tools;
pub mod trail;
pub mod trust;
use crate::{
    engine::{self, WebviewBuilder},
    error::{AppError, Result},
    store::{now_ms, Store},
    windowing::{tell_about, window_of},
    MAIN_WINDOW,
};
use base64::{engine::general_purpose::STANDARD, Engine};
pub(crate) use cdp::painted;
pub use lookup::*;
pub use media::*;
#[cfg(feature = "cef")]
pub(crate) use native::settle_profile;
/// What the application rail and other `pages` webviews share with tabs.
pub(crate) use native::snapshot;
#[cfg(not(feature = "cef"))]
pub(crate) use native::{
    apply_reputation_check, disable_ui_reputation_check, read_stream_capped, scheme,
    set_memory_low, Course, Outcome,
};
pub use read::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
pub use tabs::*;
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle},
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect, State,
    Webview, WebviewUrl, Window,
};
pub use tools::*;
pub(crate) use tools::{clear_zoom, set_usual_zoom, whole};
use url::Url;

fn missing() -> AppError {
    AppError::NotFound("This tab is no longer available.".into())
}
fn failed() -> AppError {
    AppError::Unavailable("The page did not respond.".into())
}
pub(crate) fn web_url(raw: &str) -> Result<Url> {
    let bad = || AppError::Invalid("Enter an HTTP or HTTPS address.".into());
    if raw.len() > 32768 {
        return Err(bad());
    }
    let url = Url::parse(raw).map_err(|_| bad())?;
    let host = url.host_str().ok_or_else(bad)?.trim_end_matches('.');
    let internal = matches!(
        host,
        "tauri.localhost" | "ipc.localhost" | "asset.localhost"
    ) || host.ends_with(".tauri.localhost")
        || host.ends_with(".ipc.localhost")
        || host.ends_with(".asset.localhost");
    let loopback = host == "localhost"
        || host.ends_with(".localhost")
        || match url.host() {
            Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
            Some(url::Host::Ipv6(ip)) => {
                ip.is_loopback()
                    || ip.is_unspecified()
                    || ip
                        .to_ipv4_mapped()
                        .is_some_and(|v| v.is_loopback() || v.is_unspecified())
            }
            _ => false,
        };
    if !matches!(url.scheme(), "http" | "https")
        || internal
        || (url.port() == Some(5317) && loopback)
    {
        return Err(bad());
    }
    Ok(url)
}
#[derive(Deserialize, Clone, Copy)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Physical pixels to one of these. The interface knows its own, which a moment after a
    /// move to another screen need not be the window's.
    #[serde(default)]
    pub scale: Option<f64>,
}
impl Bounds {
    pub(crate) fn rect(self) -> Result<Rect> {
        if ![self.x, self.y, self.width, self.height]
            .into_iter()
            .all(|v| (0.0..=65536.0).contains(&v))
            || self.width < 1.0
            || self.height < 1.0
        {
            return Err(AppError::Invalid("Invalid page bounds.".into()));
        }
        if let Some(scale) = self.scale {
            if !(0.25..=8.0).contains(&scale) {
                return Err(AppError::Invalid("Invalid page bounds.".into()));
            }
            let at = |v: f64| (v * scale).round();
            return Ok(Rect {
                position: PhysicalPosition::new(at(self.x) as i32, at(self.y) as i32).into(),
                size: PhysicalSize::new(at(self.width) as u32, at(self.height) as u32).into(),
            });
        }
        Ok(Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width, self.height).into(),
        })
    }
}
pub(crate) const MAX_FAVICON_BYTES: usize = 32 * 1024;
/// Checks untrusted PNG bytes (signature, IHDR dimensions <= 256x256, <= 32 KiB)
/// before encoding as a data URL for `<img src>`.
pub(crate) fn encode_favicon(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 33
        || bytes.len() > MAX_FAVICON_BYTES
        || &bytes[..8] != b"\x89PNG\r\n\x1a\n"
        || u32::from_be_bytes(bytes[8..12].try_into().ok()?) != 13
        || &bytes[12..16] != b"IHDR"
    {
        return None;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    ((1..=256).contains(&w) && (1..=256).contains(&h))
        .then(|| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}
pub(super) fn same_origin(a: &str, b: &str) -> bool {
    matches!((Url::parse(a), Url::parse(b)), (Ok(a), Ok(b)) if a.origin() == b.origin())
}
enum WriteOp {
    Meta {
        id: String,
        url: String,
        title: String,
    },
    Scroll {
        id: String,
        url: String,
        scroll_y: f64,
    },
    HistoryVisit {
        url: String,
        title: String,
        visited_at: i64,
    },
    HistoryTitle {
        url: String,
        title: String,
    },
    #[cfg(not(feature = "cef"))]
    HistoryUndo {
        url: String,
        visited_at: i64,
    },
    /// Without a factor the site has the usual size again.
    Zoom {
        site: String,
        factor: Option<f64>,
    },
    Flush(mpsc::Sender<()>),
}
fn apply_write(store: &Store, op: WriteOp) {
    match op {
        WriteOp::Meta { id, url, title } => {
            let _ = store.conn().execute(
                "UPDATE tabs SET url=?1,title=?2,scroll_y=CASE WHEN url=?1 THEN scroll_y ELSE 0 END WHERE id=?3 AND closed_at IS NULL",
                rusqlite::params![url, title, id],
            );
        }
        WriteOp::Scroll { id, url, scroll_y } => {
            let _ = store.conn().execute(
                "UPDATE tabs SET scroll_y=?1 WHERE id=?2 AND url=?3 AND scroll_y<>?1",
                rusqlite::params![scroll_y, id, url],
            );
        }
        WriteOp::HistoryVisit {
            url,
            title,
            visited_at,
        } => {
            let _ = crate::history::record_visit(store, &url, &title, visited_at);
        }
        WriteOp::HistoryTitle { url, title } => {
            let _ = crate::history::update_title(store, &url, &title);
        }
        #[cfg(not(feature = "cef"))]
        WriteOp::HistoryUndo { url, visited_at } => {
            let _ = crate::history::undo_visit(store, &url, visited_at);
        }
        WriteOp::Zoom { site, factor } => {
            let _ = tools::write_zoom(store, &site, factor);
        }
        WriteOp::Flush(ack) => {
            let _ = ack.send(());
        }
    }
}
/// Ordered background SQLite queue so page callbacks never block the UI thread
/// and normal exit flushes every queued URL, title, and scroll write.
#[derive(Default)]
struct TabWriter {
    worker: Mutex<Option<(mpsc::Sender<WriteOp>, std::thread::JoinHandle<()>)>>,
    closed: AtomicBool,
}
impl TabWriter {
    fn enqueue(&self, op: WriteOp, start: impl FnOnce() -> Box<dyn FnMut(WriteOp) + Send>) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        let mut guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        let (tx, _) = guard.get_or_insert_with(|| {
            let mut apply = start();
            let (tx, rx) = mpsc::channel();
            let handle = std::thread::spawn(move || {
                while let Ok(item) = rx.recv() {
                    apply(item);
                }
            });
            (tx, handle)
        });
        let _ = tx.send(op);
    }
    fn flush(&self) {
        let rx = {
            let guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            let Some((tx, _)) = guard.as_ref() else {
                return;
            };
            let (ack, rx) = mpsc::channel();
            if tx.send(WriteOp::Flush(ack)).is_err() {
                return;
            }
            rx
        };
        let _ = rx.recv_timeout(Duration::from_secs(5));
    }
    fn shutdown(&self) {
        self.closed.store(true, Ordering::Release);
        if let Some((tx, handle)) = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take() {
            drop(tx);
            let _ = handle.join();
        }
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum IdleAction {
    None,
    Suspend,
    Discard,
}
fn idle_decision(
    hidden_for: Option<Duration>,
    threshold: Option<Duration>,
    live: bool,
    busy: bool,
    can_discard: bool,
) -> IdleAction {
    let (Some(elapsed), Some(limit)) = (hidden_for, threshold) else {
        return IdleAction::None;
    };
    if busy {
        return IdleAction::None;
    }
    if live {
        if elapsed >= limit {
            IdleAction::Suspend
        } else {
            IdleAction::None
        }
    } else if can_discard && elapsed >= limit.saturating_mul(2) {
        IdleAction::Discard
    } else {
        IdleAction::None
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SuspendAction {
    Suspended,
    ResumeNeeded,
    Noop,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub(crate) id: String,
    url: String,
    title: String,
    favicon: Option<String>,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
    live: bool,
    audible: bool,
    /// Whether the page has put anything on its surface yet. Until then there is only blank.
    drawn: bool,
    /// 1 is the size the site made it.
    zoom: f64,
    /// WebView2 shows these itself, and answers the keys for finding and zooming in them.
    #[serde(skip)]
    pdf: bool,
    /// True when WebView2 is showing a safety warning (such as SmartScreen) instead of the site.
    warning: bool,
    /// The person went on to it although its certificate could not be verified.
    unverified: bool,
    error: Option<Value>,
    #[serde(skip)]
    workspace_id: String,
    #[serde(skip)]
    preview: bool,
    #[serde(skip)]
    instance: u64,
    #[serde(skip)]
    navigation: u64,
    #[serde(skip)]
    reveal_gen: u64,
    #[serde(skip)]
    hidden: Option<Instant>,
    #[serde(skip)]
    state_gen: u64,
    #[serde(skip)]
    suspending: Option<u64>,
    #[serde(skip)]
    discardable: bool,
    #[serde(skip)]
    favicon_gen: u64,
    #[serde(skip)]
    restore: f64,
    /// Until then the page is being returned to its place.
    #[serde(skip)]
    returning: Option<Instant>,
    #[serde(skip)]
    last_history_url: Option<String>,
    /// Its tab is closed, and it only stays until its downloads are done.
    #[serde(skip)]
    left: bool,
    /// Most recent history visit recorded on this tab, so a post-commit SmartScreen
    /// interstitial can roll back a premature entry.
    #[serde(skip)]
    recent_history: Option<(String, i64, Instant)>,
}
impl Runtime {
    fn new(t: &Tab, instance: u64) -> Self {
        Self {
            id: t.id.clone(),
            url: t.url.clone(),
            title: t.title.clone(),
            favicon: None,
            loading: true,
            can_go_back: false,
            can_go_forward: false,
            live: true,
            audible: false,
            drawn: false,
            zoom: 1.0,
            pdf: false,
            warning: false,
            unverified: false,
            error: None,
            workspace_id: t.workspace_id.clone(),
            preview: t.preview,
            instance,
            navigation: 0,
            reveal_gen: 0,
            hidden: Some(Instant::now()),
            state_gen: 0,
            suspending: None,
            discardable: false,
            favicon_gen: 0,
            restore: t.scroll_y,
            returning: None,
            last_history_url: None,
            left: false,
            recent_history: None,
        }
    }
    fn idle_action(&self, threshold: Option<Duration>) -> IdleAction {
        idle_decision(
            self.hidden.map(|t| t.elapsed()),
            threshold,
            self.live,
            self.loading || self.audible || self.suspending.is_some(),
            self.discardable && !self.preview,
        )
    }
    /// Whether a scroll position is one the reader chose. A page that is loading,
    /// or still being returned to its place, stands at the top by itself.
    fn chosen(&self, scroll_y: f64, now: Instant) -> bool {
        scroll_y > 0. || !(self.loading || self.returning.is_some_and(|end| now < end))
    }
    fn wake(&mut self, show: bool) {
        if show {
            self.hidden = None;
        }
        self.live = true;
        self.suspending = None;
        self.discardable = false;
        self.state_gen = self.state_gen.wrapping_add(1);
    }
    fn mark_hidden(&mut self, now: Instant) {
        if self.hidden.is_none() {
            self.hidden = Some(now);
            self.state_gen = self.state_gen.wrapping_add(1);
        }
    }
    fn begin_suspend(
        &mut self,
        expected_hidden: Option<Instant>,
        discardable: bool,
    ) -> Option<u64> {
        if self.live
            && self.suspending.is_none()
            && self.hidden.is_some()
            && self.hidden == expected_hidden
            && !self.loading
            && !self.audible
        {
            self.discardable =
                discardable && !self.can_go_back && !self.can_go_forward && !self.preview;
            self.suspending = Some(self.state_gen);
            Some(self.state_gen)
        } else {
            None
        }
    }
    fn finish_suspend(&mut self, generation: u64, suspended: bool) -> SuspendAction {
        if self.suspending == Some(generation) {
            self.suspending = None;
        }
        if !suspended {
            self.discardable = false;
            return SuspendAction::Noop;
        }
        if self.hidden.is_some() && self.state_gen == generation && !self.loading && !self.audible {
            self.live = false;
            SuspendAction::Suspended
        } else {
            self.live = true;
            self.discardable = false;
            SuspendAction::ResumeNeeded
        }
    }
}
pub(super) struct CloseGuard<'a>(&'a Browser, String);
impl Drop for CloseGuard<'_> {
    fn drop(&mut self) {
        let mut closing = self.0.closing();
        if let Some(n) = closing.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                closing.remove(&self.1);
            }
        }
    }
}
/// The project that each of Nagi's windows shows. Only its pages may be on screen there.
#[derive(Default)]
pub(crate) struct Projects(HashMap<String, String>);
impl Projects {
    pub(crate) fn set(&mut self, window: &str, project: Option<String>) {
        match project {
            Some(project) => self.0.insert(window.to_owned(), project),
            None => self.0.remove(window),
        };
    }
    pub(crate) fn of(&self, window: &str) -> Option<&str> {
        self.0.get(window).map(String::as_str)
    }
    /// Whether any window shows it.
    fn shows(&self, project: &str) -> bool {
        self.0.values().any(|p| p == project)
    }
    /// Every project that a window shows.
    pub(crate) fn shown(&self) -> std::collections::HashSet<String> {
        self.0.values().cloned().collect()
    }
    /// Takes a project out of every window that shows it, and says which they were.
    fn forget(&mut self, project: &str) -> Vec<String> {
        let gone = self.0.extract_if(|_, p| p == project);
        gone.map(|(window, _)| window).collect()
    }
}
/// Only worker commands take the gate. UI callbacks never wait on a command
/// that may itself be waiting for the WebView2 message pump.
#[derive(Default)]
pub struct Browser {
    active: Mutex<Projects>,
    pages: Mutex<HashMap<String, Runtime>>,
    closing: Mutex<HashMap<String, usize>>,
    profile_host: Mutex<()>,
    profile_initialized: AtomicBool,
    next_instance: AtomicU64,
    writer: TabWriter,
    dark: AtomicBool,
    zooms: Mutex<tools::Zooms>,
}
impl Browser {
    fn zooms(&self) -> MutexGuard<'_, tools::Zooms> {
        self.zooms.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub(crate) fn gate(&self) -> MutexGuard<'_, Projects> {
        self.active.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn pages(&self) -> MutexGuard<'_, HashMap<String, Runtime>> {
        self.pages.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn closing(&self) -> MutexGuard<'_, HashMap<String, usize>> {
        self.closing.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn next_instance(&self) -> u64 {
        self.next_instance.fetch_add(1, Ordering::Relaxed) + 1
    }
    pub(super) fn begin_close(&self, id: &str) -> CloseGuard<'_> {
        *self.closing().entry(id.to_owned()).or_insert(0) += 1;
        CloseGuard(self, id.to_owned())
    }
    pub(super) fn is_closing(&self, id: &str) -> bool {
        self.closing().get(id).copied().unwrap_or(0) > 0
    }
    fn enqueue_write(&self, app: &AppHandle, op: WriteOp) {
        self.writer.enqueue(op, || {
            let app = app.clone();
            Box::new(move |item| apply_write(&app.state::<Store>(), item))
        });
    }
    pub(crate) fn claim_profile_init(&self) -> bool {
        !self.profile_initialized.swap(true, Ordering::AcqRel)
    }
    pub fn flush(&self) {
        self.writer.flush();
    }
    pub fn shutdown(&self) {
        self.writer.shutdown();
    }
}
const PROFILE_HOST: &str = "pages-profile";

fn find_live_pages_webview(app: &AppHandle) -> Option<Webview> {
    app.webviews()
        .into_values()
        // Apps live in the same profile, so any of them answers for it.
        .find(|w| {
            let label = w.label();
            label.starts_with("tab-") || label.starts_with("app-") || label == PROFILE_HOST
        })
}

/// Exact additional browser arguments for every webview sharing the `pages` data folder.
/// Returns `None` when SmartScreen is off and hardware acceleration is on (wry's defaults).
pub(crate) fn pages_browser_args(app: &AppHandle) -> Option<String> {
    if let Some(p) = app.try_state::<crate::prefs::PrefsState>() {
        return p.pages_browser_args().map(str::to_owned);
    }
    None
}

#[cfg(not(feature = "cef"))]
pub(crate) fn smart_screen_active(app: &AppHandle) -> bool {
    app.try_state::<crate::prefs::PrefsState>()
        .is_some_and(|p| p.smart_screen_active())
}

fn ensure_pages_webview(app: &AppHandle) -> Result<Webview> {
    if let Some(w) = find_live_pages_webview(app) {
        return Ok(w);
    }
    let b = app.state::<Browser>();
    let _guard = b.profile_host.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(w) = find_live_pages_webview(app) {
        return Ok(w);
    }
    let mut builder = WebviewBuilder::new(
        PROFILE_HOST,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .data_directory(engine::profile(&app.state::<Store>().1, "pages"))
    .browser_extensions_enabled(true)
    .focused(false)
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .on_navigation(|u| u.as_str() == "about:blank")
    .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some(args) = pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let w = engine::add_child(
        &app.get_window(MAIN_WINDOW).ok_or_else(missing)?,
        native::prepare_profile_host(builder, app),
        LogicalPosition::new(-100., -100.),
        LogicalSize::new(1., 1.),
    )?;
    let _ = w.hide();
    native::install_profile_host(&w, app)?;
    Ok(w)
}

pub fn close_profile_host(app: &AppHandle) {
    if let Some(w) = app.get_webview(PROFILE_HOST) {
        let _ = w.hide();
        let _ = w.close();
    }
}

#[cfg(feature = "cef")]
pub(crate) fn pages_profile_webview(app: &AppHandle) -> Result<Webview> {
    ensure_pages_webview(app)
}

#[cfg(windows)]
pub(crate) fn with_pages_profile(
    app: &AppHandle,
    f: impl FnOnce(&engine::Core) -> engine::Done + Send + 'static,
) -> Result<()> {
    let w = ensure_pages_webview(app)?;
    native::with_core(&w, f)
}

#[cfg(windows)]
pub(crate) fn with_live_pages_core(
    app: &AppHandle,
    f: impl FnOnce(&engine::Core) -> engine::Done + Send + 'static,
) -> Result<()> {
    if let Some(w) = find_live_pages_webview(app) {
        native::with_core(&w, f)?;
    }
    Ok(())
}

/// Applies `performance.saveMemory` to every currently hidden, non-audible tab.
pub fn apply_save_memory(app: &AppHandle, save_memory: bool) {
    let hidden_ids: Vec<String> = app
        .state::<Browser>()
        .pages()
        .values()
        .filter(|p| p.hidden.is_some() && !p.audible)
        .map(|p| p.id.clone())
        .collect();
    for id in hidden_ids {
        if let Ok(w) = view(app, &id) {
            let _ = native::set_memory_low_view(&w, save_memory);
        }
    }
}

pub(crate) fn save_memory_enabled(app: &AppHandle) -> bool {
    app.try_state::<crate::prefs::PrefsState>()
        .is_none_or(|p| p.get().performance.save_memory)
}

fn history_enabled(app: &AppHandle) -> bool {
    app.try_state::<crate::prefs::PrefsState>()
        .is_none_or(|p| p.get().privacy.history)
}

pub(super) fn record_history_visit(app: &AppHandle, id: &str, instance: u64) {
    if !history_enabled(app) {
        return;
    }
    let state = app.state::<Browser>();
    let mut pages = state.pages();
    let Some(page) = pages.get_mut(id).filter(|p| p.instance == instance) else {
        return;
    };
    if page.preview || page.warning || page.last_history_url.as_deref() == Some(page.url.as_str()) {
        return;
    }
    if web_url(&page.url).is_err() {
        return;
    }
    let visited_at = now_ms();
    page.last_history_url = Some(page.url.clone());
    page.recent_history = Some((page.url.clone(), visited_at, Instant::now()));
    state.enqueue_write(
        app,
        WriteOp::HistoryVisit {
            url: page.url.clone(),
            title: page.title.clone(),
            visited_at,
        },
    );
}

#[cfg(not(feature = "cef"))]
pub(super) fn undo_recent_warning_history(app: &AppHandle, id: &str, instance: u64) {
    let state = app.state::<Browser>();
    let mut pages = state.pages();
    let Some(page) = pages.get_mut(id).filter(|p| p.instance == instance) else {
        return;
    };
    let Some((url, visited_at, recorded_at)) = page.recent_history.take() else {
        return;
    };
    if url == page.url && recorded_at.elapsed() < Duration::from_secs(10) {
        page.last_history_url = None;
        state.enqueue_write(app, WriteOp::HistoryUndo { url, visited_at });
    }
}

pub(super) fn record_scroll_push(
    app: &AppHandle,
    id: &str,
    instance: u64,
    url: String,
    scroll_y: f64,
) {
    let state = app.state::<Browser>();
    let ok = {
        let pages = state.pages();
        pages.get(id).is_some_and(|p| {
            p.instance == instance
                && same_origin(&p.url, &url)
                && p.chosen(scroll_y, Instant::now())
        })
    };
    if ok {
        state.enqueue_write(
            app,
            WriteOp::Scroll {
                id: id.to_owned(),
                url,
                scroll_y: scroll_y.clamp(0., 1e9),
            },
        );
    }
}

/// Whether pages are told that Nagi is dark.
pub(crate) fn is_dark(app: &AppHandle) -> bool {
    app.state::<Browser>().dark.load(Ordering::Relaxed)
}
/// Tells pages which theme Nagi uses, as sites with their own dark style expect.
pub fn set_dark(app: &AppHandle, dark: bool) {
    app.state::<Browser>().dark.store(dark, Ordering::Relaxed);
    // Every page shares one profile, so telling any one of them is enough.
    if let Some(w) = find_live_pages_webview(app) {
        let _ = native::set_dark(&w, dark);
    }
    incognito::set_dark(app, dark);
}
fn is_current(app: &AppHandle, id: &str, instance: u64) -> bool {
    app.state::<Browser>()
        .pages()
        .get(id)
        .is_some_and(|p| p.instance == instance)
}
fn update_instance(app: &AppHandle, id: &str, instance: u64, f: impl FnOnce(&mut Runtime)) {
    let state = app.state::<Browser>();
    let snapshot = {
        let mut pages = state.pages();
        let Some(page) = pages.get_mut(id).filter(|p| p.instance == instance) else {
            return;
        };
        let old = (page.url.clone(), page.title.clone());
        f(page);
        page.unverified = trust::went_on(&page.url);
        if old.0 != page.url || old.1 != page.title {
            state.enqueue_write(
                app,
                WriteOp::Meta {
                    id: id.to_owned(),
                    url: page.url.clone(),
                    title: page.title.clone(),
                },
            );
        }
        page.clone()
    };
    tell_about(app, id, "browser:tab", snapshot);
}
fn begin_favicon(app: &AppHandle, id: &str, instance: u64) -> Option<u64> {
    let state = app.state::<Browser>();
    let mut pages = state.pages();
    let page = pages.get_mut(id).filter(|p| p.instance == instance)?;
    page.favicon_gen = page.favicon_gen.wrapping_add(1);
    Some(page.favicon_gen)
}
fn update_favicon(
    app: &AppHandle,
    id: &str,
    instance: u64,
    favicon_gen: u64,
    icon: Option<String>,
) {
    let state = app.state::<Browser>();
    let snapshot = {
        let mut pages = state.pages();
        let Some(page) = pages.get_mut(id).filter(|p| {
            p.instance == instance && p.favicon_gen == favicon_gen && p.favicon != icon
        }) else {
            return;
        };
        page.favicon = icon;
        page.clone()
    };
    tell_about(app, id, "browser:tab", snapshot);
}
fn complete_suspend(
    app: &AppHandle,
    id: &str,
    instance: u64,
    generation: u64,
    suspended: bool,
) -> (SuspendAction, bool) {
    let state = app.state::<Browser>();
    let (action, visible, snapshot) = {
        let mut pages = state.pages();
        let Some(page) = pages.get_mut(id).filter(|p| p.instance == instance) else {
            return (SuspendAction::Noop, false);
        };
        let action = page.finish_suspend(generation, suspended);
        let visible = page.hidden.is_none();
        (
            action,
            visible,
            (action == SuspendAction::Suspended).then(|| page.clone()),
        )
    };
    if let Some(snapshot) = snapshot {
        tell_about(app, id, "browser:tab", snapshot);
    }
    (action, visible)
}
fn view(app: &AppHandle, id: &str) -> Result<Webview> {
    app.get_webview(&format!("tab-{id}")).ok_or_else(missing)
}
/// What a script finds in a tab's page, when that page is really this site's. It runs in a world
/// of its own that the page cannot reach. Nothing while the page loads or another is open, nor
/// before the tab has a page at all, which is a moment after it was made, and while it sleeps.
pub(crate) fn look(app: &AppHandle, id: &str, host: &str, script: &str) -> Result<Vec<String>> {
    let Ok(w) = view(app, id) else {
        return Ok(Vec::new());
    };
    let here = w.url()?;
    if here.scheme() != "https" || here.host_str() != Some(host) {
        return Ok(Vec::new());
    }
    let wait = Duration::from_secs(2);
    let found = cdp::eval_isolated(&w, script, wait, 1_000, 64 * 1024);
    Ok(found
        .ok()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}
fn destroy(app: &AppHandle, id: &str) -> Result<()> {
    crate::site::cancel_prompts_for_tab(app, id);
    crate::shield::forget_in(app, id);
    app.state::<Browser>().pages().remove(id);
    crate::frame::drop_corners(app, id);
    sound::forget(app, id);
    if let Ok(w) = view(app, id) {
        let _ = w.hide();
        w.close()?;
        crate::downloads::lost(app, w.label());
    }
    Ok(())
}
/// Ends the page of a tab that is closed. One that still downloads something stays until that is
/// done, out of sight, silent and asleep, since the download would end with it. The caller holds
/// the gate.
fn close_page(app: &AppHandle, id: &str) -> Result<()> {
    let w = match view(app, id) {
        Ok(w) if crate::downloads::holds(w.label()) => w,
        _ => return destroy(app, id),
    };
    crate::site::cancel_prompts_for_tab(app, id);
    let _ = hide(app, id);
    // Its own window may go with it.
    let moved = match app.get_window(MAIN_WINDOW) {
        Some(main) if w.window().label() != main.label() => crate::apps::move_to(app, &w, &main),
        _ => Ok(()),
    };
    if moved.is_err() {
        return destroy(app, id);
    }
    let _ = native::mute(&w, true);
    let b = app.state::<Browser>();
    let asleep = b.pages().get_mut(id).and_then(|p| {
        p.left = true;
        p.audible = false;
        p.begin_suspend(p.hidden, false).map(|g| (p.instance, g))
    });
    if let Some((instance, generation)) = asleep {
        let _ = native::suspend(&w, app.clone(), id.to_owned(), instance, generation, true);
    }
    // It may have ended just now, before the page was marked as one that waits for it.
    if !crate::downloads::holds(w.label()) {
        return destroy(app, id);
    }
    Ok(())
}
/// The last download of a page is over. If its tab was closed meanwhile, the page goes too.
#[cfg(windows)]
pub(crate) fn downloads_over(app: &AppHandle, label: String) {
    let Some(id) = label.strip_prefix("tab-").map(str::to_owned) else {
        return;
    };
    let app = app.clone();
    // Told on the thread of the pages, which must not wait for the gate.
    std::thread::spawn(move || {
        let b = app.state::<Browser>();
        let _gate = b.gate();
        let left = b.pages().get(&id).is_some_and(|p| p.left);
        if left && !crate::downloads::holds(&label) {
            let _ = destroy(&app, &id);
        }
    });
}
pub(crate) fn script_with_limit(
    w: &Webview,
    js: &str,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    w.eval_with_callback(js, move |raw| {
        let _ = tx.send(raw);
    })?;
    let raw = rx.recv_timeout(timeout).map_err(|_| failed())?;
    if raw.len() > max_bytes {
        return Err(failed());
    }
    Ok(serde_json::from_str(&raw)?)
}
fn script(w: &Webview, js: &str) -> Result<Value> {
    script_with_limit(w, js, Duration::from_millis(1200), 512000)
}
/// Reads where the page is scrolled to and queues it for saving. The answer
/// carries the address it was read at, so it can never be stored for another
/// page. The receiver hears once the value is queued.
fn save_scroll(app: &AppHandle, id: &str) -> mpsc::Receiver<()> {
    let (done, saved) = mpsc::channel();
    if let Ok(w) = view(app, id) {
        let (app, id) = (app.clone(), id.to_owned());
        let _ = w.eval_with_callback("[location.href, scrollY]", move |raw| {
            let Ok((href, y)) = serde_json::from_str::<(String, f64)>(&raw) else {
                return;
            };
            let Ok(url) = web_url(&href) else { return };
            let state = app.state::<Browser>();
            let chosen = state
                .pages()
                .get(&id)
                .is_none_or(|p| p.chosen(y, Instant::now()));
            if chosen {
                state.enqueue_write(
                    &app,
                    WriteOp::Scroll {
                        id: id.clone(),
                        url: url.into(),
                        scroll_y: y.clamp(0., 1e9),
                    },
                );
            }
            let _ = done.send(());
        });
    }
    saved
}
/// Saves the pages on screen before they go away. Hidden pages were saved when
/// they were hidden. A page that does not answer is not waited for long.
fn save_now(app: &AppHandle, only: Option<&str>) {
    let b = app.state::<Browser>();
    let shown: Vec<_> = b
        .pages()
        .values()
        .filter(|p| p.hidden.is_none() && only.is_none_or(|id| id == p.id))
        .map(|p| p.id.clone())
        .collect();
    let waiting: Vec<_> = shown.iter().map(|id| save_scroll(app, id)).collect();
    let end = Instant::now() + Duration::from_millis(400);
    for saved in waiting {
        let _ = saved.recv_timeout(end.saturating_duration_since(Instant::now()));
    }
    b.flush();
}
pub(crate) fn save_open(app: &AppHandle) {
    save_now(app, None)
}
fn hide(app: &AppHandle, id: &str) -> Result<()> {
    if let Ok(w) = view(app, id) {
        w.hide()?;
        crate::frame::drop_corners(app, id);
        let audible = {
            let state = app.state::<Browser>();
            let mut pages = state.pages();
            if let Some(page) = pages.get_mut(id) {
                page.mark_hidden(Instant::now());
                page.audible
            } else {
                false
            }
        };
        if save_memory_enabled(app) && !audible {
            let _ = native::set_memory_low_view(&w, true);
        }
        save_scroll(app, id);
        // The page that is still in front should stay the one extensions see.
        let window = window_of(app, id);
        if let Some(next) = still_shown(app, &window, id) {
            if let (Ok(page), Some(host)) = (view(app, &next), app.get_window(&window)) {
                take_front(app, &host, &page);
            }
        }
    }
    Ok(())
}

/// A page of this window that is still on screen, other than `except`.
fn still_shown(app: &AppHandle, window: &str, except: &str) -> Option<String> {
    let b = app.state::<Browser>();
    let pages = b.pages();
    pages
        .values()
        .find(|page| {
            page.hidden.is_none() && page.id != except && window_of(app, &page.id) == window
        })
        .map(|page| page.id.clone())
}

/// Whether Nagi's own interface has the keyboard, so a field being written in keeps it.
fn keyboard_in_ui(app: &AppHandle, window: &Window) -> bool {
    #[cfg(windows)]
    {
        let label = crate::windowing::ui_of(window.label());
        let Some(ui) = app.get_webview(&label) else {
            return true;
        };
        let (tx, rx) = mpsc::channel();
        let _ = engine::with_host(&ui, move |host| {
            let typed = host.is_some_and(crate::frame::native::has_keyboard);
            let _ = tx.send(typed);
        });
        rx.recv_timeout(Duration::from_millis(200)).unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window);
        true
    }
}

/// The tab whose page was last put in front, so a sheet that closes can give it back.
static FRONT_TAB: Mutex<Option<String>> = Mutex::new(None);

/// Makes this page the one extensions see as in front. The keyboard stays in Nagi's fields
/// when someone is writing there: the page's window is activated, then the interface takes
/// the keys back. The pages' profile still counts that page as last focused.
pub(crate) fn take_front(app: &AppHandle, window: &Window, page: &Webview) {
    if let Some(id) = page.label().strip_prefix("tab-") {
        *FRONT_TAB.lock().unwrap_or_else(|e| e.into_inner()) = Some(id.to_owned());
    }
    // Only a password manager asks which page that is. Without one nothing takes the keyboard,
    // not even for a moment.
    if !crate::passwords::has_manager(app) {
        return;
    }
    let ui_typed = keyboard_in_ui(app, window);
    let _ = page.set_focus();
    if ui_typed {
        let label = crate::windowing::ui_of(window.label());
        if let Some(ui) = app.get_webview(&label) {
            let _ = ui.set_focus();
        }
    }
}

/// The page extensions should treat as in front, after a sheet of Nagi's own has closed.
pub(crate) fn front_again(app: &AppHandle) {
    let window = MAIN_WINDOW;
    let Some(host) = app.get_window(window) else {
        return;
    };
    let wanted = FRONT_TAB.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let shown: Vec<String> = {
        let b = app.state::<Browser>();
        let pages = b.pages();
        pages
            .values()
            .filter(|page| page.hidden.is_none() && window_of(app, &page.id) == window)
            .map(|page| page.id.clone())
            .collect()
    };
    let id = wanted
        .filter(|id| shown.iter().any(|one| one == id))
        .or_else(|| shown.into_iter().next());
    if let Some(id) = id {
        if let Ok(page) = view(app, &id) {
            take_front(app, &host, &page);
        }
    }
}
/// The tabs with a page whose home is this window.
fn in_window(app: &AppHandle, window: &str) -> Vec<String> {
    let mut ids: Vec<_> = app.state::<Browser>().pages().keys().cloned().collect();
    ids.retain(|id| window_of(app, id) == window);
    ids
}
/// Hides every page of a window that is not hidden yet. The caller holds the gate.
pub(crate) fn hide_in(app: &AppHandle, window: &str) -> Result<()> {
    let mut ids = in_window(app, window);
    let b = app.state::<Browser>();
    ids.retain(|id| b.pages().get(id).is_some_and(|p| p.hidden.is_none()));
    for id in ids {
        hide(app, &id)?
    }
    Ok(())
}
pub(crate) fn live_in(app: &AppHandle, window: &str) -> Vec<Runtime> {
    let ids = in_window(app, window);
    let b = app.state::<Browser>();
    let pages = b.pages();
    ids.iter().filter_map(|id| pages.get(id).cloned()).collect()
}
/// Moves every page whose tab is in another window now over to it, out of sight until that
/// window shows it. The caller holds the gate.
pub(crate) fn settle_pages(app: &AppHandle) {
    let ids: Vec<_> = app.state::<Browser>().pages().keys().cloned().collect();
    for id in ids {
        // A window that is still being made gets its pages once it is there. Until then they
        // must not stay in one that is about to go.
        let home = app.get_window(&window_of(app, &id));
        let home = home.or_else(|| app.get_window(MAIN_WINDOW));
        let (Ok(w), Some(home)) = (view(app, &id), home) else {
            continue;
        };
        if w.window().label() == home.label() {
            continue;
        }
        let _ = hide(app, &id);
        // One that cannot move is made again where it belongs.
        if crate::apps::move_to(app, &w, &home).is_err() {
            let _ = destroy(app, &id);
        }
    }
}
pub(crate) fn project_of_tab(app: &AppHandle, id: &str) -> Option<String> {
    let tab = tab(&app.state::<Store>(), id).ok()?;
    Some(tab.workspace_id)
}
/// Changes which project a window shows.
pub(crate) fn activate(app: &AppHandle, window: &str, next: Option<String>) -> Result<()> {
    let b = app.state::<Browser>();
    let mut gate = b.gate();
    hide_in(app, window)?;
    gate.set(window, next);
    Ok(())
}
/// The project whose pages may be on screen in the main window.
pub(crate) fn open_workspace(app: &AppHandle) -> Option<String> {
    let b = app.state::<Browser>();
    let gate = b.gate();
    gate.of(MAIN_WINDOW).map(str::to_owned)
}
pub(crate) fn forget(app: &AppHandle, workspace: &str) -> Result<()> {
    let b = app.state::<Browser>();
    let mut gate = b.gate();
    crate::windowing::forget_workspace(app, gate.forget(workspace));
    b.flush();
    let ids: Vec<_> = b
        .pages()
        .values()
        .filter(|p| p.workspace_id == workspace)
        .map(|p| p.id.clone())
        .collect();
    for id in ids {
        close_page(app, &id)?
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_hide_all(app: AppHandle, window: Window) -> Result<()> {
    activate(&app, window.label(), None)
}
#[tauri::command(async)]
pub fn browser_hide(app: AppHandle, window: Window, id: String) -> Result<()> {
    let b = app.state::<Browser>();
    let _gate = b.gate();
    // A pane that lets go of a tab after it went to another window has nothing to hide.
    if window_of(&app, &id) == window.label() {
        hide(&app, &id)?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_set_bounds(
    app: AppHandle,
    window: Window,
    id: String,
    bounds: Bounds,
) -> Result<()> {
    let b = app.state::<Browser>();
    let _gate = b.gate();
    let visible = b.pages().get(&id).is_some_and(|p| p.hidden.is_none());
    if visible && window_of(&app, &id) == window.label() {
        view(&app, &id)?.set_bounds(bounds.rect()?)?;
        crate::frame::fit_corners(&app, &id);
    }
    Ok(())
}
// The Tauri globals are non-configurable. Security is enforced natively by
// the UI-only capability and command guard, with WebMessage disabled as well.
// These page observations are advisory and cannot trigger a privileged action.
const PAGE_INIT: &str = r#"(() => {
  let edited = false;
  const markEdited = () => { edited = true };
  addEventListener('input', markEdited, true);
  addEventListener('change', markEdited, true);
  const tracks = new Set();
  const hasMedia = () =>
    [...tracks].some(t => t.readyState === 'live') ||
    [...document.querySelectorAll('video,audio')].some(e => e.srcObject?.active);
  Object.defineProperty(window, '__nagiIdle', { get() {
    return {
      sleep: !hasMedia(),
      discard: !edited && !document.querySelector('iframe') && !hasMedia(),
    };
  }});
  for (const method of ['getUserMedia', 'getDisplayMedia']) {
    const devices = navigator.mediaDevices;
    if (!devices?.[method]) continue;
    const request = devices[method].bind(devices);
    devices[method] = async (...args) => {
      const stream = await request(...args);
      for (const t of stream.getTracks()) tracks.add(t);
      return stream;
    };
  }
  try {
    if (window === window.top) {
      let anchor = null;
      let lastWidth = innerWidth;
      let scrollTimer = 0;
      let dirty = false;
      let resizeRaf = 0;
      let restoringUntil = 0;
      let lastResizeAt = 0;
      let obsTimer = 0;
      const BLOCK = new Set([
        'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'PRE',
        'BLOCKQUOTE', 'TR', 'DT', 'DD', 'FIGCAPTION', 'TD', 'TH',
      ]);
      const isFixed = el => {
        for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
          const p = getComputedStyle(n).position;
          if (p === 'fixed' || p === 'sticky') return true;
        }
        return false;
      };
      const hold = (el, top) => (
        typeof WeakRef === 'function'
          ? { ref: new WeakRef(el), el: null, top }
          : { ref: null, el, top }
      );
      const pickAnchor = () => {
        if (scrollY <= 1) { anchor = null; return; }
        const h = innerHeight || 0;
        const w = innerWidth || 0;
        if (h < 32 || w < 32 || typeof document.elementsFromPoint !== 'function') return;
        const y0 = Math.min(72, Math.max(24, Math.round(h * 0.12)));
        const maxH = Math.min(h * 2, (document.documentElement?.scrollHeight || 0) * 0.5);
        let fallback = null;
        let partial = null;
        for (const dy of [0, 28, 56]) {
          const y = Math.min(h - 4, y0 + dy);
          for (const fx of [0.5, 0.35, 0.65]) {
            const hit = document.elementsFromPoint(Math.round(w * fx), y) || [];
            for (const el of hit) {
              if (!el || el === document.body || el === document.documentElement) continue;
              if (isFixed(el)) continue;
              const r = el.getBoundingClientRect();
              if (r.height <= 0 || r.width <= 0) continue;
              if (BLOCK.has(el.tagName)) {
                if (r.top >= -4 || r.bottom >= h * 0.4) {
                  anchor = hold(el, r.top);
                  return;
                }
                if (!partial) partial = { el, top: r.top };
                break;
              }
              if (!fallback && r.height < maxH && (el.textContent || '').trim().length > 0) {
                fallback = { el, top: r.top };
              }
            }
          }
        }
        const chosen = partial || fallback;
        if (chosen) anchor = hold(chosen.el, chosen.top);
      };
      const cancelRestore = () => {
        restoringUntil = 0;
        if (resizeRaf) { cancelAnimationFrame(resizeRaf); resizeRaf = 0; }
      };
      for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
        addEventListener(ev, cancelRestore, { passive: true, capture: true });
      }
      addEventListener('scroll', () => {
        if (performance.now() < restoringUntil) return;
        if (!scrollTimer) {
          try { pickAnchor(); } catch {}
          scrollTimer = setTimeout(() => {
            scrollTimer = 0;
            if (dirty) {
              dirty = false;
              try { pickAnchor(); } catch {}
            }
          }, 120);
        } else {
          dirty = true;
        }
      }, { passive: true });
      addEventListener('resize', () => {
        const w = innerWidth;
        if (w === lastWidth) return;
        lastWidth = w;
        lastResizeAt = performance.now();
        if (!anchor) return;
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          try {
            const el = anchor?.ref ? anchor.ref.deref() : anchor?.el;
            if (!el || !el.isConnected) { anchor = null; return; }
            const r = el.getBoundingClientRect();
            if (r.width <= 0 && r.height <= 0) return;
            const delta = r.top - anchor.top;
            if (Math.abs(delta) > 1) {
              restoringUntil = performance.now() + 150;
              try { scrollBy({ top: delta, behavior: 'instant' }); }
              catch { scrollBy(0, delta); }
            }
          } catch {}
        });
      }, { passive: true });
      if (typeof ResizeObserver === 'function') {
        const obs = new ResizeObserver(() => {
          if (innerWidth !== lastWidth) return;
          const now = performance.now();
          if (now < restoringUntil || now - lastResizeAt < 250) return;
          if (!obsTimer) {
            obsTimer = setTimeout(() => {
              obsTimer = 0;
              const t = performance.now();
              if (innerWidth === lastWidth && t >= restoringUntil && t - lastResizeAt >= 250) {
                try { pickAnchor(); } catch {}
              }
            }, 150);
          }
        });
        const attach = () => {
          if (document.documentElement) obs.observe(document.documentElement);
        };
        if (document.documentElement) attach();
        else addEventListener('DOMContentLoaded', attach, { once: true });
      }
    }
  } catch {}
})()"#;

/// A page that begins at once, with the size it is going to have: its scripts ask for that early.
fn create(app: &AppHandle, t: &Tab, place: Option<Rect>) -> Result<Webview> {
    #[cfg(feature = "cef")]
    crate::cef::migrate::apply_if_pending(app);
    let moved = crate::preview::again(app, &t.url);
    let url = web_url(moved.as_deref().unwrap_or(&t.url))?;
    let id = t.id.clone();
    let handle = app.clone();
    let instance = app.state::<Browser>().next_instance();

    let mut builder = WebviewBuilder::new(format!("tab-{id}"), engine::first(&url))
        .data_directory(engine::profile(&app.state::<Store>().1, "pages"))
        // The same for every page, or the engine refuses to share the profile.
        .browser_extensions_enabled(true)
        .focused(false)
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        .on_navigation(|u| web_url(u.as_str()).is_ok())
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .initialization_script(PAGE_INIT)
        .on_document_title_changed(move |_, title| {
            if crate::engine::is_placeholder_title(&title) {
                return;
            }
            let clean: String = title.chars().take(512).collect();
            let mut history_update = None;
            update_instance(&handle, &id, instance, |p| {
                p.title = clean.clone();
                if !p.preview
                    && !p.warning
                    && !clean.is_empty()
                    && p.last_history_url.as_deref() == Some(p.url.as_str())
                {
                    history_update = Some(p.url.clone());
                }
            });
            if let Some(url) = history_update {
                if history_enabled(&handle) {
                    handle
                        .state::<Browser>()
                        .enqueue_write(&handle, WriteOp::HistoryTitle { url, title: clean });
                }
            }
        });
    if let Some(args) = pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let home = app.get_window(&window_of(app, &t.id)).ok_or_else(missing)?;
    let list = || {
        app.state::<Browser>()
            .pages()
            .insert(t.id.clone(), Runtime::new(t, instance))
    };
    // Chromium's page is on its way before this has a view of it.
    if engine::CHROMIUM {
        list();
    }
    let w = engine::add_child(
        &home,
        native::prepare(builder, app, t, instance),
        place.map_or_else(|| LogicalPosition::new(-100., -100.).into(), |r| r.position),
        place.map_or_else(|| LogicalSize::new(1., 1.).into(), |r| r.size),
    )
    .inspect_err(|_| {
        app.state::<Browser>().pages().remove(&t.id);
    })?;
    let init = (|| -> Result<()> {
        w.hide()?;
        if !engine::CHROMIUM {
            list();
        }
        native::begin(&w, app, t, instance, url)
    })();
    if let Err(e) = init {
        app.state::<Browser>().pages().remove(&t.id);
        let _ = w.hide();
        let _ = w.close();
        return Err(e);
    }
    Ok(w)
}
/// Has a page in the window that shows it, also when that asks before the page was moved over.
/// False when it cannot be moved, and then it is made again.
fn arrives(app: &AppHandle, id: &str, page: &Webview, window: &Window) -> bool {
    page.window().label() == window.label()
        || (hide(app, id).is_ok() && crate::apps::move_to(app, page, window).is_ok())
}
#[tauri::command(async)]
pub fn browser_show(
    app: AppHandle,
    window: Window,
    id: String,
    bounds: Bounds,
    // Under the interface, which brings it up once it has drawn.
    under: Option<bool>,
) -> Result<bool> {
    let under = under.unwrap_or(false);
    let rect = bounds.rect()?;
    let b = app.state::<Browser>();
    let gate = b.gate();
    if b.is_closing(&id) {
        return Err(missing());
    }
    let store = app.state::<Store>();
    let t = tab(&store, &id)?;
    // A tab is in one window. One that was just carried away is not brought back by this.
    if gate.of(window.label()) != Some(&t.workspace_id) || window_of(&app, &id) != window.label() {
        return Err(missing());
    }
    let has_page = b.pages().contains_key(&id);
    let (w, created) = match (has_page, view(&app, &id)) {
        (true, Ok(w)) if arrives(&app, &id, &w, &window) => (w, false),
        (_, stale) => {
            if let Ok(stale) = stale {
                let _ = stale.hide();
                let _ = stale.close();
            }
            b.pages().remove(&id);
            (create(&app, &t, Some(rect))?, true)
        }
    };
    if b.is_closing(&id) {
        let _ = destroy(&app, &id);
        return Err(missing());
    }
    // Mark shown before resuming/showing so an in-flight TrySuspend that
    // completes now or afterwards immediately calls Resume().
    let back;
    let prev_hidden = {
        let mut pages = b.pages();
        let Some(page) = pages.get_mut(&id) else {
            drop(pages);
            let _ = destroy(&app, &id);
            return Err(missing());
        };
        let prev = page.hidden;
        page.wake(true);
        back = std::mem::take(&mut page.left);
        prev
    };
    // Its tab was closed while it still downloaded something, and has been opened again.
    if back {
        let _ = native::mute(&w, t.muted || t.volume == 0);
    }
    let shown = native::action(&w, native::Action::Resume)
        .and_then(|()| Ok(w.set_bounds(rect)?))
        .and_then(|()| {
            if under {
                crate::frame::slide_under(app.clone(), id.clone(), true);
            } else {
                // Before the page, which would otherwise be square for a moment.
                crate::frame::fit_corners(&app, &id);
            }
            Ok(w.show()?)
        });
    if shown.is_ok() {
        // After it is on screen, so hiding the page before does not leave that one in front.
        take_front(&app, &window, &w);
    }
    if let Err(e) = shown {
        if created {
            let _ = destroy(&app, &id);
        } else if let Some(prev) = prev_hidden {
            if let Some(page) = b.pages().get_mut(&id) {
                page.hidden = Some(prev);
            }
        }
        return Err(e);
    }
    if b.is_closing(&id) {
        let _ = destroy(&app, &id);
        return Err(missing());
    }
    // Another page of its site may have been given another size meanwhile.
    tools::fit_zoom(&app, &id);
    let snapshot = b.pages().get(&id).cloned();
    let drawn = snapshot.as_ref().is_some_and(|page| page.drawn);
    if let Some(snapshot) = snapshot {
        tell_about(&app, &id, "browser:tab", snapshot);
    }
    store.conn().execute(
        "UPDATE tabs SET last_active_at=? WHERE id=?",
        rusqlite::params![now_ms(), id],
    )?;
    Ok(drawn)
}
/// Loads a tab's page without showing it, laid out for the place the page `beside` has.
#[tauri::command(async)]
pub fn browser_prepare(app: AppHandle, window: Window, id: String, beside: String) -> Result<()> {
    let b = app.state::<Browser>();
    let gate = b.gate();
    if b.is_closing(&id) || b.pages().contains_key(&id) {
        return Ok(());
    }
    let t = tab(&app.state::<Store>(), &id)?;
    if gate.of(window.label()) != Some(&t.workspace_id) {
        return Err(missing());
    }
    let place = view(&app, &beside).and_then(|page| Ok(page.bounds()?));
    create(&app, &t, place.ok())?;
    tools::fit_zoom(&app, &id);
    Ok(())
}
#[tauri::command(async)]
pub fn browser_navigate(app: AppHandle, id: String, url: String) -> Result<()> {
    let url = web_url(&url)?;
    let b = app.state::<Browser>();
    let gate = b.gate();
    if b.is_closing(&id) {
        return Err(missing());
    }
    let store = app.state::<Store>();
    let t = tab(&store, &id)?;
    if !gate.shows(&t.workspace_id) {
        return Err(missing());
    }
    if let Ok(w) = view(&app, &id) {
        if let Some(page) = b.pages().get_mut(&id) {
            page.wake(false);
        }
        native::action(&w, native::Action::Resume)?;
        // The address that is already open is a reload to the reader, who keeps
        // their place. An address with a # names a place of its own.
        if t.url == url.as_str() && url.fragment().is_none() {
            let _ = save_scroll(&app, &id).recv_timeout(Duration::from_millis(300));
            b.flush();
            let place = tab(&store, &id)?.scroll_y;
            if let Some(page) = b.pages().get_mut(&id) {
                page.restore = place;
            }
        }
        w.navigate(url)?
    } else {
        b.flush();
        store.conn().execute(
            "UPDATE tabs SET url=?,title='',scroll_y=0 WHERE id=?",
            [url.as_str(), &id],
        )?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_back(app: AppHandle, id: String) -> Result<()> {
    native::action(&view(&app, &id)?, native::Action::Back)
}
#[tauri::command(async)]
pub fn browser_forward(app: AppHandle, id: String) -> Result<()> {
    native::action(&view(&app, &id)?, native::Action::Forward)
}
#[tauri::command(async)]
pub fn browser_stop(app: AppHandle, id: String) -> Result<()> {
    native::action(&view(&app, &id)?, native::Action::Stop)
}
#[tauri::command(async)]
pub fn browser_reload(app: AppHandle, id: String) -> Result<()> {
    view(&app, &id)?.reload()?;
    Ok(())
}
#[tauri::command(async)]
pub fn browser_focus(app: AppHandle, id: String) -> Result<()> {
    let visible = app
        .state::<Browser>()
        .pages()
        .get(&id)
        .is_some_and(|p| p.hidden.is_none());
    if visible {
        view(&app, &id)?.set_focus()?
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_focus_ui(webview: Webview) -> Result<()> {
    webview.set_focus()?;
    Ok(())
}
#[tauri::command(async)]
pub fn browser_snapshot(app: AppHandle, id: String) -> Result<Option<String>> {
    native::snapshot(&view(&app, &id)?)
}
/// A smaller picture, to stand in for a page that is not there yet when its tab is chosen.
#[tauri::command(async)]
pub fn browser_keepsake(app: AppHandle, id: String) -> Result<Option<String>> {
    native::snapshot(&view(&app, &id)?)
}
/// As much as a page of a notebook quotes.
const MAX_PASSAGE_CHARS: usize = 20_000;

/// Read like any page: apart from its scripts, and without what is in its fields.
#[tauri::command(async)]
pub fn browser_capture_selection(app: AppHandle, id: String) -> Result<Option<Value>> {
    let workspace_id = app
        .state::<Browser>()
        .pages()
        .get(&id)
        .ok_or_else(missing)?
        .workspace_id
        .clone();
    let Some(capture) = read::browser_read(app, workspace_id, id, read::ReadScope::Selection)?
    else {
        return Ok(None);
    };
    let (text, cut) = capture.as_text(MAX_PASSAGE_CHARS);
    Ok(Some(json!({
        "tabId": capture.tab_id,
        "text": text,
        "truncated": cut || capture.omitted.truncated,
        "source": capture.source,
    })))
}
fn suspend_policy(minutes: u64, env_seconds: Option<&str>) -> (Duration, Option<Duration>) {
    if let Some(secs) = env_seconds
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&s| (1..=86_400).contains(&s))
    {
        return (
            Duration::from_secs(secs.min(2)),
            Some(Duration::from_secs(secs)),
        );
    }
    let threshold = (minutes > 0).then(|| Duration::from_secs(minutes.saturating_mul(60)));
    (Duration::from_secs(15), threshold)
}

/// How long a page of a project that no window shows stays awake: long enough to go there and
/// back again, and never longer than the person lets any other page.
const AWAY: Duration = Duration::from_secs(5 * 60);
fn sleeps_after(threshold: Option<Duration>, shown: bool) -> Option<Duration> {
    threshold.map(|limit| if shown { limit } else { limit.min(AWAY) })
}

pub fn start(app: AppHandle) {
    tabs::forget_previews(&app.state::<Store>());
    tools::start_zoom(&app);
    let env_seconds = std::env::var("NAGI_SUSPEND_AFTER_SECONDS").ok();
    let (poll, _) = suspend_policy(0, env_seconds.as_deref());
    std::thread::spawn(move || {
        let mut last_expire = Instant::now();
        loop {
            std::thread::sleep(poll);
            let prefs = app
                .try_state::<crate::prefs::PrefsState>()
                .map(|p| p.get())
                .unwrap_or_default();
            if prefs.privacy.history_days > 0 && last_expire.elapsed() >= Duration::from_secs(3_600)
            {
                let _ = crate::history::expire(&app.state::<Store>(), prefs.privacy.history_days);
                last_expire = Instant::now();
            }
            let b = app.state::<Browser>();
            let pages: Vec<_> = b.pages().values().cloned().collect();
            if pages.is_empty() {
                continue;
            }
            let minutes = prefs.suspend_after_minutes;
            let (_, threshold) = suspend_policy(minutes, env_seconds.as_deref());
            let shown = b.gate().shown();
            for page in pages {
                let id = page.id.clone();
                let threshold = sleeps_after(threshold, shown.contains(&page.workspace_id));
                if page.hidden.is_none() {
                    if page.live {
                        save_scroll(&app, &id);
                    }
                    continue;
                }
                match page.idle_action(threshold) {
                    IdleAction::None => {}
                    IdleAction::Suspend => {
                        let Ok(w) = view(&app, &id) else { continue };
                        let Ok(probe) = script(&w, "window.__nagiIdle") else {
                            continue;
                        };
                        if probe["sleep"] != true {
                            continue;
                        }
                        let can_discard = probe["discard"] == true;
                        let _gate = b.gate();
                        let attempt = b
                            .pages()
                            .get_mut(&id)
                            .filter(|p| p.instance == page.instance)
                            .and_then(|p| p.begin_suspend(page.hidden, can_discard));
                        if let Some(generation) = attempt {
                            let _ = native::suspend(
                                &w,
                                app.clone(),
                                id,
                                page.instance,
                                generation,
                                prefs.performance.save_memory,
                            );
                        }
                    }
                    // Asleep it still downloads, and without its page it would not.
                    IdleAction::Discard if crate::downloads::holds(&format!("tab-{id}")) => {}
                    IdleAction::Discard => {
                        let _gate = b.gate();
                        let snapshot = b
                            .pages()
                            .get(&id)
                            .filter(|p| {
                                p.instance == page.instance
                                    && p.hidden == page.hidden
                                    && p.idle_action(threshold) == IdleAction::Discard
                            })
                            .cloned();
                        if let Some(mut snapshot) = snapshot {
                            b.flush();
                            let _ = destroy(&app, &id);
                            snapshot.live = false;
                            snapshot.drawn = false;
                            tell_about(&app, &id, "browser:tab", snapshot);
                        }
                    }
                }
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy() {
        for s in [
            "file:///C:/",
            "javascript:1",
            "data:text/html,x",
            "mailto:x",
            "tauri://localhost",
            "http://tauri.localhost./",
            "http://sub.tauri.localhost/",
            "https://ipc.localhost",
            "https://a.ipc.localhost/",
            "http://a.asset.localhost/",
            "http://localhost:5317",
            "http://sub.localhost:5317/",
            "http://127.0.0.1:5317",
            "http://127.0.0.2:5317/",
            "http://0.0.0.0:5317/",
            "http://[::1]:5317/",
            "http://[::ffff:127.0.0.1]:5317/",
            "nagi:newtab",
        ] {
            assert!(web_url(s).is_err(), "{s}")
        }
        for s in ["https://example.invalid", "http://127.0.0.1:8080/"] {
            assert!(web_url(s).is_ok())
        }
    }

    #[test]
    fn suspend_policy_env_override_is_bounded() {
        assert_eq!(
            suspend_policy(30, None),
            (Duration::from_secs(15), Some(Duration::from_secs(1800)))
        );
        assert_eq!(suspend_policy(0, None), (Duration::from_secs(15), None));
        assert_eq!(
            suspend_policy(30, Some("10")),
            (Duration::from_secs(2), Some(Duration::from_secs(10)))
        );
        assert_eq!(
            suspend_policy(30, Some("1")),
            (Duration::from_secs(1), Some(Duration::from_secs(1)))
        );
        for bad in ["0", "-5", "abc", "999999"] {
            assert_eq!(
                suspend_policy(30, Some(bad)),
                (Duration::from_secs(15), Some(Duration::from_secs(1800))),
                "{bad}"
            );
        }
    }

    #[test]
    fn pages_of_projects_out_of_sight_sleep_sooner() {
        let half_an_hour = Some(Duration::from_secs(1_800));
        assert_eq!(sleeps_after(half_an_hour, true), half_an_hour);
        assert_eq!(sleeps_after(half_an_hour, false), Some(AWAY));
        let minute = Some(Duration::from_secs(60));
        assert_eq!(sleeps_after(minute, false), minute);
        assert_eq!(sleeps_after(None, false), None, "never means never");
    }

    #[test]
    fn idle_decision_sleeps_at_threshold_and_discards_at_double() {
        let limit = Some(Duration::from_secs(60));
        let s = Duration::from_secs;
        assert_eq!(
            idle_decision(Some(s(60)), limit, true, false, false),
            IdleAction::Suspend
        );
        assert_eq!(
            idle_decision(Some(s(59)), limit, true, false, false),
            IdleAction::None
        );
        assert_eq!(
            idle_decision(None, limit, true, false, false),
            IdleAction::None
        );
        assert_eq!(
            idle_decision(Some(s(60)), None, true, false, false),
            IdleAction::None
        );
        assert_eq!(
            idle_decision(Some(s(60)), limit, true, true, false),
            IdleAction::None
        );

        // Suspended tabs discard at 2x threshold only when discardable and not busy/preview.
        assert_eq!(
            idle_decision(Some(s(120)), limit, false, false, true),
            IdleAction::Discard
        );
        assert_eq!(
            idle_decision(Some(s(119)), limit, false, false, true),
            IdleAction::None
        );
        assert_eq!(
            idle_decision(Some(s(120)), limit, false, false, false),
            IdleAction::None
        );
        assert_eq!(
            idle_decision(Some(s(120)), limit, false, true, true),
            IdleAction::None
        );
    }

    #[test]
    fn favicon_validation_and_origin_check() {
        let png = |w: u32, h: u32, extra: usize| {
            let mut b = Vec::with_capacity(33 + extra);
            b.extend_from_slice(b"\x89PNG\r\n\x1a\n");
            b.extend_from_slice(&13u32.to_be_bytes());
            b.extend_from_slice(b"IHDR");
            b.extend_from_slice(&w.to_be_bytes());
            b.extend_from_slice(&h.to_be_bytes());
            b.resize(33 + extra, 0);
            b
        };
        assert!(encode_favicon(&png(16, 16, 0))
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR"));
        assert!(encode_favicon(&png(256, 256, 0)).is_some());
        assert!(encode_favicon(&png(1, 1, MAX_FAVICON_BYTES - 33)).is_some());
        assert!(encode_favicon(&png(257, 16, 0)).is_none());
        assert!(encode_favicon(&png(16, 257, 0)).is_none());
        assert!(encode_favicon(&png(0, 16, 0)).is_none());
        assert!(encode_favicon(&png(16, 16, MAX_FAVICON_BYTES - 32)).is_none());
        assert!(encode_favicon(b"<svg/>").is_none());
        assert!(same_origin("https://a.invalid/1", "https://a.invalid/2"));
        assert!(!same_origin("http://a.invalid/", "https://a.invalid/"));
        assert!(!same_origin("http://127.0.0.1:1/", "http://127.0.0.1:2/"));
    }

    #[test]
    fn tab_writer_runs_off_thread_preserves_order_and_flushes() {
        let store = std::sync::Arc::new(Store::in_memory().unwrap());
        store
            .conn()
            .execute_batch(
                "INSERT INTO workspaces (id, name, created_at, last_opened_at) VALUES ('w','W',1,1);
                 INSERT INTO tabs (id, workspace_id, url, title, position, last_active_at)
                 VALUES ('t1','w','https://a.invalid/','A',0,1);",
            )
            .unwrap();
        let caller = std::thread::current().id();
        let worker_id = std::sync::Arc::new(Mutex::new(None));
        let writer = TabWriter::default();
        let start = || {
            let (s, wid) = (store.clone(), worker_id.clone());
            Box::new(move |op| {
                *wid.lock().unwrap() = Some(std::thread::current().id());
                apply_write(&s, op);
            }) as Box<dyn FnMut(WriteOp) + Send>
        };
        for op in [
            WriteOp::Scroll {
                id: "t1".into(),
                url: "https://a.invalid/".into(),
                scroll_y: 120.0,
            },
            WriteOp::Meta {
                id: "t1".into(),
                url: "https://b.invalid/".into(),
                title: "B".into(),
            },
            WriteOp::Scroll {
                id: "t1".into(),
                url: "https://b.invalid/".into(),
                scroll_y: 42.0,
            },
            // Read before the move to b, so it must not be stored for b.
            WriteOp::Scroll {
                id: "t1".into(),
                url: "https://a.invalid/".into(),
                scroll_y: 800.0,
            },
            WriteOp::Meta {
                id: "t1".into(),
                url: "https://b.invalid/".into(),
                title: "B final".into(),
            },
        ] {
            writer.enqueue(op, start);
        }
        writer.shutdown();
        assert_ne!(*worker_id.lock().unwrap(), Some(caller));
        let row: (String, String, f64) = store
            .conn()
            .query_row(
                "SELECT url, title, scroll_y FROM tabs WHERE id='t1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("https://b.invalid/".into(), "B final".into(), 42.0));
    }

    fn runtime() -> Runtime {
        let t = Tab {
            id: "t1".into(),
            workspace_id: "w".into(),
            url: "https://example.invalid/".into(),
            title: "Example".into(),
            position: 0,
            pinned: false,
            scroll_y: 0.0,
            last_active_at: 1,
            group_id: None,
            volume: 100,
            muted: false,
            preview: false,
        };
        Runtime::new(&t, 1)
    }

    #[test]
    fn suspend_show_and_close_guard_lifecycle() {
        let mut page = runtime();
        page.loading = false;
        let hidden = page.hidden;
        let g1 = page.begin_suspend(hidden, true).unwrap();
        assert!(page.discardable);
        assert_eq!(page.begin_suspend(hidden, true), None);

        // Shown while TrySuspend is in flight -> must resume and stay live.
        page.wake(true);
        assert_eq!(page.finish_suspend(g1, true), SuspendAction::ResumeNeeded);
        assert!(page.hidden.is_none() && page.live && !page.discardable);

        // History prevents discarding, while still allowing sleep.
        let now = Instant::now();
        page.mark_hidden(now);
        page.can_go_back = true;
        let g2 = page.begin_suspend(Some(now), true).unwrap();
        assert!(!page.discardable);
        assert_eq!(page.finish_suspend(g2, true), SuspendAction::Suspended);
        assert!(!page.live);
        assert_eq!(page.idle_action(Some(Duration::ZERO)), IdleAction::None);

        // Preview tabs are never discarded either.
        page.preview = true;
        page.discardable = true;
        assert_eq!(page.idle_action(Some(Duration::ZERO)), IdleAction::None);

        let browser = Browser::default();
        {
            let _guard = browser.begin_close("t1");
            assert!(browser.is_closing("t1"));
        }
        assert!(!browser.is_closing("t1"));
        assert!(browser.next_instance() < browser.next_instance());
    }

    #[test]
    fn a_page_that_is_loading_or_returning_does_not_lose_its_place() {
        let now = Instant::now();
        let mut page = runtime();
        page.loading = true;
        assert!(!page.chosen(0., now));
        assert!(page.chosen(40., now));
        page.loading = false;
        page.returning = Some(now + Duration::from_secs(1));
        assert!(!page.chosen(0., now));
        assert!(page.chosen(0., now + Duration::from_secs(2)));
        page.returning = None;
        assert!(page.chosen(0., now));
    }

    #[test]
    fn tab_writer_records_history_visits_and_title_updates_in_order() {
        let store = std::sync::Arc::new(Store::in_memory().unwrap());
        let writer = TabWriter::default();
        let start = || {
            let s = store.clone();
            Box::new(move |op| apply_write(&s, op)) as Box<dyn FnMut(WriteOp) + Send>
        };
        for op in [
            WriteOp::HistoryVisit {
                url: "https://example.invalid/a".into(),
                title: String::new(),
                visited_at: 1_000,
            },
            WriteOp::HistoryTitle {
                url: "https://example.invalid/a".into(),
                title: "Page A".into(),
            },
            WriteOp::HistoryVisit {
                url: "https://example.invalid/a".into(),
                title: "Page A".into(),
                visited_at: 2_000,
            },
        ] {
            writer.enqueue(op, start);
        }
        writer.shutdown();
        let page = crate::history::list(&store, None, None, None, None, None).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.entries[0].title, "Page A");
        assert_eq!(page.entries[0].visit_count, 2);
        assert_eq!(page.entries[0].visited_at, 2_000);
    }
}
