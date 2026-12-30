//! Nagi's own windows beside the main one: tabs that were pulled out of it, and Browse,
//! Research or Build in a window of its own.
//!
//! Every such window has a trusted interface, as the main one has. Each tab is in exactly one
//! window, and so is each of the three modes, so that nothing is ever edited in two places.
//! Tabs that were not taken anywhere are where Browse is.

#[cfg(windows)]
mod ghost;
#[cfg(not(windows))]
mod ghost {
    pub use crate::frame::Area;
    #[derive(Clone)]
    #[allow(dead_code)]
    pub struct Picture {
        pub width: i32,
        pub height: i32,
        pub pixels: Vec<[u8; 4]>,
        pub grip: (i32, i32),
        pub card: Area,
        pub radius: i32,
    }
    #[derive(Clone)]
    #[allow(dead_code)]
    pub struct Goal {
        pub window: String,
        pub area: Area,
        pub color: [u8; 3],
        pub scale: f64,
        pub middle: bool,
        pub moves: bool,
    }
    #[derive(Default)]
    pub struct Ghost;
    impl Ghost {
        pub fn show(&self, _picture: Picture, _at: (i32, i32)) {}
        pub fn again(&self, _picture: Picture) {}
        pub fn to(&self, _at: (i32, i32)) {}
        pub fn grow(&self, _goal: Goal) {}
        pub fn uncover(&self, _window: &str) {}
        pub fn gone(&self) {}
    }
}
pub mod incognito;

use crate::{
    browser::{self, Browser},
    error::{AppError, Result},
    frame::{self, Area},
    store::Store,
    MAIN_WINDOW, UI_WEBVIEW,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{
    webview::WebviewBuilder, window::WindowBuilder, AppHandle, Emitter, LogicalPosition, Manager,
    WebviewUrl, Window, WindowEvent,
};

/// More than anyone needs, and few enough that a mistake cannot fill the computer.
const MOST: usize = 12;
/// How long an interface gets to save before its window goes regardless.
const LEAVE_LIMIT: Duration = Duration::from_secs(4);
/// Starting an engine keeps the main thread for seconds on a slow computer. What waits for that
/// thread gives up only after this long, or the tab would jump back to where it came from.
const BUSY_LIMIT: Duration = Duration::from_secs(20);
/// How long a new window may take to draw itself before it is seen as it is.
const DRAW_LIMIT: Duration = Duration::from_secs(15);
/// How long the old window gets to show another page, as nothing moves while the new one starts.
const FIRST_LIMIT: Duration = Duration::from_millis(250);
/// How long all of them get when Nagi itself closes, which has a limit of its own.
const HOME_LIMIT: Duration = Duration::from_millis(2500);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Browse,
    Research,
    Build,
}

/// What is taken out into a window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum What {
    Tab { id: String },
    Mode { mode: Mode },
}

struct Extra {
    /// None for a window of tabs only.
    mode: Option<Mode>,
    /// The project it began with, and what its interface starts from.
    workspace: String,
    session: Value,
    /// The attempt to close that is under way.
    leaving: Option<u64>,
}

/// Something the pointer carries, and the window it is over that would take it.
struct Carried {
    source: String,
    what: What,
    over: Option<String>,
}

#[derive(Default)]
struct Inner {
    private: incognito::Session,
    open: BTreeMap<String, Extra>,
    /// The tabs that were taken somewhere, by the window they are in.
    homes: HashMap<String, String>,
    /// Where each window takes what is dropped: its tabs, and its modes.
    bars: HashMap<String, Bars>,
    carried: Option<Carried>,
    /// Modes that are back in the main window, which has not read yet what they were left with.
    returning: Vec<Mode>,
}

/// In physical pixels of the window.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bars {
    tabs: Option<Spot>,
    modes: Option<Spot>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Spot {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// How far beside a bar still counts as on it.
const SLACK: f64 = 14.0;

impl Spot {
    fn holds(&self, x: f64, y: f64) -> bool {
        (self.x - SLACK..self.x + self.width + SLACK).contains(&x)
            && (self.y - SLACK..self.y + self.height + SLACK).contains(&y)
    }
}

impl Inner {
    fn place_of(&self, mode: Mode) -> &str {
        let found = self.open.iter().find(|(_, w)| w.mode == Some(mode));
        found.map_or(MAIN_WINDOW, |(label, _)| label)
    }
    fn home(&self, tab: &str) -> &str {
        match self.homes.get(tab) {
            Some(label) if label == MAIN_WINDOW || self.open.contains_key(label) => label,
            _ => self.place_of(Mode::Browse),
        }
    }
    /// Puts a tab in a window. One that is where it would be anyway is not written down, so
    /// that it goes along with Browse.
    fn settle(&mut self, tab: &str, window: &str) {
        self.homes.remove(tab);
        if self.home(tab) != window {
            self.homes.insert(tab.to_owned(), window.to_owned());
        }
    }
    /// Whether another mode can still leave: the main window keeps one.
    fn can_leave(&self, mode: Mode) -> bool {
        self.place_of(mode) == MAIN_WINDOW
            && self.open.values().filter(|w| w.mode.is_some()).count() < 2
    }
    /// The modes a window may save. What the main window has of one that has just come back is
    /// from before it left.
    fn saves(&self, window: &str) -> Vec<Mode> {
        let mut modes = self.modes(window);
        modes.retain(|mode| window != MAIN_WINDOW || !self.returning.contains(mode));
        modes
    }
    /// Whether a window is there and going to stay.
    fn stays(&self, window: &str) -> bool {
        window == MAIN_WINDOW || self.open.get(window).is_some_and(|w| w.leaving.is_none())
    }
    /// Stops carrying what `gone` says, and returns the window that was about to take it.
    fn put_down(&mut self, gone: impl Fn(&Carried) -> bool) -> Option<Option<String>> {
        self.carried.take_if(|c| gone(c)).map(|c| c.over)
    }
    /// The modes a window has. One of tabs only has none.
    fn modes(&self, window: &str) -> Vec<Mode> {
        [Mode::Browse, Mode::Research, Mode::Build]
            .into_iter()
            .filter(|m| self.place_of(*m) == window)
            .collect()
    }
}

#[derive(Default)]
pub struct Windowing {
    inner: Mutex<Inner>,
    ghost: ghost::Ghost,
    next: AtomicU64,
    /// The same for every interface, or the engine refuses to share their data.
    arguments: Mutex<Option<String>>,
    /// Held while one window's part goes into the saved session. Never taken with `inner` held.
    saving: Mutex<()>,
}

impl Windowing {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn count(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed) + 1
    }
    pub fn remember_arguments(&self, arguments: Option<String>) {
        *self.arguments.lock().unwrap_or_else(|e| e.into_inner()) = arguments;
    }
}

