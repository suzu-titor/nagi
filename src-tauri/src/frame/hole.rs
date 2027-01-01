//! Openings in a child window. What lies under one is seen through it and gets its clicks,
//! while the page around it goes on. Everything here runs on the window's thread.

use super::Area;
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, MapWindowPoints, SetWindowRgn,
        HGDIOBJ, RGN_DIFF,
    },
    UI::WindowsAndMessaging::{GetParent, GetWindowRect},
};

/// Where a child lies in its parent.
fn place(child: HWND) -> Option<Area> {
    let mut rect = RECT::default();
    unsafe {
        GetWindowRect(child, &mut rect).ok()?;
        let mut corners = [
            POINT {
                x: rect.left,
                y: rect.top,
            },
            POINT {
                x: rect.right,
                y: rect.bottom,
            },
        ];
        MapWindowPoints(None, Some(GetParent(child).ok()?), &mut corners);
        Some(Area {
            left: corners[0].x,
            top: corners[0].y,
            right: corners[1].x,
            bottom: corners[1].y,
        })
    }
}

/// Cuts the areas, in pixels of the parent, out of a child. None of them makes the child whole.
/// Says where the child lies.
pub fn cut(child: HWND, holes: &[(Area, i32)]) -> Option<Area> {
    let page = place(child);
    let through: Vec<_> = holes
        .iter()
        .filter(|(hole, _)| {
            page.is_some_and(|page| {
                hole.left < page.right
                    && hole.right > page.left
                    && hole.top < page.bottom
                    && hole.bottom > page.top
            })
        })
        .collect();
    unsafe {
        let Some(page) = page.filter(|_| !through.is_empty()) else {
            SetWindowRgn(child, None, true);
            return page;
        };
        let left = CreateRectRgn(0, 0, page.right - page.left, page.bottom - page.top);
        for (hole, radius) in through {
            let (left_at, top) = (hole.left - page.left, hole.top - page.top);
            let (right, bottom) = (hole.right - page.left, hole.bottom - page.top);
            // The end of a region is not part of it, and a round one is a pixel short besides.
            let opening = if *radius > 0 {
                CreateRoundRectRgn(left_at, top, right + 1, bottom + 1, radius * 2, radius * 2)
            } else {
                CreateRectRgn(left_at, top, right, bottom)
            };
            CombineRgn(Some(left), Some(left), Some(opening), RGN_DIFF);
            let _ = DeleteObject(HGDIOBJ(opening.0));
        }
        // The window owns the region from here on, unless it refuses it.
        if SetWindowRgn(child, Some(left), true) == 0 {
            let _ = DeleteObject(HGDIOBJ(left.0));
        }
        Some(page)
    }
}
