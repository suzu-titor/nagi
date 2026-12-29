//! What follows the pointer while a tab or a part of Nagi is carried out of its window, and
//! then grows into the window it becomes.
//!
//! A window with an interface of its own takes a moment to open, so what is carried is only a
//! picture that the interface has drawn: one layered window that the pointer goes through. It
//! lives on a thread of its own, which keeps it moving however busy the others are.

use crate::frame::{corner_alpha, Area};
use std::{
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex,
    },
    time::{Duration, Instant},
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
        Graphics::{
            Dwm::DwmFlush,
            Gdi::{
                CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject,
                AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
                DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
            },
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
};

/// How long the growing takes, and the last fading that uncovers the window.
const GROW: Duration = Duration::from_millis(340);
const FADE: Duration = Duration::from_millis(140);
/// Grown and still waiting for the window after this long, it shows again what is coming.
const SIGN: Duration = Duration::from_millis(400);
/// The window uncovers itself in the end. This is for one that never came to be.
const PATIENCE: Duration = Duration::from_secs(60);
/// The rounding that Windows gives its windows, at 100% scale.
const WINDOW_CORNER: f64 = 8.0;

/// A picture of what is carried, as the interface has drawn it.
#[derive(Clone)]
pub struct Picture {
    pub width: i32,
    pub height: i32,
    /// Blue, green, red and alpha of each pixel, the first three multiplied by the last.
    pub pixels: Vec<[u8; 4]>,
    /// Where the pointer holds it.
    pub grip: (i32, i32),
    /// The thing itself, without its shadow.
    pub card: Area,
    pub radius: i32,
}

/// What it grows into.
#[derive(Clone)]
pub struct Goal {
    /// The window that will be there.
    pub window: String,
    pub area: Area,
    /// The paper of the window to come.
    pub color: [u8; 3],
    /// Physical pixels to one at 100%.
    pub scale: f64,
    /// Whether the picture stays in the middle, not at the top left.
    pub middle: bool,
    /// Without, it is there at once, as for someone who asked for less motion.
    pub moves: bool,
}

enum Say {
    Show(Box<Picture>, (i32, i32)),
    /// A better picture of the same thing.
    Again(Box<Picture>),
    Move((i32, i32)),
    Grow(Box<Goal>),
    /// This window is there: uncover it.
    Uncover(String),
    Gone,
}

#[derive(Default)]
pub struct Ghost(Mutex<Option<Sender<Say>>>);

impl Ghost {
    /// What is said to one that has gone already is lost, and nothing waits for it.
    fn say(&self, what: Say) {
        if let Some(tx) = &*self.0.lock().unwrap_or_else(|e| e.into_inner()) {
            let _ = tx.send(what);
        }
    }
    /// Shows the picture with the pointer's grip at a point of the screen.
    pub fn show(&self, picture: Picture, at: (i32, i32)) {
        let (tx, rx) = mpsc::channel();
        let _ = tx.send(Say::Show(Box::new(picture), at));
        // Takes the place of one that is still on its way out.
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
        std::thread::spawn(move || follow(rx));
    }
    pub fn again(&self, picture: Picture) {
        self.say(Say::Again(Box::new(picture)));
    }
    pub fn to(&self, at: (i32, i32)) {
        self.say(Say::Move(at));
    }
    pub fn grow(&self, goal: Goal) {
        self.say(Say::Grow(Box::new(goal)));
    }
    pub fn uncover(&self, window: &str) {
        self.say(Say::Uncover(window.to_owned()));
    }
    pub fn gone(&self) {
        self.say(Say::Gone);
    }
}

/// Quick at first and then coming to rest.
fn ease(t: f64) -> f64 {
    1.0 - (1.0 - t.clamp(0.0, 1.0)).powi(3)
}

fn between(from: Area, to: Area, t: f64) -> Area {
    let at = |a: i32, b: i32| (f64::from(a) + f64::from(b - a) * t).round() as i32;
    Area {
        left: at(from.left, to.left),
        top: at(from.top, to.top),
        right: at(from.right, to.right),
        bottom: at(from.bottom, to.bottom),
    }
}