/// Whether a webview is one of Nagi's own interfaces. Pages have other labels, always.
pub fn is_ui(label: &str) -> bool {
    label == UI_WEBVIEW
        || label
            .strip_prefix("ui-")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn ui_of(window: &str) -> String {
    match window.strip_prefix("win-") {
        Some(n) => format!("ui-{n}"),
        None => UI_WEBVIEW.to_owned(),
    }
}

fn gone() -> AppError {
    AppError::NotFound("That window is no longer open.".into())
}

/// The window a tab is in. Everything else that has a page, such as an app, is in the main one.
pub(crate) fn window_of(app: &AppHandle, tab: &str) -> String {
    if let Some(window) = incognito::window_of_page(tab) {
        return window.to_owned();
    }
    let Some(all) = app.try_state::<Windowing>() else {
        return MAIN_WINDOW.to_owned();
    };
    if app.get_webview(&format!("app-{tab}")).is_some() {
        return MAIN_WINDOW.to_owned();
    }
    let inner = all.lock();
    inner.home(tab).to_owned()
}

/// Tells every one of Nagi's interfaces.
pub(crate) fn tell<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: T) {
    for label in app.webviews().into_keys().filter(|label| is_ui(label)) {
        let _ = app.emit_to(label.as_str(), event, payload.clone());
    }
}

/// Tells the interface of one window.
pub(crate) fn tell_window<T: Serialize + Clone>(
    app: &AppHandle,
    window: &str,
    event: &str,
    payload: T,
) {
    let _ = app.emit_to(ui_of(window).as_str(), event, payload);
}

/// Tells every interface but the one that asked.
pub(crate) fn tell_others<T: Serialize + Clone>(asked: &Window, event: &str, payload: T) {
    let (app, own) = (asked.app_handle(), ui_of(asked.label()));
    for label in app.webviews().into_keys() {
        if is_ui(&label) && label != own {
            let _ = app.emit_to(label.as_str(), event, payload.clone());
        }
    }
}

/// A window shows another project. Browse, Research and Build are always in the same one, so
/// the others that have one of them follow, unless this one was only following itself. Tabs in
/// a window of their own stay as they are.
pub(crate) fn project_changed(window: &Window, project: &str, follows: bool) {
    let app = window.app_handle();
    let Some(all) = app.try_state::<Windowing>() else {
        return;
    };
    let labels: Vec<String> = {
        let mut inner = all.lock();
        if let Some(extra) = inner.open.get_mut(window.label()) {
            extra.workspace = project.to_owned();
            if extra.mode.is_none() {
                return;
            }
        }
        if follows {
            return;
        }
        let with_mode = inner.open.iter().filter(|(_, w)| w.mode.is_some());
        let labels = with_mode.map(|(label, _)| label.clone());
        labels.chain([MAIN_WINDOW.to_owned()]).collect()
    };
    for label in labels.iter().filter(|label| *label != window.label()) {
        let to = json!({ "workspaceId": project });
        tell_window(app, label, "windows:project", to);
    }
}

/// Tells the interface that has a tab, which for an app is the main window's.
pub(crate) fn tell_about<T: Serialize + Clone>(
    app: &AppHandle,
    tab: &str,
    event: &str,
    payload: T,
) {
    tell_window(app, &window_of(app, tab), event, payload);
}

/// A tab that a window has made or brought back stays in it.
pub(crate) fn keep_tab(app: &AppHandle, tab: &str, window: &str) {
    if let Some(all) = app.try_state::<Windowing>() {
        all.lock().settle(tab, window);
    }
}

/// What a session keeps for each mode. The rest belongs to the main window.
fn parts(mode: Mode) -> (&'static [&'static str], &'static str) {
    match mode {
        Mode::Browse => (&["activeTabId", "splitTabId"], "browse"),
        Mode::Research => (
            &["research", "openNotebookId", "openNoteId", "notebookFull"],
            "research",
        ),
        Mode::Build => (
            &[
                "openFiles",
                "activeFile",
                "previewUrl",
                "drafts",
                "aside",
                "buildTool",
                "buildFrames",
            ],
            "build",
        ),
    }
}

/// Copies what belongs to a mode from one session to another.
fn carry_over(mode: Mode, from: &Value, to: &mut Value) {
    let (keys, name) = parts(mode);
    for key in keys {
        if let Some(value) = from.get(key) {
            to[*key] = value.clone();
        }
    }
    for shared in ["talks", "panels"] {
        if let Some(value) = from.get(shared).and_then(|all| all.get(name)) {
            if !to[shared].is_object() {
                to[shared] = json!({});
            }
            to[shared][name] = value.clone();
        }
    }
}

/// What to save of a project's session when a window hands its own in: each window decides
/// about the modes it has, and the main one about everything else.
fn merged(modes: &[Mode], main: bool, saved: Option<Value>, state: Value) -> Value {
    let Some(mut saved) = saved else {
        return state;
    };
    if !main {
        for mode in modes {
            carry_over(*mode, &state, &mut saved);
        }
        return saved;
    }
    let mut out = state;
    for mode in [Mode::Browse, Mode::Research, Mode::Build] {
        if !modes.contains(&mode) {
            carry_over(mode, &saved, &mut out);
        }
    }
    out
}

/// Saves a session as the window it comes from may. Tabs in a window of their own have none.
pub(crate) fn save_session(window: &Window, workspace: &str, state: Value) -> Result<()> {
    let app = window.app_handle();
    let store = app.state::<Store>();
    let label = window.label();
    let all = app.state::<Windowing>();
    // From reading what is saved to writing it again, so that two windows that save at once
    // both keep their part.
    let _saving = all.saving.lock().unwrap_or_else(|e| e.into_inner());
    let modes = all.lock().saves(label);
    if modes.is_empty() {
        return Ok(());
    }
    let main = label == MAIN_WINDOW;
    if main && modes.len() == 3 {
        return crate::workspace::keep_session(&store, workspace, &state);
    }
    let saved = crate::workspace::load_session(&store, workspace)?;
    crate::workspace::keep_session(&store, workspace, &merged(&modes, main, saved, state))
}

