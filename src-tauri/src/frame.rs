//! The frame of each of Nagi's windows: one bar with the window's own buttons in it.
//!
//! The window stays an ordinary overlapped window, so Windows keeps its shadow,
//! corners, animations, Snap and resizing at the sides and bottom. Two things
//! change. The caption is taken out of the frame, so the interface reaches the
//! top edge. And a child window that draws nothing lies over the top resize edge
//! and over the three caption buttons, which the interface only paints. Windows
//! hit tests that window, so maximize offers Snap Layouts and all three work
//! while a dialog is open.

use crate::windowing;
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex, MutexGuard, OnceLock},
};
use tauri::{AppHandle, Manager, Window};

#[cfg(windows)]
mod corners;
#[cfg(windows)]
mod hole;
#[cfg(windows)]
pub(crate) mod native;
#[cfg(windows)]
mod seen;

/// Caption buttons at 100% scale, in pixels. The interface says what they are on screen.
const BUTTON: (i32, i32) = (46, 44);

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Where the pointer can be in the strip along the top of the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    Top,
    TopLeft,
    TopRight,
    Minimize,
    Maximize,
    Close,
}

/// What the hit test needs to know, all in physical pixels.
#[derive(Debug, Clone, Copy)]
pub struct Bar {
    /// Width of the window's client area.
    pub width: i32,
    /// Size of one caption button.
    pub button: (i32, i32),
    /// Thickness of the resize edge.
    pub border: i32,
    pub maximized: bool,
}

/// What is at a point of the client area. None is the interface's own.
pub fn part_at(x: i32, y: i32, bar: Bar) -> Option<Part> {
    if x < 0 || y < 0 || x >= bar.width {
        return None;
    }
    // A maximized window has no edge to drag, so its buttons reach the screen's corner.
    if !bar.maximized && y < bar.border {
        let corner = bar.border * 2;
        return Some(if x < corner {
            Part::TopLeft
        } else if x >= bar.width - corner {
            Part::TopRight
        } else {
            Part::Top
        });
    }
    if y >= bar.button.1 || bar.button.0 < 1 {
        return None;
    }
    match (bar.width - 1 - x) / bar.button.0 {
        0 => Some(Part::Close),
        1 => Some(Part::Maximize),
        2 => Some(Part::Minimize),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// An edge of the screen with a taskbar that hides itself.
#[derive(Debug, Default, Clone, Copy)]
pub struct Hidden {
    pub left: bool,
    pub top: bool,
    pub right: bool,
    pub bottom: bool,
}

/// How much is left free for a hidden taskbar to notice the pointer.
const TASKBAR_EDGE: i32 = 2;

/// The client area. `window` is the window as proposed, `framed` what Windows
/// would leave of it with a caption.
pub fn client_area(
    window: Area,
    framed: Area,
    maximized: bool,
    border: i32,
    hidden: Hidden,
) -> Area {
    let mut client = Area {
        top: window.top,
        ..framed
    };
    if maximized {
        // A maximized window hangs over the screen by its border on every side.
        client.top += border;
        let edge = |on: bool| if on { TASKBAR_EDGE } else { 0 };
        client.left += edge(hidden.left);
        client.top += edge(hidden.top);
        client.right -= edge(hidden.right);
        client.bottom -= edge(hidden.bottom);
    }
    client
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameState {
    pub maximized: bool,
    pub fullscreen: bool,
    pub focused: bool,
}

/// What the pointer is doing with a caption button, for the interface to paint.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    pub hover: Option<Part>,
    pub pressed: Option<Part>,
}

/// One of Nagi's windows as its frame knows it, by its handle.
struct Known {
    window: String,
    shown: FrameState,
}

thread_local! {
    static KNOWN: RefCell<HashMap<isize, Known>> = RefCell::default();
}

/// Tells the interface in one window, which is not the one in another.
fn emit<T: Serialize + Clone>(hwnd: isize, event: &str, payload: T) {
    let window = KNOWN.with_borrow(|known| known.get(&hwnd).map(|k| k.window.clone()));
    if let Some((app, window)) = APP.get().zip(window) {
        windowing::tell_window(app, &window, event, payload);
    }
}

/// Takes over the frame of a window. Call on the window's thread, after its webview exists.
pub fn install(window: &Window) -> tauri::Result<()> {
    let _ = APP.set(window.app_handle().clone());
    #[cfg(windows)]
    {
        let hwnd = windows::Win32::Foundation::HWND(window.hwnd()?.0);
        KNOWN.with_borrow_mut(|known| {
            let shown = FrameState {
                focused: true,
                ..FrameState::default()
            };
            let window = window.label().to_owned();
            known.insert(hwnd.0 as isize, Known { window, shown })
        });
        native::install(hwnd);
    }
    Ok(())
}

/// Opens a window that is not seen until `reveal`, so that nobody meets it empty and white.
/// To Windows and to WebView2 it is an open window meanwhile, and the interface is drawn.
/// `longest` is how long it waits for that before it is seen without.
pub fn open_unseen(window: &Window, longest: std::time::Duration) -> tauri::Result<()> {
    #[cfg(windows)]
    native::cloak(windows::Win32::Foundation::HWND(window.hwnd()?.0), true);
    window.show()?;
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(longest);
        reveal(&window);
        windowing::uncover(&window);
    });
    Ok(())
}

