//! The windows that round a page's top corners. Everything here runs on the window's thread.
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
    /// The corner windows of each page on screen.
    static CAPS: RefCell<HashMap<String, Vec<isize>>> = RefCell::default();
}

fn handle(raw: isize) -> HWND {
    HWND(raw as *mut _)
}

/// Puts every corner back above the pages, after a page was added.
pub fn raise() {
    CAPS.with_borrow(|caps| {
        for raw in caps.values().flatten() {
            let _ = unsafe {
                SetWindowPos(
                    handle(*raw),
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                )
            };
        }
    });
}

/// Replaces one page's corners. No corners takes them away.
pub fn set(parent: HWND, page: String, corners: &[Corner]) {
    let old = CAPS
        .with_borrow_mut(|caps| caps.remove(&page))
        .unwrap_or_default();
    // The new ones first, so a corner never shows square in between.
    let new: Vec<isize> = corners
        .iter()
        .filter_map(|corner| create(parent, corner))
        .map(|window| window.0 as isize)
        .collect();
    for raw in old {
        let _ = unsafe { DestroyWindow(handle(raw)) };
    }
    if !new.is_empty() {
        CAPS.with_borrow_mut(|caps| caps.insert(page, new));
    }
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
            for (i, (pixel, a)) in pixels.iter_mut().zip(&alpha).enumerate() {
                // The right corner is the left one in a mirror.
                let a = if corner.right {
                    alpha[i - i % size as usize + size as usize - 1 - i % size as usize]
                } else {
                    *a
                };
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