/// Reads a session. From then on the main window knows what came back to it.
pub(crate) fn load_session(window: &Window, workspace: &str) -> Result<Option<Value>> {
    let app = window.app_handle();
    let all = app.state::<Windowing>();
    let _saving = all.saving.lock().unwrap_or_else(|e| e.into_inner());
    let saved = crate::workspace::load_session(&app.state::<Store>(), workspace)?;
    if window.label() == MAIN_WINDOW {
        all.lock().returning.clear();
    }
    Ok(saved)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    label: String,
    mode: Option<Mode>,
}

/// Every window beside the main one.
fn shown(inner: &Inner) -> Vec<Shown> {
    let one = |(label, w): (&String, &Extra)| Shown {
        label: label.clone(),
        mode: w.mode,
    };
    inner.open.iter().map(one).collect()
}

/// Says that windows have come or gone, or that tabs have changed windows.
fn announce(app: &AppHandle) {
    let now = shown(&app.state::<Windowing>().lock());
    tell(app, "windows:changed", now);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    label: String,
    mode: Option<Mode>,
    workspace_id: String,
    session: Value,
}

/// What the interface that asks is there for. None in the main window.
#[tauri::command(async)]
pub fn window_about(app: AppHandle, window: Window) -> Option<About> {
    let all = app.state::<Windowing>();
    let inner = all.lock();
    let extra = inner.open.get(window.label())?;
    Some(About {
        label: window.label().to_owned(),
        mode: extra.mode,
        workspace_id: extra.workspace.clone(),
        session: extra.session.clone(),
    })
}

#[tauri::command(async)]
pub fn window_list(app: AppHandle) -> Vec<Shown> {
    shown(&app.state::<Windowing>().lock())
}

/// Where this window takes tabs and modes that are carried to it.
#[tauri::command(async)]
pub fn window_bars(app: AppHandle, window: Window, bars: Bars) {
    let all = app.state::<Windowing>();
    all.lock().bars.insert(window.label().to_owned(), bars);
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Begin {
    workspace_id: String,
    session: Value,
    /// The new window's paper, as `#rrggbb`.
    paper: String,
    /// Whether it may grow and fade.
    moves: bool,
}

/// Moves something into a window of its own, beside where it was.
#[tauri::command(async)]
pub fn window_open(app: AppHandle, window: Window, what: What, begin: Begin) -> Result<()> {
    let near = inside(&window)?;
    let scale = window.scale_factor()?;
    let step = (48.0 * scale) as i32;
    let at = match what {
        What::Tab { .. } => (near.left + 2 * step, near.top + step),
        What::Mode { .. } => (
            (near.left + near.right) / 2 + step,
            (near.top + near.bottom) / 2 + step,
        ),
    };
    open(&app, &window, what, &begin, at)?;
    Ok(())
}

/// The inside of a window on the screen, in physical pixels.
fn inside(window: &Window) -> Result<Area> {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        frame::on_window(window, move |hwnd| {
            let _ = tx.send(frame::native::inside(hwnd));
        });
        rx.recv_timeout(BUSY_LIMIT).map_err(|_| gone())
    }
    #[cfg(not(windows))]
    {
        let corner = window.inner_position()?;
        let size = window.inner_size()?;
        Ok(Area {
            left: corner.x,
            top: corner.y,
            right: corner.x + size.width as i32,
            bottom: corner.y + size.height as i32,
        })
    }
}

/// Where a new window goes on a screen, whose usable part is `room`. A tab stays under the
/// pointer at the window's top left, and a mode grows out to all sides.
fn landing(what: &What, at: (i32, i32), size: (i32, i32), scale: f64, room: Area) -> Area {
    let px = |v: f64| (v * scale).round() as i32;
    let edge = px(8.0);
    let width = size.0.min(room.right - room.left - 2 * edge).max(px(520.0));
    let height = size.1.min(room.bottom - room.top - 2 * edge).max(px(420.0));
    let (left, top) = match what {
        What::Tab { .. } => (at.0 - px(76.0), at.1 - px(24.0)),
        What::Mode { .. } => (at.0 - width / 2, at.1 - height / 2),
    };
    let within = |v: i32, low: i32, high: i32| v.min(high).max(low);
    let left = within(left, room.left + edge, room.right - edge - width);
    let top = within(top, room.top + edge, room.bottom - edge - height);
    Area {
        left,
        top,
        right: left + width,
        bottom: top + height,
    }
}

/// The usable part of the screen at a point, and its scale.
fn screen_at(app: &AppHandle, at: (i32, i32)) -> Option<(Area, f64)> {
    let found = app
        .monitor_from_point(f64::from(at.0), f64::from(at.1))
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let area = found.work_area();
    Some((
        Area {
            left: area.position.x,
            top: area.position.y,
            right: area.position.x + area.size.width as i32,
            bottom: area.position.y + area.size.height as i32,
        },
        found.scale_factor(),
    ))
}

fn paper(hex: &str) -> [u8; 3] {
    let value = hex
        .strip_prefix('#')
        .filter(|d| d.len() == 6)
        .and_then(|d| u32::from_str_radix(d, 16).ok())
        .unwrap_or(0x00f5_f5f4);
    let [_, r, g, b] = value.to_be_bytes();
    [r, g, b]
}