/// Lets the window be seen. Does nothing to one that already is.
pub fn reveal(window: &Window) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        native::cloak(windows::Win32::Foundation::HWND(hwnd.0), false);
    }
}

/// The window that a page is in now. A tab that was carried away belongs to another window a
/// moment before its page gets there, and until then it must not lie over the old one.
fn window_with(app: &AppHandle, page: &str) -> Option<Window> {
    native_page(app, page).map(|page| page.window())
}

/// Whether a window has one of these pages over its interface.
pub(crate) fn has_page_up(app: &AppHandle, window: &str, pages: &[String]) -> bool {
    let up = |id: &String| sheets().shown.contains(id);
    let here = |id: &String| window_with(app, id).is_some_and(|w| w.label() == window);
    pages.iter().any(|id| up(id) && here(id))
}

/// Runs on the window's own thread with its handle.
#[cfg(windows)]
pub(crate) fn on_window(
    window: &Window,
    work: impl FnOnce(windows::Win32::Foundation::HWND) + Send + 'static,
) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(hwnd) = target.hwnd() {
            work(windows::Win32::Foundation::HWND(hwnd.0));
        }
    });
}

/// The size of one caption button as the interface paints it, in physical pixels.
#[tauri::command(async)]
pub fn frame_buttons(window: Window, width: u32, height: u32) {
    let size = (width.clamp(16, 400) as i32, height.clamp(16, 400) as i32);
    #[cfg(windows)]
    on_window(&window, move |hwnd| native::set_buttons(hwnd, size));
}

#[tauri::command(async)]
pub fn frame_state(window: Window) -> FrameState {
    FrameState {
        maximized: window.is_maximized().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
        focused: window.is_focused().unwrap_or(true),
    }
}

/// Whether any of the window can be seen, for what should only move in sight.
#[tauri::command(async)]
pub fn frame_seen(window: Window) -> bool {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        return seen::can_be_seen(windows::Win32::Foundation::HWND(hwnd.0));
    }
    #[cfg(not(windows))]
    let _ = window;
    true
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum WindowAction {
    Minimize,
    /// Or restore, when the window is maximized already.
    Maximize,
    /// As the close button does, so everything is saved first.
    Close,
}

/// The caption buttons from the keyboard. The pointer reaches them natively.
#[tauri::command(async)]
pub fn frame_action(window: Window, action: WindowAction) {
    #[cfg(windows)]
    on_window(&window, move |hwnd| native::act(hwnd, action));
}

/// The window's system menu, at a point of the interface in physical pixels.
#[tauri::command(async)]
pub fn frame_menu(window: Window, x: Option<i32>, y: Option<i32>) {
    #[cfg(windows)]
    on_window(&window, move |hwnd| native::system_menu(hwnd, x.zip(y)));
}

/// Moves the window with the pointer, as its title bar would, for as long as the main button stays
/// down. For parts of the interface that drag the window and still have a menu of their own.
#[tauri::command(async)]
pub fn frame_drag(window: Window) {
    #[cfg(windows)]
    on_window(&window, native::drag);
}

#[tauri::command(async)]
pub fn frame_fullscreen(window: Window, on: bool) {
    let _ = window.set_fullscreen(on);
}

/// Asks a page to leave its own fullscreen, such as when another tab is chosen.
#[tauri::command(async)]
pub fn frame_end_page_fullscreen(app: AppHandle, id: String) {
    if let Some(page) = native_page(&app, &id) {
        let _ = page.eval("document.exitFullscreen?.().catch(() => {})");
    }
}

/// A tab's page or an app's, by the tab or app it belongs to, or an incognito one by its name.
fn native_page(app: &AppHandle, id: &str) -> Option<tauri::Webview> {
    app.get_webview(&format!("tab-{id}"))
        .or_else(|| app.get_webview(&format!("app-{id}")))
        .or_else(|| app.get_webview(id).filter(|_| id == crate::t3::VIEW))
        .or_else(|| keeper_page(app, id))
        .or_else(|| windowing::incognito::window_of_page(id).and_then(|_| app.get_webview(id)))
}