/// How strong the picture still is while its card grows: gone well before the end.
fn strength(t: f64) -> f64 {
    (1.0 - t / 0.45).clamp(0.0, 1.0)
}

/// What the card is made of, read beside its left edge, where nothing is drawn on it.
fn stuff(picture: &Picture) -> Option<[u8; 3]> {
    let card = picture.card;
    let (x, y) = (
        card.left + (picture.radius / 2).max(1),
        (card.top + card.bottom) / 2,
    );
    let [b, g, r, alpha] = *picture.pixels.get((y * picture.width + x) as usize)?;
    (alpha > 0).then(|| [r, g, b].map(|c| (u32::from(c) * 255 / u32::from(alpha)).min(255) as u8))
}

/// Draws the growing card: it turns from what the picture is made of into the paper of the
/// window, with round corners, and the picture on it leaves.
/// `out` has `stride` pixels to a row and is written from its top left. `left` is how much of
/// the card's own colour and of the picture there still is.
fn draw(
    out: &mut [[u8; 4]],
    stride: usize,
    size: (i32, i32),
    radius: i32,
    goal: &Goal,
    picture: &Picture,
    (tint, left): (f64, f64),
) {
    let (width, height) = (size.0 as usize, size.1 as usize);
    let made = stuff(picture).unwrap_or(goal.color);
    let mix = |i: usize| {
        let (from, to) = (f64::from(made[i]), f64::from(goal.color[i]));
        (to + (from - to) * tint).round() as u8
    };
    let (r, g, b) = (mix(0), mix(1), mix(2));
    for row in out.chunks_mut(stride).take(height) {
        row[..width].fill([b, g, r, 255]);
    }
    if left > 0.0 {
        let card = picture.card;
        let (cw, ch) = (card.right - card.left, card.bottom - card.top);
        let at = if goal.middle {
            ((size.0 - cw) / 2, (size.1 - ch) / 2)
        } else {
            (0, 0)
        };
        let part = (left * 256.0) as u32;
        for y in 0..ch.min(size.1 - at.1.max(0)) {
            for x in 0..cw.min(size.0 - at.0.max(0)) {
                let (ox, oy) = (x + at.0, y + at.1);
                if ox < 0 || oy < 0 {
                    continue;
                }
                let from = ((y + card.top) * picture.width + x + card.left) as usize;
                let Some(over) = picture.pixels.get(from) else {
                    continue;
                };
                let under = &mut out[oy as usize * stride + ox as usize];
                let alpha = u32::from(over[3]) * part / 256;
                for c in 0..3 {
                    let new = u32::from(over[c]) * part / 256;
                    under[c] = (new + u32::from(under[c]) * (255 - alpha) / 255).min(255) as u8;
                }
            }
        }
    }
    let radius = radius.clamp(0, size.0.min(size.1) / 2);
    let cut = corner_alpha(radius, 2.0);
    let side = radius as usize;
    for y in 0..side {
        for x in 0..side {
            let keep = 255 - u32::from(cut[y * side + x]);
            for (px, py) in [
                (x, y),
                (width - 1 - x, y),
                (x, height - 1 - y),
                (width - 1 - x, height - 1 - y),
            ] {
                for c in &mut out[py * stride + px] {
                    *c = (u32::from(*c) * keep / 255) as u8;
                }
            }
        }
    }
}

/// Pixels that Windows can show in a layered window.
struct Canvas {
    dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut [u8; 4],
    width: i32,
    height: i32,
}