/// Opens a window for a tab or a mode, which grows out of what is carried if something is.
fn open(
    app: &AppHandle,
    source: &Window,
    what: What,
    begin: &Begin,
    at: (i32, i32),
) -> Result<String> {
    let all = app.state::<Windowing>();
    let n = all.count();
    let label = format!("win-{n}");
    let from = inside(source)?;
    let source_scale = source.scale_factor()?;
    let (room, scale) = screen_at(app, at).ok_or_else(gone)?;
    let logical = |v: i32| f64::from(v) / source_scale;
    // As large as the window it leaves, but never the whole screen.
    let largest = match what {
        What::Tab { .. } => (1120.0, 780.0),
        What::Mode { .. } => (1280.0, 860.0),
    };
    let size = (
        (logical(from.right - from.left).min(largest.0) * scale) as i32,
        (logical(from.bottom - from.top).min(largest.1) * scale) as i32,
    );
    let area = landing(&what, at, size, scale, room);
    let browser = app.state::<Browser>();
    {
        let mut gate = browser.gate();
        if let What::Tab { id } = &what {
            // Closed while it was carried, there is nothing to show.
            if browser::project_of_tab(app, id).as_ref() != Some(&begin.workspace_id) {
                return Err(AppError::NotFound("That tab was closed.".into()));
            }
        }
        {
            let mut inner = all.lock();
            if inner.open.len() >= MOST {
                return Err(AppError::Invalid(
                    "There are many windows open already. Close one first.".into(),
                ));
            }
            let mode = match &what {
                What::Mode { mode } if inner.can_leave(*mode) => Some(*mode),
                What::Mode { .. } => {
                    return Err(AppError::Invalid(
                        "Nagi's main window keeps one of the three.".into(),
                    ));
                }
                What::Tab { .. } => None,
            };
            let before = inner.home("").to_owned();
            inner.open.insert(
                label.clone(),
                Extra {
                    mode,
                    workspace: begin.workspace_id.clone(),
                    session: begin.session.clone(),
                    leaving: None,
                },
            );
            match &what {
                What::Tab { id } => {
                    inner.homes.insert(id.clone(), label.clone());
                }
                // Those that were beside Browse in a window by their own choice are now where
                // they would be anyway, and the other way round.
                What::Mode { mode: Mode::Browse } => {
                    let main = inner.homes.extract_if(|_, home| *home == before);
                    main.for_each(drop);
                }
                What::Mode { .. } => {}
            }
        }
        gate.set(&label, Some(begin.workspace_id.clone()));
    }
    // Before the window is made, which takes a moment.
    all.ghost.grow(ghost::Goal {
        window: label.clone(),
        area,
        color: paper(&begin.paper),
        scale,
        middle: matches!(what, What::Mode { .. }),
        moves: begin.moves,
    });
    // The old window can switch tabs while WebView2 starts the new interface.
    // On failure finish() returns the tab and announces that change too.
    if let What::Tab { id } = &what {
        announce(app);
        wait_for_next_page(app, source.label(), id);
    }
    let built = build(app, &label, area, n, false);
    // Its project may have been deleted meanwhile, and then nothing would ever close it.
    let wanted = all.lock().open.contains_key(&label);
    if built.is_err() || !wanted {
        finish(app, &label);
        if let Some(window) = app.get_window(&label) {
            let _ = window.destroy();
        }
        return Err(built.err().unwrap_or_else(gone));
    }
    settle_pages(app);
    announce(app);
    Ok(label)
}