/// The password manager's page, in its sheet in whichever window asked for it.
fn keeper_page(app: &AppHandle, id: &str) -> Option<tauri::Webview> {
    id.starts_with("passwords-")
        .then(|| app.get_webview(id))
        .flatten()
}

/// One corner window: where it goes in the window, in physical pixels, and what it paints.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Corner {
    pub x: i32,
    pub y: i32,
    pub size: i32,
    pub right: bool,
    pub bottom: bool,
    pub exponent: f64,
    pub color: [u8; 3],
}

/// The sheet's corners over a page, as the interface styles them.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    /// Radii in CSS pixels, clockwise from the top left. Zero is a square corner.
    pub radii: [f64; 4],
    /// Physical pixels to one of the interface's.
    pub scale: f64,
    /// The power of the curve: 2 is a circle's.
    pub exponent: f64,
    /// What lies behind the sheet, as `#rrggbb`.
    pub color: String,
}

/// The sheets of the pages, and which of those pages are on screen.
#[derive(Default)]
struct Sheets {
    of: HashMap<String, Sheet>,
    shown: HashSet<String>,
    turns: u64,
    /// The newest turn whose corners were laid, by page.
    laid: HashMap<String, u64>,
}

impl Sheets {
    fn turn(&mut self) -> u64 {
        self.turns += 1;
        self.turns
    }

    /// Corners are worked out on many threads and laid on one, where an older answer can arrive
    /// after a newer one. It is left out then.
    fn is_newest(&mut self, id: &str, turn: u64) -> bool {
        let last = self.laid.entry(id.to_owned()).or_default();
        let newest = turn > *last;
        *last = turn.max(*last);
        newest
    }
}

static SHEETS: LazyLock<Mutex<Sheets>> = LazyLock::new(Mutex::default);

fn sheets() -> MutexGuard<'static, Sheets> {
    SHEETS.lock().unwrap_or_else(|e| e.into_inner())
}

fn color(hex: &str) -> Option<[u8; 3]> {
    let digits = hex.strip_prefix('#').filter(|d| d.len() == 6)?;
    let value = u32::from_str_radix(digits, 16).ok()?;
    let [_, r, g, b] = value.to_be_bytes();
    Some([r, g, b])
}

/// Where a page's corners go. `page` is its left, top, width and height in physical pixels.
pub fn corners(page: (i32, i32, i32, i32), sheet: &Sheet) -> Vec<Corner> {
    let (x, y, width, height) = page;
    let scale = sheet.scale.clamp(0.25, 8.0);
    let Some(color) = color(&sheet.color) else {
        return Vec::new();
    };
    let exponent = sheet.exponent.clamp(0.5, 16.0);
    let most = width.min(height) / 2;
    [(false, false), (true, false), (true, true), (false, true)]
        .into_iter()
        .zip(sheet.radii)
        .filter_map(|((right, bottom), radius)| {
            let size = ((radius.clamp(0.0, 64.0) * scale).round() as i32).min(most);
            (size > 0).then_some(Corner {
                x: if right { x + width - size } else { x },
                y: if bottom { y + height - size } else { y },
                size,
                right,
                bottom,
                exponent,
                color,
            })
        })
        .collect()
}

/// The corners a page has beside what slides out over it: it ends there as a sheet does, as if the
/// panel had always stood beside it. `page` is where the page lies, in physical pixels.
fn edges(page: Area, holes: &[Hole], sheet: &Sheet) -> Vec<Corner> {
    let scale = sheet.scale.clamp(0.25, 8.0);
    let Some(color) = color(&sheet.color) else {
        return Vec::new();
    };
    let [one, two, three, four] = sheet.radii;
    let mut all = Vec::new();
    for hole in holes {
        let (Some(from), Some((area, _))) = (hole.flat, hole.area()) else {
            continue;
        };
        // The page goes on to the left of what came in from the right.
        let right = from == Flat::Right;
        let edge = if right { area.left } else { area.right };
        let room = if right {
            edge - page.left
        } else {
            page.right - edge
        };
        let beside = edge > page.left && edge < page.right;
        if !beside || area.top >= page.bottom || area.bottom <= page.top {
            continue;
        }
        let most = room.min(page.bottom - page.top) / 2;
        for (bottom, radius) in [(false, one.max(two)), (true, three.max(four))] {
            let size = ((radius.clamp(0.0, 64.0) * scale).round() as i32).min(most);
            if size > 0 {
                all.push(Corner {
                    x: if right { edge - size } else { edge },
                    y: if bottom { page.bottom - size } else { page.top },
                    size,
                    right,
                    bottom,
                    exponent: sheet.exponent.clamp(0.5, 16.0),
                    color,
                });
            }
        }
    }
    all
}