impl Canvas {
    fn new(width: i32, height: i32) -> Option<Self> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Top down, as the pixels are written.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                return None;
            }
            let mut bits = std::ptr::null_mut();
            let made = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0);
            let Some(bitmap) = made.ok().filter(|_| !bits.is_null()) else {
                let _ = DeleteDC(dc);
                return None;
            };
            Some(Self {
                old: SelectObject(dc, HGDIOBJ(bitmap.0)),
                dc,
                bitmap,
                bits: bits.cast(),
                width,
                height,
            })
        }
    }
    fn pixels(&mut self) -> &mut [[u8; 4]] {
        // SAFETY: the section is this large, and lives until it is dropped.
        unsafe { std::slice::from_raw_parts_mut(self.bits, (self.width * self.height) as usize) }
    }
    fn show(&self, window: HWND, at: (i32, i32), size: (i32, i32), alpha: u8) {
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: alpha,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let _ = unsafe {
            UpdateLayeredWindow(
                window,
                None,
                Some(&POINT { x: at.0, y: at.1 }),
                Some(&SIZE {
                    cx: size.0,
                    cy: size.1,
                }),
                Some(self.dc),
                Some(&POINT { x: 0, y: 0 }),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            )
        };
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            let _ = DeleteDC(self.dc);
        }
    }
}

unsafe extern "system" fn ghost_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn create() -> Option<HWND> {
    const CLASS: PCWSTR = w!("NAGI_GHOST");
    unsafe {
        let module = HINSTANCE(GetModuleHandleW(None).ok()?.0);
        RegisterClassExW(&WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(ghost_proc),
            hInstance: module,
            lpszClassName: CLASS,
            ..Default::default()
        });
        // The pointer goes through it, to the window that it might be dropped on.
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            CLASS,
            PCWSTR::null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(module),
            None,
        )
        .ok()
    }
}

/// Lets the window answer Windows, which would otherwise think it hangs.
fn pump() {
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            DispatchMessageW(&msg);
        }
    }
}

/// Waits for the next picture of the screen.
fn next_frame() {
    // Without a composited desktop, as in the tests, it returns at once with an error.
    if unsafe { DwmFlush() }.is_err() {
        std::thread::sleep(Duration::from_millis(8));
    }
}

fn paint(picture: &Picture) -> Option<Canvas> {
    let mut canvas = Canvas::new(picture.width, picture.height)?;
    canvas.pixels().copy_from_slice(&picture.pixels);
    Some(canvas)
}

fn follow(rx: Receiver<Say>) {
    let Some(window) = create() else { return };
    carry(window, &rx);
    let _ = unsafe { DestroyWindow(window) };
}

fn carry(window: HWND, rx: &Receiver<Say>) {
    let mut held: Option<(Picture, Canvas)> = None;
    let mut pointer = (0, 0);
    loop {
        pump();
        let mut said = match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(said) => said,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        // Only the last of many moves counts.
        while matches!(said, Say::Move(_)) {
            match rx.try_recv() {
                Ok(next) => {
                    if let Say::Move(at) = said {
                        pointer = at;
                    }
                    said = next;
                }
                Err(_) => break,
            }
        }
        match said {
            Say::Show(picture, at) => {
                pointer = at;
                held = paint(&picture).map(|canvas| (*picture, canvas));
                let _ = unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
            }
            Say::Again(picture) if held.is_some() => {
                held = paint(&picture).map(|canvas| (*picture, canvas));
            }
            Say::Move(at) => pointer = at,
            Say::Grow(goal) => {
                if let Some((picture, _)) = &held {
                    grow(window, rx, picture, pointer, &goal);
                }
                return;
            }
            Say::Gone => return,
            Say::Again(_) | Say::Uncover(_) => {}
        }
        if let Some((picture, canvas)) = &held {
            let at = (pointer.0 - picture.grip.0, pointer.1 - picture.grip.1);
            canvas.show(window, at, (picture.width, picture.height), 255);
        }
    }
}