/// Waits for the page that takes the place of a tab that left, if there is one.
fn wait_for_next_page(app: &AppHandle, window: &str, left: &str) {
    let end = Instant::now() + FIRST_LIMIT;
    let pages = browser::live_in(app, window);
    let next: Vec<_> = pages
        .into_iter()
        .map(|p| p.id)
        .filter(|id| id != left)
        .collect();
    while !next.is_empty() && !frame::has_page_up(app, window, &next) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Makes the window and its interface, unseen until that has drawn itself.
fn build(app: &AppHandle, label: &str, area: Area, n: u64, private: bool) -> Result<()> {
    let extra = WindowBuilder::new(app, label)
        .title(title(if private { "Incognito" } else { "New window" }))
        .inner_size(1024.0, 720.0)
        .min_inner_size(420.0, 360.0)
        .visible(false);
    #[cfg(target_os = "linux")]
    let extra = extra.decorations(false);
    #[cfg(target_os = "macos")]
    let extra = extra
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let window = extra.build()?;
    let (own, name) = (app.clone(), label.to_owned());
    window.on_window_event(move |event| match event {
        WindowEvent::Destroyed if private => incognito::closed(&own, &name),
        WindowEvent::CloseRequested { api, .. } if !private => {
            api.prevent_close();
            let (app, name) = (own.clone(), name.clone());
            std::thread::spawn(move || ask_to_leave(&app, &name, false));
        }
        WindowEvent::Moved(_) => moved(&own, &name),
        _ => {}
    });
    let all = app.state::<Windowing>();
    let arguments = all
        .arguments
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let mut builder = WebviewBuilder::new(format!("ui-{n}"), WebviewUrl::App("index.html".into()))
        .on_navigation(crate::notices::navigation(app.config()))
        .data_directory(app.state::<Store>().1.join("ui"))
        .scroll_bar_style(crate::overlay_scrollbars())
        .disable_drag_drop_handler()
        .auto_resize();
    if private {
        builder = builder.initialization_script("window.__NAGI_INCOGNITO__ = true");
    }
    if let Some(arguments) = &arguments {
        builder = builder.additional_browser_args(arguments);
    }
    let ui = window.add_child(
        builder,
        LogicalPosition::new(0.0, 0.0),
        // What was asked for may not fit the screen. See the main window.
        window.inner_size()?,
    )?;
    crate::prepare_interface(app, &ui)?;
    let (tx, rx) = std::sync::mpsc::channel();
    let framed = window.clone();
    window.run_on_main_thread(move || {
        let done = frame::install(&framed);
        #[cfg(windows)]
        if let Ok(hwnd) = framed.hwnd() {
            frame::native::put(windows::Win32::Foundation::HWND(hwnd.0), area);
        }
        #[cfg(not(windows))]
        {
            let _ = framed.set_position(tauri::PhysicalPosition::new(area.left, area.top));
            let _ = framed.set_size(tauri::PhysicalSize::new(
                (area.right - area.left).max(1) as u32,
                (area.bottom - area.top).max(1) as u32,
            ));
        }
        let _ = tx.send(done);
    })?;
    rx.recv_timeout(BUSY_LIMIT).map_err(|_| gone())??;
    frame::open_unseen(&window, DRAW_LIMIT)?;
    Ok(())
}

/// Tells what is in a window that it has moved. The engine asks for this: a page would go on
/// believing that it is where it was, and open its lists and boxes there.
pub(crate) fn moved(app: &AppHandle, label: &str) {
    let Some(window) = app.get_window(label) else {
        return;
    };
    #[cfg(windows)]
    for webview in window.webviews() {
        let _ = webview.with_webview(|platform| unsafe {
            let _ = platform.controller().NotifyParentWindowPositionChanged();
        });
    }
    #[cfg(not(windows))]
    let _ = window;
}

/// What the taskbar and Alt+Tab call a window beside the main one.
fn title(inside: &str) -> String {
    let words: Vec<_> = inside.split_whitespace().collect();
    let line: String = words.join(" ").chars().take(80).collect();
    format!("{line} - nagi")
}

/// Names a window after what it shows. The main one keeps its name.
#[tauri::command(async)]
pub fn window_name(window: Window, name: String) -> Result<()> {
    if window.label() != MAIN_WINDOW {
        window.set_title(&title(&name))?;
    }
    Ok(())
}

/// The interface of a window has drawn itself.
pub(crate) fn drawn(window: &Window) {
    if window.label() == MAIN_WINDOW {
        return;
    }
    let _ = window.set_focus();
    uncover(window);
}

/// Takes away the picture that stood in for a window.
pub(crate) fn uncover(window: &Window) {
    if let Some(all) = window.app_handle().try_state::<Windowing>() {
        all.ghost.uncover(window.label());
    }
}

/// Puts every page into the window that its tab is in now.
fn settle_pages(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let _gate = browser.gate();
    browser::settle_pages(app);
}

/// Asks the interface of a window to save and leave. `keep` leaves its tabs open.
fn ask_to_leave(app: &AppHandle, label: &str, keep: bool) {
    if let Some(attempt) = begin_leaving(app, label) {
        see_off(app, label, attempt, keep);
    }
}

/// Notes that a window is on its way out. None when it is already, or is not there.
fn begin_leaving(app: &AppHandle, label: &str) -> Option<u64> {
    let all = app.state::<Windowing>();
    let attempt = all.count();
    let mut inner = all.lock();
    let extra = inner.open.get_mut(label)?;
    if extra.leaving.is_some() {
        return None;
    }
    extra.leaving = Some(attempt);
    Some(attempt)
}

fn see_off(app: &AppHandle, label: &str, attempt: u64, keep: bool) {
    let all = app.state::<Windowing>();
    tell_window(app, label, "window:leave", json!({ "keep": keep }));
    std::thread::sleep(LEAVE_LIMIT);
    let late = all
        .lock()
        .open
        .get(label)
        .is_some_and(|extra| extra.leaving == Some(attempt));
    if late {
        finish(app, label);
    }
}

/// The interface has saved everything, or needs an answer first.
#[tauri::command(async)]
pub fn window_leave(app: AppHandle, window: Window, stay: bool) {
    if stay {
        if let Some(extra) = app.state::<Windowing>().lock().open.get_mut(window.label()) {
            extra.leaving = None;
        }
    } else {
        finish(&app, window.label());
    }
}

/// Ends a window. What it had goes back to where it would be without it.
fn finish(app: &AppHandle, label: &str) {
    if incognito::profile(app, label).is_ok() {
        if let Some(window) = app.get_window(label) {
            let _ = window.destroy();
        }
        return;
    }
    let all = app.state::<Windowing>();
    let browser = app.state::<Browser>();
    crate::menu::dismiss(app);
    put_down(app, |c| c.source == label);
    let mode = {
        let mut gate = browser.gate();
        let _ = browser::hide_in(app, label);
        gate.set(label, None);
        let mut inner = all.lock();
        let Some(extra) = inner.open.remove(label) else {
            return;
        };
        inner.homes.retain(|_, home| home != label);
        // Browse is back, and with it what it had left behind.
        if extra.mode == Some(Mode::Browse) {
            inner.homes.retain(|_, home| home != MAIN_WINDOW);
        }
        inner.bars.remove(label);
        if let Some(carried) = &mut inner.carried {
            carried.over.take_if(|over| over == label);
        }
        inner.returning.extend(extra.mode);
        extra.mode
    };
    settle_pages(app);
    if let Some(mode) = mode {
        tell_window(app, MAIN_WINDOW, "window:returned", json!({ "mode": mode }));
    }
    announce(app);
    if let Some(window) = app.get_window(label) {
        let _ = window.destroy();
    }
}

/// Closes every window beside the main one, each after it has saved. Their tabs stay open.
/// False when one of them stays, because it has something that it could not save.
#[tauri::command(async)]
pub fn windows_home(app: AppHandle) -> bool {
    let labels: Vec<_> = app
        .state::<Windowing>()
        .lock()
        .open
        .keys()
        .cloned()
        .collect();
    for label in labels {
        let Some(attempt) = begin_leaving(&app, &label) else {
            continue;
        };
        let app = app.clone();
        std::thread::spawn(move || see_off(&app, &label, attempt, true));
    }
    let end = Instant::now() + HOME_LIMIT;
    let all = app.state::<Windowing>();
    loop {
        std::thread::sleep(Duration::from_millis(15));
        let mut inner = all.lock();
        if !inner.open.values().any(|w| w.leaving.is_some()) {
            return inner.open.is_empty();
        }
        if Instant::now() >= end {
            // Nagi may stay open after this, and then these are not to be ended half saved.
            for window in inner.open.values_mut() {
                window.leaving = None;
            }
            return false;
        }
    }
}

/// Brings a mode back to the main window.
#[tauri::command(async)]
pub fn window_bring_back(app: AppHandle, mode: Mode) {
    let label = app.state::<Windowing>().lock().place_of(mode).to_owned();
    if label != MAIN_WINDOW {
        std::thread::spawn(move || ask_to_leave(&app, &label, true));
    }
}

/// Shows a mode where it is, with something for its interface to do there. What that is means
/// nothing here: it goes from one of Nagi's interfaces to another.
#[tauri::command(async)]
pub fn window_hand(app: AppHandle, mode: Option<Mode>, task: Option<Value>) -> Result<()> {
    let label = match mode {
        Some(mode) => app.state::<Windowing>().lock().place_of(mode).to_owned(),
        None => MAIN_WINDOW.to_owned(),
    };
    let window = app.get_window(&label).ok_or_else(gone)?;
    window.unminimize()?;
    window.set_focus()?;
    if let Some(task) = task {
        tell_window(&app, &label, "window:task", task);
    }
    Ok(())
}

/// Puts a tab that was pulled out back among the others, where Browse is.
#[tauri::command(async)]
pub fn window_send_home(app: AppHandle, id: String) {
    app.state::<Windowing>().lock().homes.remove(&id);
    settle_pages(&app);
    announce(&app);
}

/// The runtime state of the pages in a window, for an interface that has just got them.
#[tauri::command(async)]
pub fn window_pages(app: AppHandle, window: Window) -> Vec<browser::Runtime> {
    browser::live_in(&app, window.label())
}

/// A project was deleted: windows that show it have nothing left to show.
pub(crate) fn forget_workspace(app: &AppHandle, showing: Vec<String>) {
    for label in showing {
        if label != MAIN_WINDOW {
            let app = app.clone();
            std::thread::spawn(move || finish(&app, &label));
        }
    }
}

/// The interface of a window has crashed. The main one is loaded again, and any other goes.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn lost(app: &AppHandle, ui: &str) {
    if let Some(n) = ui.strip_prefix("ui-") {
        finish(app, &format!("win-{n}"));
    }
}

