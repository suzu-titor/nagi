//! The frame of Nagi's window: one bar with the window's own buttons in it.
//!
//! The window stays an ordinary overlapped window, so Windows keeps its shadow,
//! corners, animations, Snap and resizing at the sides and bottom. Two things
//! change. The caption is taken out of the frame, so the interface reaches the
//! top edge. And a child window that draws nothing lies over the top resize edge
//! and over the three caption buttons, which the interface only paints. Windows
//! hit tests that window, so maximize offers Snap Layouts and all three work
//! while a dialog is open.

use crate::{MAIN_WINDOW, UI_WEBVIEW};
use serde::{Deserialize, Serialize};
use std::{cell::Cell, sync::OnceLock};
use tauri::{AppHandle, Emitter, Manager, Window};

#[cfg(windows)]
mod native;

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

thread_local! {
    static SHOWN: Cell<FrameState> = const { Cell::new(FrameState { maximized: false, fullscreen: false, focused: true }) };
}

fn emit<T: Serialize + Clone>(event: &str, payload: T) {
    if let Some(app) = APP.get() {
        let _ = app.emit_to(UI_WEBVIEW, event, payload);
    }
}

/// Takes over the frame of the main window. Call on the window's thread, after
/// its webview exists.
pub fn install(window: &Window) -> tauri::Result<()> {
    let _ = APP.set(window.app_handle().clone());
    #[cfg(windows)]
    native::install(windows::Win32::Foundation::HWND(window.hwnd()?.0));
    Ok(())
}

fn main_window(app: &AppHandle) -> Option<Window> {
    app.get_window(MAIN_WINDOW)
}

/// Runs on the window's own thread with its handle.
#[cfg(windows)]
fn on_window(
    app: &AppHandle,
    work: impl FnOnce(windows::Win32::Foundation::HWND) + Send + 'static,
) {
    let Some(window) = main_window(app) else {
        return;
    };
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(hwnd) = target.hwnd() {
            work(windows::Win32::Foundation::HWND(hwnd.0));
        }
    });
}

/// The size of one caption button as the interface paints it, in physical pixels.
#[tauri::command(async)]
pub fn frame_buttons(app: AppHandle, width: u32, height: u32) {
    let size = (width.clamp(16, 400) as i32, height.clamp(16, 400) as i32);
    #[cfg(windows)]
    on_window(&app, move |hwnd| native::set_buttons(hwnd, size));
}

#[tauri::command(async)]
pub fn frame_state(app: AppHandle) -> FrameState {
    let Some(window) = main_window(&app) else {
        return FrameState::default();
    };
    FrameState {
        maximized: window.is_maximized().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
        focused: window.is_focused().unwrap_or(true),
    }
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
pub fn frame_action(app: AppHandle, action: WindowAction) {
    #[cfg(windows)]
    on_window(&app, move |hwnd| native::act(hwnd, action));
}

/// The window's system menu, at a point of the interface in physical pixels.
#[tauri::command(async)]
pub fn frame_menu(app: AppHandle, x: Option<i32>, y: Option<i32>) {
    #[cfg(windows)]
    on_window(&app, move |hwnd| native::system_menu(hwnd, x.zip(y)));
}

#[tauri::command(async)]
pub fn frame_fullscreen(app: AppHandle, on: bool) {
    if let Some(window) = main_window(&app) {
        let _ = window.set_fullscreen(on);
    }
}

/// Asks a page to leave its own fullscreen, such as when another tab is chosen.
#[tauri::command(async)]
pub fn frame_end_page_fullscreen(app: AppHandle, id: String) {
    if let Some(page) = app.get_webview(&format!("tab-{id}")) {
        let _ = page.eval("document.exitFullscreen?.().catch(() => {})");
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
                let _ = app.emit_to(
                    UI_WEBVIEW,
                    "frame:page-fullscreen",
                    PageFullscreen {
                        tab_id: tab.clone(),
                        on: on.as_bool(),
                    },
                );
            }
            Ok(())
        })),
        &mut 0,
    )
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
}
