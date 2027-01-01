//! The Win32 half. Everything here runs on the window's thread.

use super::{
    client_area, corners, emit, part_at, Area, Bar, Caption, FrameState, Hidden, Part, WindowAction,
};
use std::{cell::RefCell, collections::HashMap};
use windows::{
    core::{w, BOOL, PCWSTR},
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::{
            Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK},
            Gdi::{
                ClientToScreen, CombineRgn, CreateRectRgn, DeleteObject, GetMonitorInfoW,
                MonitorFromWindow, ScreenToClient, SetWindowRgn, HGDIOBJ, MONITORINFO,
                MONITOR_DEFAULTTONEAREST, RGN_OR,
            },
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, ReleaseCapture, TrackMouseEvent, TME_LEAVE, TME_NONCLIENT,
                TRACKMOUSEEVENT, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON,
            },
            Shell::{
                DefSubclassProc, RemoveWindowSubclass, SHAppBarMessage, SetWindowSubclass,
                ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_GETAUTOHIDEBAREX, APPBARDATA,
            },
            WindowsAndMessaging::*,
        },
    },
};

const SUBCLASS: usize = 0x6e61_6769;
/// Asks for the overlay to be put back on top, after another child was added.
const REPLACE: u32 = WM_APP + 0x6e;
/// Asks Chromium to take the interface child's new size, after the window procedure.
const FIT: u32 = WM_APP + 0x6f;
const NCMOUSELEAVE: u32 = 0x02A2;

/// Plain values only, so nothing can panic when a message arrives inside another.
#[derive(Clone, Copy)]
struct State {
    overlay: isize,
    /// The interface's Chromium child. Pages are children too, and keep their own place.
    ui: isize,
    button: (i32, i32),
    caption: Caption,
    dpi: u32,
}

impl Default for State {
    fn default() -> Self {
        Self {
            overlay: 0,
            ui: 0,
            button: super::BUTTON,
            caption: Caption::default(),
            dpi: 96,
        }
    }
}

thread_local! {
    /// By the window's handle. Never borrowed while Windows is called, which may call back.
    static STATES: RefCell<HashMap<isize, State>> = RefCell::default();
}

fn update(hwnd: HWND, change: impl FnOnce(&mut State)) {
    STATES.with_borrow_mut(|all| change(all.entry(hwnd.0 as isize).or_default()));
}

fn state(hwnd: HWND) -> State {
    STATES.with_borrow(|all| all.get(&(hwnd.0 as isize)).copied().unwrap_or_default())
}

fn style(hwnd: HWND) -> u32 {
    unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 }
}

/// Fullscreen takes the sizing frame away.
fn is_fullscreen(hwnd: HWND) -> bool {
    style(hwnd) & WS_THICKFRAME.0 == 0
}

fn is_maximized(hwnd: HWND) -> bool {
    unsafe { IsZoomed(hwnd).as_bool() }
}

fn dpi(hwnd: HWND) -> u32 {
    match unsafe { GetDpiForWindow(hwnd) } {
        0 => 96,
        dpi => dpi,
    }
}

/// Thickness of the resize edge at the window's scale.
fn border(hwnd: HWND) -> i32 {
    let dpi = dpi(hwnd);
    unsafe {
        GetSystemMetricsForDpi(SM_CYFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi)
    }
}

fn hidden_taskbars(hwnd: HWND) -> Hidden {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return Hidden::default();
        }
    }
    let has = |edge: u32| {
        let mut bar = APPBARDATA {
            cbSize: size_of::<APPBARDATA>() as u32,
            uEdge: edge,
            rc: info.rcMonitor,
            ..Default::default()
        };
        unsafe { SHAppBarMessage(ABM_GETAUTOHIDEBAREX, &mut bar) != 0 }
    };
    Hidden {
        left: has(ABE_LEFT),
        top: has(ABE_TOP),
        right: has(ABE_RIGHT),
        bottom: has(ABE_BOTTOM),
    }
}

fn client_size(hwnd: HWND) -> (i32, i32) {
    let mut rect = RECT::default();
    let _ = unsafe { GetClientRect(hwnd, &mut rect) };
    (rect.right, rect.bottom)
}