/// How much of each pixel of a top left corner lies outside the curve, row by row.
pub fn corner_alpha(size: i32, exponent: f64) -> Vec<u8> {
    const SAMPLES: i32 = 4;
    let radius = f64::from(size);
    let outside = |x: i32, y: i32| {
        let mut count = 0;
        for i in 0..SAMPLES {
            for j in 0..SAMPLES {
                // Measured from the centre of the curve towards the corner.
                let at = |v: i32, n: i32| {
                    1.0 - (f64::from(v) + (f64::from(n) + 0.5) / f64::from(SAMPLES)) / radius
                };
                if at(x, i).powf(exponent) + at(y, j).powf(exponent) > 1.0 {
                    count += 1;
                }
            }
        }
        (count * 255 / (SAMPLES * SAMPLES)) as u8
    };
    (0..size)
        .flat_map(|y| (0..size).map(move |x| (x, y)))
        .map(|(x, y)| outside(x, y))
        .collect()
}

/// Says how a page's sheet is rounded, or that it is square. The page need not be on screen yet.
#[tauri::command(async)]
pub fn frame_corners(app: AppHandle, id: String, sheet: Option<Sheet>) {
    let shown = {
        let mut sheets = sheets();
        match sheet {
            Some(sheet) => sheets.of.insert(id.clone(), sheet),
            None => sheets.of.remove(&id),
        };
        sheets.shown.contains(&id)
    };
    if shown {
        fit_corners(&app, &id);
    }
}

/// Lays a page's corners where the page now is. Whoever moves a page calls this right after, so
/// the two arrive together and a page that is being resized keeps its shape.
pub(crate) fn fit_corners(app: &AppHandle, id: &str) {
    let (sheet, turn) = {
        let mut sheets = sheets();
        sheets.shown.insert(id.to_owned());
        (sheets.of.get(id).cloned(), sheets.turn())
    };
    let window = window_with(app, id);
    let places = window
        .clone()
        .zip(sheet)
        .zip(native_page(app, id))
        .and_then(|((window, sheet), page)| {
            let scale = window.scale_factor().ok()?;
            // Read from the page itself, so the corners can never be a pixel out.
            let bounds = page.bounds().ok()?;
            let at = bounds.position.to_physical::<i32>(scale);
            let size = bounds.size.to_physical::<i32>(scale);
            Some(corners((at.x, at.y, size.width, size.height), &sheet))
        })
        .unwrap_or_default();
    #[cfg(windows)]
    {
        let id = id.to_owned();
        if let Some(window) = window {
            on_window(&window, move |hwnd| {
                if sheets().is_newest(&id, turn) {
                    corners::set(hwnd, id, &places);
                }
            });
        }
    }
    if !lock_hole().open.is_empty() {
        cut(app, id);
    }
}

/// An opening in the pages for something small of the interface's, in its own pixels.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hole {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    /// Physical pixels to one of the interface's.
    pub scale: f64,
    /// The side it slides in from. The page beside it keeps a sheet's corners, see `edges`.
    #[serde(default)]
    pub flat: Option<Flat>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Flat {
    Left,
    Right,
}

impl Hole {
    /// In physical pixels of the window, with the radius. None for what is no size at all.
    pub fn area(&self) -> Option<(Area, i32)> {
        let scale = self.scale.clamp(0.25, 8.0);
        let at = |v: f64| (v.clamp(-20_000.0, 20_000.0) * scale).round() as i32;
        let area = Area {
            left: at(self.x),
            top: at(self.y),
            right: at(self.x + self.width),
            bottom: at(self.y + self.height),
        };
        let some = area.right > area.left && area.bottom > area.top;
        some.then_some((area, at(self.radius.clamp(0.0, 64.0))))
    }
}

/// The openings in each window that has any, each with what it is for, and the pages that are cut.
#[derive(Default)]
struct Holes {
    open: HashMap<String, Vec<(HoleFor, Hole)>>,
    cut: HashSet<String>,
}

/// Something that came by itself, the sticky note, the sidebar and the rail of apps can be over a
/// page at the same time.
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HoleFor {
    #[default]
    Sheet,
    Note,
    Sidebar,
    Apps,
}

impl Holes {
    /// Opens, moves or closes one opening of a window. False when that changes nothing.
    fn set(&mut self, window: &str, of: HoleFor, hole: Option<Hole>) -> bool {
        let open = self.open.entry(window.to_owned()).or_default();
        let before = open.iter().find(|(each, _)| *each == of).map(|(_, h)| *h);
        open.retain(|(each, _)| *each != of);
        open.extend(hole.map(|h| (of, h)));
        if open.is_empty() {
            self.open.remove(window);
        }
        before != hole
    }
}

static HOLES: LazyLock<Mutex<Holes>> = LazyLock::new(Mutex::default);