// Carrying ------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Drawn {
    width: u32,
    height: u32,
    /// Red, green, blue and alpha of every pixel, in base64.
    pixels: String,
    grip: (f64, f64),
    /// The thing itself: left, top, width, height.
    card: (f64, f64, f64, f64),
    radius: f64,
}

impl Drawn {
    fn picture(&self) -> Result<ghost::Picture> {
        let bad = || AppError::Invalid("That picture cannot be shown.".into());
        if !(1..=2000).contains(&self.width) || !(1..=2000).contains(&self.height) {
            return Err(bad());
        }
        let raw = STANDARD.decode(&self.pixels).map_err(|_| bad())?;
        if raw.len() != self.width as usize * self.height as usize * 4 {
            return Err(bad());
        }
        let pixels = raw
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| {
                let by = |c: u8| (u16::from(c) * u16::from(p[3]) / 255) as u8;
                [by(p[2]), by(p[1]), by(p[0]), p[3]]
            })
            .collect();
        let (width, height) = (self.width as i32, self.height as i32);
        let at = |v: f64, most: i32| (v.round() as i32).clamp(0, most);
        let (left, top) = (at(self.card.0, width - 1), at(self.card.1, height - 1));
        Ok(ghost::Picture {
            width,
            height,
            pixels,
            grip: (at(self.grip.0, width), at(self.grip.1, height)),
            card: Area {
                left,
                top,
                right: at(self.card.0 + self.card.2, width).max(left + 1),
                bottom: at(self.card.1 + self.card.3, height).max(top + 1),
            },
            radius: at(self.radius, 64),
        })
    }
}

/// A point of a window in its physical pixels, as a point of the screen.
fn on_screen(window: &Window, x: f64, y: f64) -> Result<(i32, i32)> {
    let corner = window.inner_position()?;
    Ok((corner.x + x.round() as i32, corner.y + y.round() as i32))
}

/// Lifts a tab or a mode out of its window. From here on its picture follows the pointer.
#[tauri::command(async)]
pub fn carry_begin(
    app: AppHandle,
    window: Window,
    what: What,
    picture: Drawn,
    x: f64,
    y: f64,
) -> Result<()> {
    let at = on_screen(&window, x, y)?;
    let all = app.state::<Windowing>();
    let picture = picture.picture()?;
    all.lock().carried = Some(Carried {
        source: window.label().to_owned(),
        what,
        over: None,
    });
    all.ghost.show(picture, at);
    Ok(())
}

/// A better picture, such as one with the page in it.
#[tauri::command(async)]
pub fn carry_picture(app: AppHandle, picture: Drawn) -> Result<()> {
    app.state::<Windowing>().ghost.again(picture.picture()?);
    Ok(())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Over {
    what: What,
    /// In physical pixels of the window it is over.
    x: f64,
    y: f64,
}

/// The window under a point that takes what is carried, and where in it the point is.
fn taker(app: &AppHandle, source: &str, what: &What, at: (i32, i32)) -> Option<(String, f64, f64)> {
    let (label, x, y) = window_under(app, at)?;
    if label == source {
        return None;
    }
    let all = app.state::<Windowing>();
    let bars = all.lock().bars.get(&label).copied()?;
    if !all.lock().stays(&label) {
        return None;
    }
    let spot = match what {
        What::Tab { .. } => bars.tabs,
        // Only its own way home: the main window has the switch between the three.
        What::Mode { .. } => bars.modes.filter(|_| label == MAIN_WINDOW),
    }?;
    if !spot.holds(x, y) || !same_project(app, &label, what) {
        return None;
    }
    Some((label, x, y))
}

/// Tabs belong to a project, so one cannot go to a window that shows another.
fn same_project(app: &AppHandle, window: &str, what: &What) -> bool {
    let What::Tab { id } = what else { return true };
    let project = browser::project_of_tab(app, id);
    let gate = app.state::<Browser>().gate().of(window).map(str::to_owned);
    project.is_some() && project == gate
}

/// Which of Nagi's windows is the topmost at a point, and the point in its own pixels.
fn window_under(app: &AppHandle, at: (i32, i32)) -> Option<(String, f64, f64)> {
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::{HWND, POINT},
            UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT},
        };
        let root = unsafe { GetAncestor(WindowFromPoint(POINT { x: at.0, y: at.1 }), GA_ROOT) };
        let label = app.windows().into_iter().find_map(|(label, window)| {
            let known = label == MAIN_WINDOW || label.starts_with("win-");
            let same = window.hwnd().is_ok_and(|h| HWND(h.0) == root);
            (known && same).then_some((label, window))
        });
        let (label, window) = label?;
        let corner = window.inner_position().ok()?;
        Some((
            label,
            f64::from(at.0 - corner.x),
            f64::from(at.1 - corner.y),
        ))
    }
    #[cfg(not(windows))]
    {
        let mut hit = None;
        for (label, window) in app.windows() {
            if label != MAIN_WINDOW && !label.starts_with("win-") {
                continue;
            }
            let Ok(area) = inside(&window) else { continue };
            if at.0 >= area.left && at.0 < area.right && at.1 >= area.top && at.1 < area.bottom {
                hit = Some((
                    label,
                    f64::from(at.0 - area.left),
                    f64::from(at.1 - area.top),
                ));
            }
        }
        hit
    }
}