fn bar(parent: HWND) -> Bar {
    Bar {
        width: client_size(parent).0,
        button: state(parent).button,
        border: border(parent),
        maximized: is_maximized(parent),
    }
}

/// Whether what is typed goes to this child or something in it.
pub fn has_keyboard(child: HWND) -> bool {
    let mut now = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        GetGUIThreadInfo(0, &mut now).is_ok()
            && (now.hwndFocus == child || IsChild(child, now.hwndFocus).as_bool())
    }
}

/// Lays the invisible window over what has just come to the front.
pub fn raise(parent: HWND) {
    place(parent);
}

/// Lays the invisible window over the top edge and the caption buttons.
fn place(parent: HWND) {
    let now = state(parent);
    if now.overlay == 0 {
        return;
    }
    let overlay = HWND(now.overlay as *mut _);
    if is_fullscreen(parent) {
        let _ = unsafe { ShowWindow(overlay, SW_HIDE) };
        return;
    }
    let bar = bar(parent);
    let buttons = bar.button.0 * 3;
    let height = bar.button.1.max(bar.border);
    unsafe {
        let region = CreateRectRgn(bar.width - buttons, 0, bar.width, bar.button.1);
        if !bar.maximized {
            let edge = CreateRectRgn(0, 0, bar.width, bar.border);
            CombineRgn(Some(region), Some(region), Some(edge), RGN_OR);
            let _ = DeleteObject(HGDIOBJ(edge.0));
        }
        let _ = SetWindowPos(
            overlay,
            Some(HWND_TOP),
            0,
            0,
            bar.width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        // The window owns the region from here on.
        SetWindowRgn(overlay, Some(region), false);
    }
}

pub fn set_buttons(parent: HWND, size: (i32, i32)) {
    update(parent, |s| s.button = size);
    place(parent);
}

/// Sends the interface what changed about the window itself.
fn announce(hwnd: HWND, focused: Option<bool>) {
    let known = |k: &HashMap<isize, super::Known>| k.get(&(hwnd.0 as isize)).map(|k| k.shown);
    let Some(before) = super::KNOWN.with_borrow(known) else {
        return;
    };
    let now = if unsafe { IsIconic(hwnd) }.as_bool() {
        // A minimised window keeps its size for later, and nobody is looking at it. Windows may
        // say that it is active just before it is back.
        FrameState {
            focused: focused.unwrap_or(false),
            ..before
        }
    } else {
        FrameState {
            maximized: is_maximized(hwnd),
            fullscreen: is_fullscreen(hwnd),
            focused: focused.unwrap_or(before.focused),
        }
    };
    if now != before {
        super::KNOWN.with_borrow_mut(|all| {
            if let Some(known) = all.get_mut(&(hwnd.0 as isize)) {
                known.shown = now;
            }
        });
        emit(hwnd.0 as isize, "frame:state", now);
    }
}

fn set_caption(parent: HWND, change: impl FnOnce(&mut Caption)) {
    let before = state(parent).caption;
    update(parent, |s| change(&mut s.caption));
    let now = state(parent).caption;
    if now != before {
        emit(parent.0 as isize, "frame:caption", now);
    }
}

pub fn act(hwnd: HWND, action: WindowAction) {
    let command = match action {
        WindowAction::Minimize => SC_MINIMIZE,
        WindowAction::Maximize if is_maximized(hwnd) => SC_RESTORE,
        WindowAction::Maximize => SC_MAXIMIZE,
        WindowAction::Close => SC_CLOSE,
    };
    let _ = unsafe {
        PostMessageW(
            Some(hwnd),
            WM_SYSCOMMAND,
            WPARAM(command as usize),
            LPARAM(0),
        )
    };
}

/// Whether the main button of the mouse and Escape are down now, whoever has the keyboard.
pub fn holding() -> (bool, bool) {
    let main = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } == 0 {
        VK_LBUTTON
    } else {
        VK_RBUTTON
    };
    let down = |key: u16| unsafe { GetAsyncKeyState(i32::from(key)) } < 0;
    (down(main.0), down(VK_ESCAPE.0))
}