fn lock_hole() -> MutexGuard<'static, Holes> {
    HOLES.lock().unwrap_or_else(|e| e.into_inner())
}

/// Opens or closes an opening in every page of the window. A page that comes later gets it too.
#[tauri::command(async)]
pub fn frame_hole(window: Window, hole: Option<Hole>, of: Option<HoleFor>) {
    let hole = hole.filter(|h| h.area().is_some());
    let mut pages = sheets().shown.clone();
    {
        let mut holes = lock_hole();
        if !holes.set(window.label(), of.unwrap_or_default(), hole) {
            return;
        }
        pages.extend(holes.cut.iter().cloned());
    }
    let app = window.app_handle();
    for id in pages {
        if host_of(app, &id) == window.label() {
            cut(app, &id);
        }
    }
}

/// Makes every page of a window whole again, when the interface that cut them has gone.
pub(crate) fn close_holes(app: &AppHandle, window: &str) {
    let pages = {
        let mut holes = lock_hole();
        if holes.open.remove(window).is_none() {
            return;
        }
        holes.cut.clone()
    };
    for id in pages {
        cut(app, &id);
    }
}

/// Which window a page is in, also Build's, which is no tab.
pub(crate) fn host_of(app: &AppHandle, page: &str) -> String {
    crate::t3::window_of(app, page).unwrap_or_else(|| windowing::window_of(app, page))
}

/// Gives one page the openings there are now in its window, or makes it whole again.
fn cut(app: &AppHandle, id: &str) {
    let window = host_of(app, id);
    let holes: Vec<_> = {
        let mut holes = lock_hole();
        let open = holes.open.get(&window).cloned().unwrap_or_default();
        if open.is_empty() {
            holes.cut.remove(id);
        } else {
            holes.cut.insert(id.to_owned());
        }
        open.into_iter().map(|(_, hole)| hole).collect()
    };
    #[cfg(windows)]
    {
        let sheet = {
            let sheets = sheets();
            let seen = sheets.shown.contains(id);
            sheets.of.get(id).filter(|_| seen).cloned()
        };
        let open: Vec<_> = holes.iter().filter_map(Hole::area).collect();
        if let Some(page) = native_page(app, id) {
            let (open, id) = (open.clone(), id.to_owned());
            let _ = page.with_webview(move |platform| {
                let mut host = windows::Win32::Foundation::HWND::default();
                if unsafe { platform.controller().ParentWindow(&mut host) }.is_ok() {
                    let page = hole::cut(host, &open);
                    let beside = page.zip(sheet);
                    let beside = beside.map(|(page, sheet)| edges(page, &holes, &sheet));
                    corners::beside(host, &id, &beside.unwrap_or_default());
                }
            });
        }
        let id = id.to_owned();
        let _ = app.run_on_main_thread(move || {
            corners::each(&id, |corner| {
                hole::cut(corner, &open);
            });
        });
    }
    #[cfg(not(windows))]
    let _ = (app, holes);
}

/// Where the pointer is in the window, in physical pixels. A page that has just come up under it
/// says nothing until it moves.
#[tauri::command(async)]
pub fn frame_pointer(window: Window) -> Option<(f64, f64)> {
    let (at, from) = (
        window.cursor_position().ok()?,
        window.inner_position().ok()?,
    );
    Some((at.x - f64::from(from.x), at.y - f64::from(from.y)))
}

/// Says when a page that was shown under the interface has drawn itself and can come up.
#[tauri::command(async)]
pub fn frame_painted(app: AppHandle, id: String) -> bool {
    #[cfg(windows)]
    if let Some(page) = native_page(&app, &id) {
        return crate::browser::painted(&page);
    }
    #[cfg(not(windows))]
    let _ = (app, id);
    false
}

/// Asked by the window a page is in. One that has just lost it to another window is late, and
/// must not lower it there.
#[tauri::command(async)]
pub fn frame_under(app: AppHandle, window: Window, id: String, under: bool) -> bool {
    let here = window_with(&app, &id).is_some_and(|w| w.label() == window.label());
    here && slide_under(app, id, under)
}