fn grow(window: HWND, rx: &Receiver<Say>, picture: &Picture, pointer: (i32, i32), goal: &Goal) {
    let corner = (pointer.0 - picture.grip.0, pointer.1 - picture.grip.1);
    let from = Area {
        left: corner.0 + picture.card.left,
        top: corner.1 + picture.card.top,
        right: corner.0 + picture.card.right,
        bottom: corner.1 + picture.card.bottom,
    };
    let size = |a: Area| ((a.right - a.left).max(1), (a.bottom - a.top).max(1));
    let (first, last) = (size(from), size(goal.area));
    let Some(mut canvas) = Canvas::new(first.0.max(last.0), first.1.max(last.1)) else {
        return;
    };
    let stride = canvas.width as usize;
    let end_radius = (WINDOW_CORNER * goal.scale).round() as i32;
    let began = Instant::now();
    loop {
        pump();
        let time = if goal.moves {
            (began.elapsed().as_secs_f64() / GROW.as_secs_f64()).min(1.0)
        } else {
            1.0
        };
        let t = ease(time);
        let now = between(from, goal.area, t);
        let radius = picture.radius + (f64::from(end_radius - picture.radius) * t) as i32;
        draw(
            canvas.pixels(),
            stride,
            size(now),
            radius,
            goal,
            picture,
            (strength(time), strength(time)),
        );
        canvas.show(window, (now.left, now.top), size(now), 255);
        if time >= 1.0 {
            break;
        }
        next_frame();
    }
    let (at, size) = ((goal.area.left, goal.area.top), last);
    let waits = Instant::now();
    let middle = Goal {
        middle: true,
        ..goal.clone()
    };
    let mut sign = 0.0;
    loop {
        pump();
        match rx.recv_timeout(Duration::from_millis(30)) {
            Ok(Say::Uncover(window)) if window == goal.window => break,
            Ok(Say::Gone) | Err(RecvTimeoutError::Disconnected) => return,
            _ if waits.elapsed() >= PATIENCE => break,
            _ => {}
        }
        // Nobody looks at an empty sheet and wonders: what was carried comes back, in the middle.
        if waits.elapsed() >= SIGN && sign < 1.0 {
            sign = if goal.moves { sign + 0.125 } else { 1.0 };
            let look = (0.0, sign);
            draw(
                canvas.pixels(),
                stride,
                size,
                end_radius,
                &middle,
                picture,
                look,
            );
            canvas.show(window, at, size, 255);
        }
    }
    let began = Instant::now();
    while goal.moves && began.elapsed() < FADE {
        let left = 1.0 - began.elapsed().as_secs_f64() / FADE.as_secs_f64();
        canvas.show(window, at, size, (left * 255.0) as u8);
        pump();
        next_frame();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(left: i32, top: i32, right: i32, bottom: i32) -> Area {
        Area {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn it_grows_from_the_card_to_the_window() {
        let (from, to) = (area(500, 300, 600, 340), area(100, 100, 1100, 800));
        assert_eq!(between(from, to, ease(0.0)), from);
        assert_eq!(between(from, to, ease(1.0)), to);
        let half = between(from, to, 0.5);
        assert_eq!(half, area(300, 200, 850, 570));
        assert!(ease(0.5) > 0.85, "most of the way is quick");
    }

    #[test]
    fn the_picture_leaves_the_paper_and_the_corners_stay_round() {
        let picture = Picture {
            width: 4,
            height: 4,
            pixels: vec![[0, 0, 255, 255]; 16],
            grip: (0, 0),
            card: area(0, 0, 4, 4),
            radius: 0,
        };
        let goal = Goal {
            window: String::new(),
            area: area(0, 0, 20, 20),
            color: [10, 20, 30],
            scale: 1.0,
            middle: true,
            moves: true,
        };
        let mut out = vec![[9; 4]; 32 * 20];
        draw(&mut out, 32, (20, 20), 4, &goal, &picture, (1.0, 1.0));
        assert_eq!(out[10 * 32 + 10], [0, 0, 255, 255], "red in the middle");
        assert_eq!(out[10 * 32 + 2], [0, 0, 255, 255], "of the same stuff");
        assert_eq!(out[0], [0; 4], "nothing in the corner");
        assert_eq!(out[20], [9; 4], "nothing beside it");
        draw(
            &mut out,
            32,
            (20, 20),
            4,
            &goal,
            &picture,
            (strength(0.5), strength(0.5)),
        );
        assert_eq!(out[10 * 32 + 10], [30, 20, 10, 255], "gone half way");
        assert_eq!(out[10 * 32 + 2], [30, 20, 10, 255], "and paper everywhere");
    }
}