/// Hands a press the interface was given to Windows as one on the title bar.
pub fn drag(hwnd: HWND) {
    unsafe {
        // The press may be over by now. Without it the window would hang on the pointer.
        let main = if GetSystemMetrics(SM_SWAPBUTTON) == 0 {
            VK_LBUTTON
        } else {
            VK_RBUTTON
        };
        let mut at = POINT::default();
        if GetAsyncKeyState(i32::from(main.0)) >= 0 || GetCursorPos(&mut at).is_err() {
            return;
        }
        let _ = ReleaseCapture();
        let at = LPARAM(((at.y as i16 as u16 as isize) << 16) | (at.x as i16 as u16 as isize));
        let caption = WPARAM(HTCAPTION as usize);
        let _ = PostMessageW(Some(hwnd), WM_NCLBUTTONDOWN, caption, at);
    }
}

pub fn system_menu(hwnd: HWND, at: Option<(i32, i32)>) {
    let (x, y) = at.unwrap_or((0, state(hwnd).button.1));
    let mut point = POINT { x, y };
    unsafe {
        if !ClientToScreen(hwnd, &mut point).as_bool() {
            return;
        }
        let menu = GetSystemMenu(hwnd, false);
        if menu.is_invalid() {
            return;
        }
        let maximized = is_maximized(hwnd);
        let item = |id: u32, on: bool| {
            let flag = if on { MF_ENABLED } else { MF_GRAYED };
            let _ = EnableMenuItem(menu, id, MF_BYCOMMAND | flag);
        };
        item(SC_RESTORE, maximized);
        item(SC_MOVE, !maximized);
        item(SC_SIZE, !maximized);
        item(SC_MAXIMIZE, !maximized);
        item(SC_MINIMIZE, true);
        let _ = SetMenuDefaultItem(menu, SC_CLOSE, 0);
        let _ = SetForegroundWindow(hwnd);
        let chosen = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            None,
            hwnd,
            None,
        );
        if chosen.0 != 0 {
            let _ = PostMessageW(
                Some(hwnd),
                WM_SYSCOMMAND,
                WPARAM(chosen.0 as usize),
                LPARAM(0),
            );
        }
    }
}

fn point(lparam: LPARAM) -> POINT {
    POINT {
        x: i32::from(lparam.0 as u16 as i16),
        y: i32::from((lparam.0 >> 16) as u16 as i16),
    }
}

fn code(part: Part) -> u32 {
    match part {
        Part::Top => HTTOP,
        Part::TopLeft => HTTOPLEFT,
        Part::TopRight => HTTOPRIGHT,
        Part::Minimize => HTMINBUTTON,
        Part::Maximize => HTMAXBUTTON,
        Part::Close => HTCLOSE,
    }
}

fn button(hit: usize) -> Option<Part> {
    match u32::try_from(hit).ok()? {
        HTMINBUTTON => Some(Part::Minimize),
        HTMAXBUTTON => Some(Part::Maximize),
        HTCLOSE => Some(Part::Close),
        _ => None,
    }
}