/// Slides a page under the interface, or back over it. Under it, the page goes on and keeps
/// what it shows, so it is whole again at once. A page that was hidden comes back empty first.
pub(crate) fn slide_under(app: AppHandle, id: String, under: bool) -> bool {
    #[cfg(windows)]
    if let (Some(page), Some(window)) = (native_page(&app, &id), window_with(&app, &id)) {
        // It may have been placed or moved while it was under the interface.
        if !under {
            fit_corners(&app, &id);
        }
        // Answers once it is done, because the interface changes its own picture next.
        let (done, wait) = std::sync::mpsc::channel();
        let ui = windowing::ui_of(window.label());
        let _ = page.with_webview(move |platform| {
            use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};
            let mut host = HWND::default();
            let mut typed = false;
            if unsafe { platform.controller().ParentWindow(&mut host) }.is_ok() {
                if under {
                    corners::each(&id, |corner| corners::place(corner, HWND_BOTTOM));
                    corners::place(host, HWND_BOTTOM);
                    typed = native::has_keyboard(host);
                } else {
                    // The corners first and the page right beneath them, never square in between.
                    let mut above = HWND_TOP;
                    corners::each(&id, |corner| {
                        corners::place(corner, above);
                        above = corner;
                    });
                    corners::place(host, above);
                    if let Ok(hwnd) = window.hwnd() {
                        native::raise(HWND(hwnd.0));
                    }
                }
            }
            let _ = done.send(typed);
        });
        // Nobody types into a page that is out of sight.
        if wait.recv_timeout(std::time::Duration::from_millis(500)) == Ok(true) {
            if let Some(ui) = app.get_webview(&ui) {
                let _ = ui.set_focus();
            }
            return true;
        }
    }
    #[cfg(not(windows))]
    let _ = (app, id, under);
    false
}

/// Forgets what was noted about a tab that is closed for good.
pub(crate) fn forget_corners(app: &AppHandle, id: &str) {
    drop_corners(app, id);
    let mut sheets = sheets();
    sheets.of.remove(id);
    sheets.laid.remove(id);
}

/// Takes a page's corners away with the page.
pub(crate) fn drop_corners(app: &AppHandle, id: &str) {
    let turn = {
        let mut sheets = sheets();
        if !sheets.shown.remove(id) {
            return;
        }
        sheets.turn()
    };
    #[cfg(windows)]
    {
        let id = id.to_owned();
        let _ = app.run_on_main_thread(move || {
            if sheets().is_newest(&id, turn) {
                corners::gone(id);
            }
        });
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PageFullscreen {
    tab_id: String,
    on: bool,
}

/// Tells the interface when a page's own video or element goes fullscreen, and
/// keeps the page from moving the window: web pages have no drag regions.
#[cfg(windows)]
pub(crate) unsafe fn watch_page(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    tab: String,
) -> windows_core::Result<()> {
    use webview2_com::{
        ContainsFullScreenElementChangedEventHandler,
        Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9,
    };
    use windows_core::{Interface, BOOL};
    if let Ok(settings) = core.Settings()?.cast::<ICoreWebView2Settings9>() {
        settings.SetIsNonClientRegionSupportEnabled(false)?;
    }
    core.add_ContainsFullScreenElementChanged(
        &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
            if let Some(sender) = sender {
                let mut on = BOOL::default();
                sender.ContainsFullScreenElement(&mut on)?;
                let (app, tab, on) = (app.clone(), tab.clone(), on.as_bool());
                // Not in the callback, where asking for the window again could wait for this.
                std::thread::spawn(move || page_fills(&app, tab, on));
            }
            Ok(())
        })),
        &mut 0,
    )
}

