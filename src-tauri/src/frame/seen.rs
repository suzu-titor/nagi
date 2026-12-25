//! Whether any of the window can be seen. Windows tells a window when it is minimized but
//! never when another one covers it, and a webview hears of neither, so the start screen's
//! moving sky asks now and then.

use super::Area;
use std::ffi::c_void;
use windows::{
    core::BOOL,
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, POINT, RECT},
        Graphics::{
            Dwm::{
                DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
                DWMWINDOWATTRIBUTE,
            },
            Gdi::{
                ClientToScreen, CombineRgn, CreateRectRgn, DeleteObject, GetWindowRgnBox,
                IntersectRect, HRGN, NULLREGION, RGN_DIFF, RGN_ERROR,
            },
        },
        UI::WindowsAndMessaging::*,
    },
};

/// What is left of an area under others.
struct Left(HRGN);

impl Left {
    fn of(area: Area) -> Self {
        Self(unsafe { CreateRectRgn(area.left, area.top, area.right, area.bottom) })
    }

    /// Covers a part, and says whether anything is left.
    fn cover(&self, by: Area) -> bool {
        unsafe {
            let part = CreateRectRgn(by.left, by.top, by.right, by.bottom);
            let left = CombineRgn(Some(self.0), Some(self.0), Some(part), RGN_DIFF);
            let _ = DeleteObject(part.into());
            left != NULLREGION
        }
    }
}

impl Drop for Left {
    fn drop(&mut self) {
        let _ = unsafe { DeleteObject(self.0.into()) };
    }
}

fn attribute<T: Default>(hwnd: HWND, which: DWMWINDOWATTRIBUTE) -> Option<T> {
    let mut value = T::default();
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            which,
            std::ptr::from_mut(&mut value).cast::<c_void>(),
            size_of::<T>() as u32,
        )
    }
    .ok()
    .map(|()| value)
}

fn area(rect: RECT) -> Area {
    Area {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
    }
}

/// On screen at all: not minimized, and not on another virtual desktop.
fn shown(hwnd: HWND) -> bool {
    let open = unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
    open && attribute::<u32>(hwnd, DWMWA_CLOAKED).unwrap_or(0) == 0
}

/// Where a window hides everything under it. None for one that may be seen through: when in
/// doubt the sky goes on moving, which is better than a sky that stands still in sight.
fn hides(hwnd: HWND) -> Option<Area> {
    if !shown(hwnd) {
        return None;
    }
    let style = WINDOW_EX_STYLE(unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32);
    if style.contains(WS_EX_TRANSPARENT) || style.contains(WS_EX_NOREDIRECTIONBITMAP) {
        return None;
    }
    if style.contains(WS_EX_LAYERED) {
        let (mut key, mut alpha, mut flags) = (COLORREF(0), 0, LAYERED_WINDOW_ATTRIBUTES_FLAGS(0));
        unsafe {
            GetLayeredWindowAttributes(hwnd, Some(&mut key), Some(&mut alpha), Some(&mut flags))
        }
        .ok()?;
        if flags != LWA_ALPHA || alpha < 255 {
            return None;
        }
    }
    let mut rect = RECT::default();
    // One cut to a shape of its own.
    if unsafe { GetWindowRgnBox(hwnd, &mut rect) } != RGN_ERROR {
        return None;
    }
    // Without the invisible edges for resizing.
    if let Some(rect) = attribute::<RECT>(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS) {
        return Some(area(rect));
    }
    unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
    Some(area(rect))
}

/// The inside of the window that lies on a screen.
fn inside(hwnd: HWND) -> Option<Area> {
    let mut rect = RECT::default();
    unsafe { GetClientRect(hwnd, &mut rect) }.ok()?;
    let mut at = POINT::default();
    if !unsafe { ClientToScreen(hwnd, &mut at) }.as_bool() {
        return None;
    }
    let whole = RECT {
        left: at.x,
        top: at.y,
        right: at.x + rect.right,
        bottom: at.y + rect.bottom,
    };
    let metric = |which| unsafe { GetSystemMetrics(which) };
    let (left, top) = (metric(SM_XVIRTUALSCREEN), metric(SM_YVIRTUALSCREEN));
    let screens = RECT {
        left,
        top,
        right: left + metric(SM_CXVIRTUALSCREEN),
        bottom: top + metric(SM_CYVIRTUALSCREEN),
    };
    let mut on = RECT::default();
    // The desktop tests keep their window beside every screen and still take pictures of it.
    let some = unsafe { IntersectRect(&mut on, &whole, &screens) }.as_bool();
    Some(area(if some { on } else { whole }))
}

struct Look {
    hwnd: HWND,
    left: Left,
    seen: bool,
}

/// Windows come front to back, so all that come before ours are above it.
unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> BOOL {
    // SAFETY: `can_be_seen` passes its own `Look`, which outlives the enumeration.
    let look = unsafe { &mut *(data.0 as *mut Look) };
    if hwnd == look.hwnd {
        return false.into();
    }
    if let Some(by) = hides(hwnd) {
        look.seen = look.left.cover(by);
    }
    look.seen.into()
}

pub fn can_be_seen(hwnd: HWND) -> bool {
    if !shown(hwnd) {
        return false;
    }
    let Some(inside) = inside(hwnd) else {
        return true;
    };
    let mut look = Look {
        hwnd,
        left: Left::of(inside),
        seen: true,
    };
    // An error only says that the visit was ended early.
    let _ = unsafe { EnumWindows(Some(visit), LPARAM(std::ptr::from_mut(&mut look) as isize)) };
    look.seen
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> Area {
        Area {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn two_windows_side_by_side_cover_what_neither_does_alone() {
        let left = Left::of(rect(0, 0, 1000, 600));
        assert!(left.cover(rect(-8, -8, 500, 700)));
        assert!(left.cover(rect(501, 0, 1000, 600)), "one column is left");
        assert!(!left.cover(rect(500, 0, 501, 600)));
    }

    #[test]
    fn a_window_elsewhere_covers_nothing() {
        let left = Left::of(rect(0, 0, 1000, 600));
        assert!(left.cover(rect(1000, 0, 2000, 600)));
        assert!(left.cover(rect(10, 10, 990, 590)), "an edge is left");
        assert!(!left.cover(rect(0, 0, 1000, 600)));
    }
}