/// The overlay. It draws nothing and only says what is under the pointer.
unsafe extern "system" fn overlay_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let Ok(parent) = GetParent(hwnd) else {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    };
    match msg {
        WM_NCHITTEST => {
            let mut at = point(lparam);
            if ScreenToClient(parent, &mut at).as_bool() {
                if let Some(part) = part_at(at.x, at.y, bar(parent)) {
                    return LRESULT(code(part) as isize);
                }
            }
            LRESULT(HTTRANSPARENT as isize)
        }
        WM_NCMOUSEMOVE => {
            let over = button(wparam.0);
            set_caption(parent, |c| {
                c.hover = over;
                if over != c.pressed {
                    c.pressed = None;
                }
            });
            let mut track = TRACKMOUSEEVENT {
                cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                dwFlags: TME_LEAVE | TME_NONCLIENT,
                hwndTrack: hwnd,
                dwHoverTime: 0,
            };
            let _ = TrackMouseEvent(&mut track);
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        NCMOUSELEAVE => {
            set_caption(parent, |c| *c = Caption::default());
            LRESULT(0)
        }
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => match button(wparam.0) {
            // Kept from the default handler, which would draw an old-style button.
            Some(part) => {
                set_caption(parent, |c| c.pressed = Some(part));
                LRESULT(0)
            }
            // The edge resizes the window, not this overlay.
            None => SendMessageW(parent, msg, Some(wparam), Some(lparam)),
        },
        WM_NCLBUTTONUP => {
            let part = button(wparam.0);
            let pressed = state(parent).caption.pressed;
            set_caption(parent, |c| c.pressed = None);
            match part.filter(|p| pressed == Some(*p)) {
                Some(Part::Minimize) => act(parent, WindowAction::Minimize),
                Some(Part::Maximize) => act(parent, WindowAction::Maximize),
                Some(Part::Close) => act(parent, WindowAction::Close),
                _ => {}
            }
            LRESULT(0)
        }
        WM_NCRBUTTONUP => {
            let mut at = point(lparam);
            if ScreenToClient(parent, &mut at).as_bool() {
                system_menu(parent, Some((at.x, at.y)));
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe extern "system" fn frame_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    match msg {
        WM_NCCALCSIZE => {
            // Without a sizing frame the whole window is the interface's.
            if is_fullscreen(hwnd) {
                return LRESULT(0);
            }
            let rect: &mut RECT = if wparam.0 == 0 {
                &mut *(lparam.0 as *mut RECT)
            } else {
                &mut (*(lparam.0 as *mut NCCALCSIZE_PARAMS)).rgrc[0]
            };
            let area = |r: &RECT| Area {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
            };
            let window = area(rect);
            let result = DefSubclassProc(hwnd, msg, wparam, lparam);
            let maximized = is_maximized(hwnd);
            let hidden = if maximized {
                hidden_taskbars(hwnd)
            } else {
                Hidden::default()
            };
            let client = client_area(window, area(rect), maximized, border(hwnd), hidden);
            *rect = RECT {
                left: client.left,
                top: client.top,
                right: client.right,
                bottom: client.bottom,
            };
            return result;
        }
        WM_SIZE => {
            let result = DefSubclassProc(hwnd, msg, wparam, lparam);
            fit_child(hwnd);
            place(hwnd);
            announce(hwnd, None);
            return result;
        }
        WM_DPICHANGED => {
            // Keep the buttons right until the interface measures itself again.
            let dpi = u32::from(wparam.0 as u16);
            update(hwnd, |s| {
                let scale = |v: i32| (i64::from(v) * i64::from(dpi) / i64::from(s.dpi)) as i32;
                s.button = (scale(s.button.0), scale(s.button.1));
                s.dpi = dpi;
            });
            fit_child(hwnd);
        }
        WM_ACTIVATE => announce(hwnd, Some(wparam.0 as u16 != 0)),
        WM_PARENTNOTIFY if u32::from(wparam.0 as u16) == WM_CREATE => {
            let _ = PostMessageW(Some(hwnd), REPLACE, WPARAM(0), LPARAM(0));
        }
        REPLACE => {
            corners::raise();
            place(hwnd);
            return LRESULT(0);
        }
        FIT => {
            tell_resized(hwnd);
            return LRESULT(0);
        }
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(frame_proc), SUBCLASS);
            STATES.with_borrow_mut(|all| all.remove(&(hwnd.0 as isize)));
            super::KNOWN.with_borrow_mut(|all| all.remove(&(hwnd.0 as isize)));
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

fn create_overlay(parent: HWND) -> Option<HWND> {
    const CLASS: PCWSTR = w!("NAGI_FRAME");
    unsafe {
        let module = HINSTANCE(GetModuleHandleW(None).ok()?.0);
        let class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(overlay_proc),
            hInstance: module,
            // Buttons and their double clicks are told apart here.
            style: CS_DBLCLKS,
            lpszClassName: CLASS,
            ..Default::default()
        };
        RegisterClassExW(&class);
        let window = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP,
            CLASS,
            PCWSTR::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            0,
            0,
            Some(parent),
            None,
            Some(module),
            None,
        )
        .ok()?;
        let _ = SetLayeredWindowAttributes(window, COLORREF(0), 255, LWA_ALPHA);
        Some(window)
    }
}

pub fn cloak(hwnd: HWND, on: bool) {
    let on = BOOL::from(on);
    let size = size_of_val(&on) as u32;
    let _ = unsafe { DwmSetWindowAttribute(hwnd, DWMWA_CLOAK, (&raw const on).cast(), size) };
}

/// Puts a window so that what is inside its invisible edges fills the area.
pub fn put(hwnd: HWND, inside: Area) {
    // Twice, as the edges are as thick as the screen it lands on makes them.
    for _ in 0..2 {
        let edge = border(hwnd);
        let _ = unsafe {
            SetWindowPos(
                hwnd,
                None,
                inside.left - edge,
                inside.top,
                inside.right - inside.left + 2 * edge,
                inside.bottom - inside.top + edge,
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
        };
    }
}

/// The inside of a window on the screen.
pub fn inside(hwnd: HWND) -> Area {
    let (width, height) = client_size(hwnd);
    let mut at = POINT::default();
    let _ = unsafe { ClientToScreen(hwnd, &mut at) };
    Area {
        left: at.x,
        top: at.y,
        right: at.x + width,
        bottom: at.y + height,
    }
}

pub fn install(hwnd: HWND) {
    let dpi = dpi(hwnd);
    let scale = |v: i32| (i64::from(v) * i64::from(dpi) / 96) as i32;
    update(hwnd, |s| {
        s.dpi = dpi;
        s.button = (scale(super::BUTTON.0), scale(super::BUTTON.1));
    });
    unsafe {
        let _ = SetWindowSubclass(hwnd, Some(frame_proc), SUBCLASS, 0);
    }
    if let Some(overlay) = create_overlay(hwnd) {
        update(hwnd, |s| s.overlay = overlay.0 as isize);
    }
    // Makes Windows measure the frame again, and the webview follow it.
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
    place(hwnd);
    fit_child(hwnd);
}

/// Puts the interface child over the client. Chromium does not do this by itself.
pub fn fit_child(hwnd: HWND) {
    let child = ui_child(hwnd);
    if child.0.is_null() {
        eprintln!("ui-size fit: no interface child");
        return;
    }
    let (width, height) = client_size(hwnd);
    if width <= 0 || height <= 0 {
        return;
    }
    let mut before = RECT::default();
    unsafe {
        let _ = GetWindowRect(child, &mut before);
        let moved = SetWindowPos(
            child,
            None,
            0,
            0,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
        let mut after = RECT::default();
        let _ = GetWindowRect(child, &mut after);
        eprintln!(
            "ui-size fit: client={width}x{height} before={}x{} after={}x{} moved={}",
            before.right - before.left,
            before.bottom - before.top,
            after.right - after.left,
            after.bottom - after.top,
            moved.is_ok()
        );
        let _ = PostMessageW(Some(hwnd), FIT, WPARAM(0), LPARAM(0));
    }
}

fn ui_child(parent: HWND) -> HWND {
    let stored = state(parent).ui;
    if stored != 0 {
        let child = HWND(stored as *mut _);
        if unsafe { IsWindow(Some(child)) }.as_bool() {
            return child;
        }
    }
    let mut found = HWND::default();
    unsafe {
        let _ = EnumChildWindows(
            Some(parent),
            Some(find_ui),
            LPARAM(&mut found as *mut HWND as isize),
        );
    }
    if !found.0.is_null() {
        update(parent, |s| s.ui = found.0 as isize);
    }
    found
}

unsafe extern "system" fn find_ui(hwnd: HWND, data: LPARAM) -> BOOL {
    let mut name = [0u16; 32];
    let len = unsafe { GetClassNameW(hwnd, &mut name) };
    let class = String::from_utf16_lossy(&name[..len as usize]);
    if class != "Chrome_WidgetWin_1" {
        return BOOL(1);
    }
    let parent = unsafe { GetParent(hwnd) }.unwrap_or_default();
    let slot = unsafe { &mut *(data.0 as *mut HWND) };
    // The interface is a child of the window. A page's browser is too, and is found later.
    if slot.0.is_null() && !parent.0.is_null() {
        *slot = hwnd;
        return BOOL(0);
    }
    BOOL(1)
}

fn tell_resized(hwnd: HWND) {
    use tauri::Manager;
    let Some(app) = super::APP.get() else {
        return;
    };
    let Some(label) = super::KNOWN.with_borrow(|known| {
        known
            .get(&(hwnd.0 as isize))
            .map(|known| known.window.clone())
    }) else {
        return;
    };
    if let Some(window) = app.get_window(&label) {
        crate::engine::note_interface_size(&window);
    }
}