/// A page of Nagi's tells the interface of the window it is in, wherever that is now. An app in a
/// window of its own has no interface around it, so its window follows by itself.
#[cfg(windows)]
fn page_fills(app: &AppHandle, tab: String, on: bool) {
    if let Some(window) = crate::apps::own_window(app, &tab) {
        let _ = window.set_fullscreen(on);
        return;
    }
    let host = host_of(app, &tab);
    windowing::tell_window(
        app,
        &host,
        "frame:page-fullscreen",
        PageFullscreen { tab_id: tab, on },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The bar at a scale: a 1280 pixel wide window, 46 by 44 buttons, an 8 pixel edge.
    fn bar(scale: f64, maximized: bool) -> Bar {
        let px = |v: i32| (f64::from(v) * scale).round() as i32;
        Bar {
            width: px(1280),
            button: (px(BUTTON.0), px(BUTTON.1)),
            border: px(8),
            maximized,
        }
    }

    const SCALES: [f64; 4] = [1.0, 1.25, 1.5, 2.0];

    #[test]
    fn caption_buttons_lie_at_the_right_at_every_scale() {
        for scale in SCALES {
            let bar = bar(scale, false);
            let (w, h) = bar.button;
            let mid = h / 2;
            for (n, part) in [Part::Close, Part::Maximize, Part::Minimize]
                .into_iter()
                .enumerate()
            {
                let right = bar.width - w * n as i32;
                assert_eq!(part_at(right - 1, mid, bar), Some(part), "{scale} {part:?}");
                assert_eq!(part_at(right - w, mid, bar), Some(part), "{scale} {part:?}");
                assert_eq!(part_at(right - 1, h - 1, bar), Some(part), "{scale}");
                assert_eq!(part_at(right - 1, h, bar), None, "below the bar, {scale}");
            }
            assert_eq!(part_at(bar.width - 3 * w - 1, mid, bar), None, "{scale}");
            assert_eq!(part_at(0, mid, bar), None);
            assert_eq!(part_at(bar.width, mid, bar), None, "outside");
            assert_eq!(part_at(-1, mid, bar), None);
        }
    }

    #[test]
    fn the_top_edge_resizes_until_the_window_is_maximized() {
        for scale in SCALES {
            let restored = bar(scale, false);
            let edge = restored.border;
            assert_eq!(part_at(0, 0, restored), Some(Part::TopLeft), "{scale}");
            assert_eq!(
                part_at(edge * 2 - 1, edge - 1, restored),
                Some(Part::TopLeft)
            );
            assert_eq!(part_at(edge * 2, 0, restored), Some(Part::Top), "{scale}");
            assert_eq!(
                part_at(restored.width / 2, edge - 1, restored),
                Some(Part::Top)
            );
            assert_eq!(part_at(restored.width / 2, edge, restored), None, "{scale}");
            assert_eq!(
                part_at(restored.width - 1, 0, restored),
                Some(Part::TopRight)
            );
            assert_eq!(
                part_at(restored.width - edge * 2 - 1, 0, restored),
                Some(Part::Top),
                "over close, the edge still resizes"
            );

            // Maximized, the corner of the screen closes.
            let full = bar(scale, true);
            assert_eq!(
                part_at(full.width - 1, 0, full),
                Some(Part::Close),
                "{scale}"
            );
            assert_eq!(part_at(0, 0, full), None, "{scale}");
        }
    }

    #[test]
    fn a_corner_paints_outside_the_curve_and_nothing_inside_it() {
        for scale in SCALES {
            let size = (20.0 * scale).round() as i32;
            let alpha = corner_alpha(size, 2.0);
            let at = |x: i32, y: i32| alpha[(y * size + x) as usize];
            assert_eq!(at(0, 0), 255, "{scale}");
            assert_eq!(at(size - 1, size - 1), 0, "{scale}");
            assert_eq!(at(size - 1, 0), 0, "the curve meets the top edge, {scale}");
            assert!(
                alpha.iter().any(|a| (1..255).contains(a)),
                "soft edge, {scale}"
            );
            for y in 0..size {
                for x in 0..size {
                    assert_eq!(at(x, y), at(y, x), "the same both ways");
                    assert!(x == 0 || at(x, y) <= at(x - 1, y), "fades inwards");
                }
            }
            // A fuller curve leaves less to paint.
            let painted = |a: &[u8]| a.iter().map(|&v| u32::from(v)).sum::<u32>();
            assert!(
                painted(&corner_alpha(size, 2.639)) < painted(&alpha),
                "{scale}"
            );
        }
    }

    #[test]
    fn corners_that_arrive_late_are_left_out() {
        let mut sheets = Sheets::default();
        let (rounded, square, other) = (sheets.turn(), sheets.turn(), sheets.turn());
        assert!(sheets.is_newest("page", square));
        assert!(!sheets.is_newest("page", rounded));
        assert!(sheets.is_newest("another", rounded));
        assert!(sheets.is_newest("page", other));
    }

    #[test]
    fn corners_sit_on_the_pages_four_corners_at_every_scale() {
        let sheet = Sheet {
            radii: [20.0; 4],
            scale: 1.0,
            exponent: 2.0,
            color: "#e4e4e2".into(),
        };
        for scale in SCALES {
            let sheet = Sheet {
                scale,
                ..sheet.clone()
            };
            let size = (20.0 * scale).round() as i32;
            let placed: Vec<_> = corners((300, 55, 900, 600), &sheet)
                .iter()
                .map(|c| (c.x, c.y, c.right, c.bottom))
                .collect();
            let (right, bottom) = (1200 - size, 655 - size);
            assert_eq!(
                placed,
                [
                    (300, 55, false, false),
                    (right, 55, true, false),
                    (right, bottom, true, true),
                    (300, bottom, false, true),
                ],
                "{scale}"
            );
            let under_a_bar = Sheet {
                radii: [0.0, 0.0, 20.0, 20.0],
                ..sheet.clone()
            };
            let placed = corners((300, 55, 900, 600), &under_a_bar);
            assert!(
                placed.len() == 2 && placed.iter().all(|c| c.bottom),
                "a square corner needs no window"
            );
            assert_eq!(placed[0].color, [0xe4, 0xe4, 0xe2]);
        }
        // Two corners never meet over a page smaller than they are.
        let small = corners((0, 0, 30, 24), &sheet);
        assert!(small.iter().all(|c| c.size == 12));
        let wrong = Sheet {
            color: "red".into(),
            ..sheet
        };
        assert!(corners((0, 0, 900, 600), &wrong).is_empty());
    }

    const fn area(left: i32, top: i32, right: i32, bottom: i32) -> Area {
        Area {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn the_client_area_takes_the_captions_place_and_nothing_else() {
        let window = area(100, 100, 1100, 900);
        let framed = area(108, 131, 1092, 892);
        assert_eq!(
            client_area(window, framed, false, 8, Hidden::default()),
            area(108, 100, 1092, 892)
        );
    }

    #[test]
    fn a_maximized_window_is_cut_to_the_screen_and_leaves_a_hidden_taskbar_a_way_up() {
        // Maximized on a 1920 by 1080 screen: the window overhangs by 8 pixels.
        let window = area(-8, -8, 1928, 1088);
        let framed = area(0, 23, 1920, 1080);
        assert_eq!(
            client_area(window, framed, true, 8, Hidden::default()),
            area(0, 0, 1920, 1080)
        );
        let hidden = Hidden {
            bottom: true,
            ..Hidden::default()
        };
        assert_eq!(
            client_area(window, framed, true, 8, hidden),
            area(0, 0, 1920, 1078)
        );
        let hidden = Hidden {
            left: true,
            top: true,
            right: true,
            bottom: false,
        };
        assert_eq!(
            client_area(window, framed, true, 8, hidden),
            area(2, 2, 1918, 1080)
        );
    }

    #[test]
    fn a_note_and_a_sheet_have_openings_of_their_own() {
        let hole = |x| Hole {
            x,
            y: 0.0,
            width: 10.0,
            height: 10.0,
            radius: 0.0,
            scale: 1.0,
            flat: None,
        };
        let mut holes = Holes::default();
        assert!(holes.set("main", HoleFor::Note, Some(hole(1.0))));
        assert!(!holes.set("main", HoleFor::Note, Some(hole(1.0))));
        assert!(holes.set("main", HoleFor::Sheet, Some(hole(5.0))));
        assert!(holes.set("main", HoleFor::Note, Some(hole(2.0))));
        assert_eq!(holes.open["main"].len(), 2);
        // The sheet goes, and the note keeps its place.
        assert!(holes.set("main", HoleFor::Sheet, None));
        assert_eq!(holes.open["main"], [(HoleFor::Note, hole(2.0))]);
        assert!(holes.set("main", HoleFor::Note, None));
        assert!(!holes.set("main", HoleFor::Note, None));
        assert!(holes.open.is_empty());
    }

    #[test]
    fn an_opening_is_measured_in_pixels_of_the_screen() {
        let hole = |width, scale| Hole {
            x: 10.0,
            y: 44.4,
            width,
            height: 20.0,
            radius: 8.0,
            scale,
            flat: None,
        };
        let (area, radius) = hole(100.0, 1.5).area().unwrap();
        let sides = [area.left, area.top, area.right, area.bottom];
        assert_eq!((sides, radius), ([15, 67, 165, 97], 12));
        assert_eq!(hole(0.0, 1.0).area(), None);
        assert_eq!(hole(-5.0, 1.0).area(), None);
        assert_eq!(hole(f64::NAN, 1.0).area(), None);
    }

    #[test]
    fn a_page_ends_as_a_sheet_does_beside_what_slides_out_over_it() {
        let sheet = Sheet {
            radii: [20.0; 4],
            scale: 1.0,
            exponent: 2.639,
            color: "#000000".into(),
        };
        let hole = |flat, x, width| Hole {
            x,
            y: 40.0,
            width,
            height: 600.0,
            radius: 0.0,
            scale: 1.0,
            flat,
        };
        let page = area(8, 40, 1000, 640);
        let at = |holes: &[Hole], sheet: &Sheet| {
            edges(page, holes, sheet)
                .iter()
                .map(|c| (c.x, c.y, c.right, c.bottom))
                .collect::<Vec<_>>()
        };
        // From the right it leaves the page its own left, and the other way round.
        let out = hole(Some(Flat::Right), 750.0, 258.0);
        let beside = [(730, 40, true, false), (730, 620, true, true)];
        assert_eq!(at(&[out], &sheet), beside);
        assert_eq!(
            at(&[hole(Some(Flat::Left), 0.0, 250.0)], &sheet),
            [(250, 40, false, false), (250, 620, false, true)]
        );
        // Still at the end of the window, beyond the page, it leaves the page as it is.
        assert!(at(&[hole(Some(Flat::Right), 1002.0, 6.0)], &sheet).is_empty());
        // A note floats, and has corners of its own.
        assert!(at(&[hole(None, 750.0, 200.0)], &sheet).is_empty());
        let under_a_bar = Sheet {
            radii: [0.0, 0.0, 20.0, 20.0],
            ..sheet
        };
        assert_eq!(at(&[out], &under_a_bar), beside[1..]);
    }
}
