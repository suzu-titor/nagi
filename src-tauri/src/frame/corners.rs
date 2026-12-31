//! The windows that round a page's corners. Everything here runs on the window's thread.
//!
//! A page is a square child window. Over each rounded corner lies a small layered window that
//! paints, with per-pixel alpha, what lies behind the sheet. A window region would cut the
//! page too, but with jagged edges.

use super::{corner_alpha, Corner};
use std::{cell::RefCell, collections::HashMap};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
        Graphics::Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject,
            AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, DIB_RGB_COLORS,
            HGDIOBJ,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
};

thread_local! {
    /// The corner windows of each page on screen, with what each of them shows.
    static CAPS: RefCell<HashMap<String, Vec<(isize, Corner)>>> = RefCell::default();
}

fn handle(raw: isize) -> HWND {
    HWND(raw as *mut _)
}

/// Puts every corner back above the pages, after a page was added.
pub fn raise() {
    CAPS.with_borrow(|caps| {
        for (raw, _) in caps.values().flatten() {
            place(handle(*raw), HWND_TOP);
        }
    });
}

/// Moves a child window above or below the others beside it, where it stands.
pub fn place(child: HWND, after: HWND) {
    let _ = unsafe {
        SetWindowPos(
            child,
            Some(after),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
    };
}

/// The name of the corners a page has beside what lies over it, next to the page's own.
fn beside_name(page: &str) -> String {
    format!("{page} beside")
}

/// The windows of one page's corners, also of those beside what lies over it.
pub fn each(page: &str, mut work: impl FnMut(HWND)) {
    CAPS.with_borrow(|caps| {
        for name in [page, &beside_name(page)] {
            for (raw, _) in caps.get(name).into_iter().flatten() {
                work(handle(*raw));
            }
        }
    });
}

/// Rounds a page beside what slides out over it. These stay right above the page, wherever it is
/// among the others: a page that lies under the interface keeps them there.
pub fn beside(host: HWND, page: &str, corners: &[Corner]) {
    let name = beside_name(page);
    let had = CAPS.with_borrow(|caps| caps.get(&name).map_or(0, Vec::len));
    if had == 0 && corners.is_empty() {
        return;
    }
    let Ok(parent) = (unsafe { GetParent(host) }) else {
        return;
    };
    let above = unsafe { GetWindow(host, GW_HWNDPREV) }.unwrap_or(HWND_TOP);
    set(parent, name.clone(), corners);
    if had != corners.len() {
        CAPS.with_borrow(|caps| {
            for (raw, _) in caps.get(&name).into_iter().flatten() {
                place(handle(*raw), above);
            }
        });
    }
}

/// Whether two corners look the same, wherever they are.
fn alike(a: &Corner, b: &Corner) -> bool {
    Corner {
        x: b.x,
        y: b.y,
        ..*a
    } == *b
}

/// Moves one page's corners, or draws them anew where they look different. No corners takes
/// them away.
pub fn set(parent: HWND, page: String, corners: &[Corner]) {
    let old = CAPS
        .with_borrow_mut(|caps| caps.remove(&page))
        .unwrap_or_default();
    let same = old.len() == corners.len() && old.iter().zip(corners).all(|((_, a), b)| alike(a, b));
    if same {
        let moved = old
            .into_iter()
            .zip(corners)
            .map(|((raw, _), corner)| {
                let _ = unsafe {
                    SetWindowPos(
                        handle(raw),
                        None,
                        corner.x,
                        corner.y,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                    )
                };
                (raw, *corner)
            })
            .collect::<Vec<_>>();
        if !moved.is_empty() {
            CAPS.with_borrow_mut(|caps| caps.insert(page, moved));
        }
        return;
    }
    // The new ones first, so a corner never shows square in between.
    let new: Vec<_> = corners
        .iter()
        .filter_map(|corner| Some((create(parent, corner)?.0 as isize, *corner)))
        .collect();
    for (raw, _) in old {
        let _ = unsafe { DestroyWindow(handle(raw)) };
    }
    if !new.is_empty() {
        CAPS.with_borrow_mut(|caps| caps.insert(page, new));
    }
}

/// Takes all of a page's corners away.
pub fn gone(page: String) {
    set(HWND::default(), beside_name(&page), &[]);
    set(HWND::default(), page, &[]);
}

unsafe extern "system" fn cap_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn create(parent: HWND, corner: &Corner) -> Option<HWND> {
    const CLASS: PCWSTR = w!("NAGI_CORNER");
    unsafe {
        let module = HINSTANCE(GetModuleHandleW(None).ok()?.0);
        RegisterClassExW(&WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(cap_proc),
            hInstance: module,
            lpszClassName: CLASS,
            ..Default::default()
        });
        // Transparent to the pointer: these are a few pixels of paint.
        let window = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE,
            CLASS,
            PCWSTR::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            corner.x,
            corner.y,
            corner.size,
            corner.size,
            Some(parent),
            None,
            Some(module),
            None,
        )
        .ok()?;
        if paint(window, corner).is_none() {
            let _ = DestroyWindow(window);
            return None;
        }
        let _ = SetWindowPos(
            window,
            Some(HWND_TOP),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        Some(window)
    }
}

/// Fills the window: the colour behind the sheet, as strong as each pixel lies outside the curve.
unsafe fn paint(window: HWND, corner: &Corner) -> Option<()> {
    let size = corner.size;
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: size,
            // Top down, as the pixels are written.
            biHeight: -size,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    let dc = CreateCompatibleDC(None);
    if dc.is_invalid() {
        return None;
    }
    let mut bits = std::ptr::null_mut();
    let done = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)
        .ok()
        .and_then(|bitmap| {
            let alpha = corner_alpha(size, corner.exponent);
            let pixels = std::slice::from_raw_parts_mut(bits.cast::<[u8; 4]>(), alpha.len());
            let [r, g, b] = corner.color;
            let side = size as usize;
            for (i, pixel) in pixels.iter_mut().enumerate() {
                // The others are the top left corner in a mirror.
                let (x, y) = (i % side, i / side);
                let x = if corner.right { side - 1 - x } else { x };
                let y = if corner.bottom { side - 1 - y } else { y };
                let a = alpha[y * side + x];
                let premultiplied = |c: u8| (u16::from(c) * u16::from(a) / 255) as u8;
                *pixel = [premultiplied(b), premultiplied(g), premultiplied(r), a];
            }
            let old = SelectObject(dc, HGDIOBJ(bitmap.0));
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            let shown = UpdateLayeredWindow(
                window,
                None,
                None,
                Some(&SIZE { cx: size, cy: size }),
                Some(dc),
                Some(&POINT { x: 0, y: 0 }),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );
            SelectObject(dc, old);
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            shown.ok()
        });
    let _ = DeleteDC(dc);
    done
}