/// The pointer has moved, in the pixels of the window it began in.
#[tauri::command(async)]
pub fn carry_move(app: AppHandle, window: Window, x: f64, y: f64) -> Result<()> {
    let at = on_screen(&window, x, y)?;
    let all = app.state::<Windowing>();
    all.ghost.to(at);
    let Some(what) = all.lock().carried.as_ref().map(|c| c.what.clone()) else {
        return Ok(());
    };
    let taken = taker(&app, window.label(), &what, at);
    let label = taken.as_ref().map(|(label, ..)| label.clone());
    let left = {
        let mut inner = all.lock();
        let Some(carried) = &mut inner.carried else {
            return Ok(());
        };
        std::mem::replace(&mut carried.over, label.clone())
    };
    if let Some(left) = left.filter(|left| Some(left) != label.as_ref()) {
        tell_window(&app, &left, "carry:off", ());
    }
    if let Some((label, x, y)) = taken {
        tell_window(&app, &label, "carry:over", Over { what, x, y });
    }
    Ok(())
}

/// Puts it back where it was.
#[tauri::command(async)]
pub fn carry_cancel(app: AppHandle) {
    put_down(&app, |_| true);
}

/// Stops the carrying when `gone` is true of it, and takes its picture away.
fn put_down(app: &AppHandle, gone: impl Fn(&Carried) -> bool) {
    let all = app.state::<Windowing>();
    let Some(over) = all.lock().put_down(gone) else {
        return;
    };
    all.ghost.gone();
    if let Some(over) = over {
        tell_window(app, &over, "carry:off", ());
    }
}

/// A tab was closed. It is in no window now, and nobody can carry it.
pub(crate) fn tab_closed(app: &AppHandle, id: &str) {
    if let Some(all) = app.try_state::<Windowing>() {
        all.lock().homes.remove(id);
        put_down(
            app,
            |c| matches!(&c.what, What::Tab { id: carried } if carried == id),
        );
    }
}

/// Lets go: over a window that takes it, it goes there. Anywhere else it becomes a window.
#[tauri::command(async)]
pub fn carry_drop(app: AppHandle, window: Window, begin: Begin, x: f64, y: f64) -> Result<()> {
    let at = on_screen(&window, x, y)?;
    let all = app.state::<Windowing>();
    let Some(carried) = all.lock().carried.take() else {
        return Ok(());
    };
    if let Some(over) = &carried.over {
        tell_window(&app, over, "carry:off", ());
    }
    if let Some((label, x, y)) = taker(&app, &carried.source, &carried.what, at) {
        all.ghost.gone();
        match carried.what {
            What::Tab { ref id } => {
                {
                    let mut inner = all.lock();
                    // It may have begun to close just now. Then the tab stays where it was.
                    if !inner.stays(&label) {
                        return Ok(());
                    }
                    inner.settle(id, &label);
                }
                settle_pages(&app);
                announce(&app);
                let over = Over {
                    what: carried.what.clone(),
                    x,
                    y,
                };
                tell_window(&app, &label, "carry:arrived", over);
                if let Some(window) = app.get_window(&label) {
                    let _ = window.set_focus();
                }
            }
            What::Mode { mode } => window_bring_back(app.clone(), mode),
        }
        return Ok(());
    }
    // The only thing in its window: the window itself goes there.
    let alone = {
        let inner = all.lock();
        let extra = inner.open.get(&carried.source);
        extra.is_some_and(|extra| match &carried.what {
            What::Mode { .. } => extra.mode.is_some(),
            What::Tab { .. } => {
                let there = inner.homes.values().filter(|h| **h == carried.source);
                extra.mode.is_none() && there.count() == 1
            }
        })
    };
    if alone {
        let now = inside(&window)?;
        let (room, scale) = screen_at(&app, at).ok_or_else(gone)?;
        let size = (now.right - now.left, now.bottom - now.top);
        let area = landing(&carried.what, at, size, scale, room);
        all.ghost.gone();
        #[cfg(windows)]
        frame::on_window(&window, move |hwnd| frame::native::put(hwnd, area));
        #[cfg(not(windows))]
        {
            let _ = window.set_position(tauri::PhysicalPosition::new(area.left, area.top));
            let _ = window.set_size(tauri::PhysicalSize::new(
                (area.right - area.left).max(1) as u32,
                (area.bottom - area.top).max(1) as u32,
            ));
        }
        return Ok(());
    }
    open(&app, &window, carried.what, &begin, at).inspect_err(|_| all.ghost.gone())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extra(mode: Option<Mode>) -> Extra {
        Extra {
            mode,
            workspace: "w".into(),
            session: Value::Null,
            leaving: None,
        }
    }

    #[test]
    fn only_interfaces_are_trusted() {
        for label in ["ui", "ui-1", "ui-204"] {
            assert!(is_ui(label), "{label}");
        }
        for label in [
            "", "ui-", "ui-x", "ui-1x", "tab-1", "app-ui", "win-1", "main", "uix",
        ] {
            assert!(!is_ui(label), "{label}");
        }
        assert_eq!(ui_of("win-7"), "ui-7");
        assert_eq!(ui_of(MAIN_WINDOW), "ui");
    }

    #[test]
    fn a_window_is_named_in_one_short_line() {
        assert_eq!(title("  Build "), "Build - nagi");
        assert_eq!(title("two\nlines\there"), "two lines here - nagi");
        assert_eq!(title(&"x".repeat(500)).len(), 87);
    }

    #[test]
    fn a_mode_that_is_back_is_not_saved_by_the_main_window_until_it_has_read_it() {
        let mut all = Inner::default();
        all.returning.push(Mode::Build);
        assert_eq!(all.modes("main").len(), 3);
        assert_eq!(all.saves("main"), [Mode::Browse, Mode::Research]);
        all.returning.clear();
        assert_eq!(all.saves("main").len(), 3);
        all.open.insert("win-1".into(), extra(Some(Mode::Build)));
        all.returning.push(Mode::Build);
        assert_eq!(all.saves("win-1"), [Mode::Build], "it may have left again");
    }

    #[test]
    fn a_window_that_is_leaving_takes_nothing_more() {
        let mut all = Inner::default();
        all.open.insert("win-1".into(), extra(None));
        assert!(all.stays("main") && all.stays("win-1"));
        all.open.get_mut("win-1").unwrap().leaving = Some(1);
        assert!(!all.stays("win-1") && !all.stays("win-2"));
    }

    #[test]
    fn only_what_is_gone_is_put_down() {
        let mut all = Inner {
            carried: Some(Carried {
                source: "win-1".into(),
                what: What::Tab { id: "t".into() },
                over: Some("main".into()),
            }),
            ..Inner::default()
        };
        assert_eq!(all.put_down(|c| c.source == "win-2"), None);
        assert_eq!(
            all.put_down(|c| c.source == "win-1"),
            Some(Some("main".into()))
        );
        assert_eq!(all.put_down(|_| true), None);
    }

    #[test]
    fn tabs_are_where_browse_is_until_they_are_taken_elsewhere() {
        let mut all = Inner::default();
        assert_eq!(all.home("a"), "main");
        all.open.insert("win-1".into(), extra(None));
        all.settle("a", "win-1");
        assert_eq!(all.home("a"), "win-1");
        assert_eq!(all.home("b"), "main");
        all.open.insert("win-2".into(), extra(Some(Mode::Browse)));
        assert_eq!(all.home("b"), "win-2", "goes along with Browse");
        assert_eq!(all.home("a"), "win-1", "stays in its own window");
        // One that the main window opens for Research stays there.
        all.settle("c", "main");
        assert_eq!(all.home("c"), "main");
        all.settle("a", "win-2");
        assert!(!all.homes.contains_key("a"), "back among the others");
        all.open.remove("win-2");
        assert_eq!(all.home("a"), "main");
        // A window that is gone has no tabs.
        all.homes.insert("d".into(), "win-9".into());
        assert_eq!(all.home("d"), "main");
    }

    #[test]
    fn the_main_window_keeps_one_of_the_three() {
        let mut all = Inner::default();
        assert_eq!(all.modes("main").len(), 3);
        assert!(all.can_leave(Mode::Build));
        all.open.insert("win-1".into(), extra(Some(Mode::Build)));
        assert!(!all.can_leave(Mode::Build), "it has left already");
        assert_eq!(all.modes("win-1"), [Mode::Build]);
        assert_eq!(all.modes("main"), [Mode::Browse, Mode::Research]);
        all.open.insert("win-2".into(), extra(None));
        assert!(all.can_leave(Mode::Browse), "tabs alone are no mode");
        assert!(all.modes("win-2").is_empty());
        all.open.insert("win-3".into(), extra(Some(Mode::Browse)));
        assert!(!all.can_leave(Mode::Research));
    }

    #[test]
    fn each_window_saves_what_is_its_own() {
        let saved = json!({
            "layout": "browse", "activeTabId": "a", "buildTool": "terminal",
            "talks": { "browse": 1, "build": 2 }, "panels": { "build": { "rail": 200 } },
        });
        let from_build = json!({
            "layout": "build", "activeTabId": "x", "buildTool": null,
            "talks": { "browse": 9, "build": 3 }, "panels": { "build": { "rail": 300 } },
        });
        let after = merged(&[Mode::Build], false, Some(saved.clone()), from_build);
        assert_eq!(after["layout"], "browse");
        assert_eq!(after["activeTabId"], "a");
        assert_eq!(after["buildTool"], Value::Null);
        assert_eq!(after["talks"], json!({ "browse": 1, "build": 3 }));
        assert_eq!(after["panels"]["build"]["rail"], 300);
        // The main window, which does not know what Build has done meanwhile.
        let from_main = json!({
            "layout": "research", "activeTabId": "b", "buildTool": "files",
            "talks": { "browse": 4, "build": 0 }, "panels": {},
        });
        let modes = [Mode::Browse, Mode::Research];
        let after = merged(&modes, true, Some(after), from_main);
        assert_eq!(after["layout"], "research");
        assert_eq!(after["activeTabId"], "b");
        assert_eq!(after["buildTool"], Value::Null);
        assert_eq!(after["talks"], json!({ "browse": 4, "build": 3 }));
        assert_eq!(after["panels"]["build"]["rail"], 300);
    }

    #[test]
    fn a_window_lands_whole_on_the_screen() {
        let room = Area {
            left: 1920,
            top: 0,
            right: 3840,
            bottom: 1040,
        };
        let tab = What::Tab { id: "a".into() };
        let mode = What::Mode { mode: Mode::Build };
        let at = landing(&tab, (2400, 300), (1000, 700), 1.0, room);
        assert_eq!(
            (at.left, at.top),
            (2324, 276),
            "the tab stays at the pointer"
        );
        assert_eq!((at.right - at.left, at.bottom - at.top), (1000, 700));
        let at = landing(&mode, (2880, 520), (1000, 700), 1.0, room);
        assert_eq!((at.left, at.top), (2380, 170), "out to all sides");
        let at = landing(&mode, (3830, 1030), (1000, 700), 1.0, room);
        assert_eq!((at.right, at.bottom), (3832, 1032));
        let at = landing(&tab, (1925, 5), (4000, 4000), 1.0, room);
        assert_eq!((at.left, at.top), (1928, 8));
        assert_eq!((at.right, at.bottom), (3832, 1032));
    }

    #[test]
    fn what_is_dropped_beside_a_bar_still_counts() {
        let spot = Spot {
            x: 10.0,
            y: 100.0,
            width: 200.0,
            height: 300.0,
        };
        assert!(spot.holds(10.0, 100.0));
        assert!(spot.holds(0.0, 90.0));
        assert!(!spot.holds(-10.0, 90.0));
        assert!(!spot.holds(230.0, 200.0));
    }

    #[test]
    fn a_picture_has_to_be_what_it_says() {
        let drawn = |pixels: &[u8]| Drawn {
            width: 2,
            height: 1,
            pixels: STANDARD.encode(pixels),
            grip: (1.0, 0.0),
            card: (0.0, 0.0, 9.0, 9.0),
            radius: 3.0,
        };
        let good = drawn(&[255, 0, 0, 128, 0, 255, 0, 255]).picture().unwrap();
        assert_eq!(good.pixels, [[0, 0, 128, 128], [0, 255, 0, 255]]);
        assert_eq!((good.card.right, good.card.bottom), (2, 1));
        assert!(drawn(&[1, 2, 3]).picture().is_err());
    }
}
