//! The window itself. What is painted has a real button of Windows under it, too faint to see,
//! so that a keyboard and a screen reader find what an eye does.

use crate::{
    app::{Act, App, Hand, Wish},
    install,
    sea::Sea,
    view::{HEIGHT, WIDTH},
};
use std::{cell::RefCell, rc::Rc, time::Instant};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::{Dwm::*, Gdi::*},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Accessibility::NotifyWinEvent, HiDpi::*, Input::KeyboardAndMouse::*,
            Shell::ShellExecuteW, WindowsAndMessaging::*,
        },
    },
    core::{BOOL, HSTRING, Result, w},
};

const WEBSITE: windows::core::PCWSTR = w!("https://suzu-titor.github.io/nagi/");
const ACTS: [Act; 4] = [Act::Install, Act::Website, Act::Minimise, Act::Close];
/// The first number of a hidden button. Those below are Windows' own, such as Escape.
const FIRST: usize = 100;
const TICK: usize = 1;

struct Stand {
    window: HWND,
    app: App,
    sea: Rc<RefCell<Sea>>,
    scale: f32,
    last: Instant,
    controls: Vec<(Act, HWND)>,
    words: HWND,
    /// Whether the last thing used was the keyboard.
    keys: bool,
    fading: bool,
    done: bool,
    trouble: u32,
}

thread_local! {
    static STAND: RefCell<Option<Stand>> = const { RefCell::new(None) };
    /// What came in while the stand was busy.
    static ACTED: RefCell<Vec<Act>> = const { RefCell::new(Vec::new()) };
}

fn wants_still() -> bool {
    let mut moves = BOOL(1);
    let into = Some(&raw mut moves as _);
    let read = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            into,
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    read.is_ok() && !moves.as_bool()
}

/// Real pixels to one of ours, for a screen of this density. Smaller where it would not fit.
fn scale_for(dpi: u32, room: RECT) -> f32 {
    let wanted = dpi as f32 / 96.0;
    let fits = ((room.bottom - room.top) as f32 / (HEIGHT + 32.0))
        .min((room.right - room.left) as f32 / (WIDTH + 32.0));
    wanted.min(fits)
}

fn room_of(window: HWND) -> RECT {
    let mut about = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let _ = GetMonitorInfoW(
            MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST),
            &mut about,
        );
    }
    about.rcWork
}

fn faint(window: HWND) {
    let _ = unsafe { SetLayeredWindowAttributes(window, COLORREF(0), 1, LWA_ALPHA) };
}

impl Stand {
    fn hand(&self) -> Hand {
        let mut at = POINT::default();
        let over = unsafe {
            GetCursorPos(&mut at).is_ok()
                && GetAncestor(WindowFromPoint(at), GA_ROOT) == self.window
                && ScreenToClient(self.window, &mut at).as_bool()
        };
        let focus = unsafe { GetFocus() };
        Hand {
            at: over.then_some([at.x as f32 / self.scale, at.y as f32 / self.scale]),
            down: unsafe { GetKeyState(VK_LBUTTON.0 as i32) } < 0,
            focus: self
                .controls
                .iter()
                .find(|(_, control)| self.keys && *control == focus)
                .map(|(act, _)| *act),
        }
    }

    /// Gives the page its hidden buttons, and its words to those who listen.
    fn arrange(&mut self) {
        let had = unsafe { GetFocus() };
        let had = self.controls.iter().any(|(_, c)| *c == had);
        for (_, control) in self.controls.drain(..) {
            let _ = unsafe { DestroyWindow(control) };
        }
        let s = self.scale;
        for (act, label, [x, y, w, h]) in self.app.controls() {
            let id = FIRST + ACTS.iter().position(|a| *a == act).unwrap_or_default();
            let main = act == Act::Install;
            let made = unsafe {
                CreateWindowExW(
                    WS_EX_LAYERED,
                    w!("BUTTON"),
                    &HSTRING::from(label),
                    WS_CHILD
                        | WS_VISIBLE
                        | WS_TABSTOP
                        | WINDOW_STYLE(if main {
                            BS_DEFPUSHBUTTON
                        } else {
                            BS_PUSHBUTTON
                        } as u32),
                    (x * s) as i32,
                    (y * s) as i32,
                    (w * s) as i32,
                    (h * s) as i32,
                    Some(self.window),
                    Some(HMENU(id as _)),
                    None,
                    None,
                )
            };
            if let Ok(made) = made {
                faint(made);
                self.controls.push((act, made));
            }
        }
        unsafe {
            let _ = SetWindowTextW(self.words, &HSTRING::from(self.app.spoken()));
            NotifyWinEvent(
                EVENT_OBJECT_LIVEREGIONCHANGED,
                self.words,
                OBJID_CLIENT.0,
                0,
            );
            let first = self
                .controls
                .first()
                .filter(|(act, _)| *act != Act::Minimise);
            let to = match first {
                Some((_, control)) => *control,
                None => self.window,
            };
            if had || first.is_some() {
                let _ = SetFocus(Some(to));
            }
        }
        // Drawn over the water, never through it.
        let _ = unsafe { InvalidateRect(Some(self.window), None, false) };
    }

    fn wish(&mut self, wish: Wish) {
        unsafe {
            match wish {
                Wish::Minimise => {
                    let _ = ShowWindow(self.window, SW_MINIMIZE);
                }
                Wish::Close => self.done = true,
                Wish::Website => {
                    ShellExecuteW(None, w!("open"), WEBSITE, None, None, SW_SHOWNORMAL);
                }
                Wish::Open(program) => {
                    // This window stays in front until the other has its sky.
                    let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                    let _ = SetWindowPos(self.window, Some(HWND_TOPMOST), 0, 0, 0, 0, keep);
                    install::open(&program);
                }
                Wish::Fade(seen) => {
                    if !self.fading {
                        self.fading = true;
                        let style = GetWindowLongW(self.window, GWL_EXSTYLE);
                        let see_through = (WS_EX_LAYERED | WS_EX_TRANSPARENT).0 as i32;
                        SetWindowLongW(self.window, GWL_EXSTYLE, style | see_through);
                    }
                    let alpha = (seen * 255.0) as u8;
                    let _ = SetLayeredWindowAttributes(self.window, COLORREF(0), alpha, LWA_ALPHA);
                    self.done |= alpha == 0;
                }
            }
        }
    }

    /// The next picture.
    fn step(&mut self) {
        let now = Instant::now();
        let passed = (now - self.last).as_secs_f32().min(0.1);
        self.last = now;
        for act in ACTED.with_borrow_mut(std::mem::take) {
            if let Some(wish) = self.app.act(act) {
                self.wish(wish);
            }
        }
        let hand = self.hand();
        if let Some(at) = hand.at {
            self.app.touch(at, 0.45);
        }
        let sees = |program: &std::path::Path| install::on_screen(program);
        if let Some(wish) = self.app.step(passed, hand, &sees) {
            self.wish(wish);
        }
        if std::mem::take(&mut self.app.turned) {
            self.arrange();
        }
        if unsafe { IsIconic(self.window) }.as_bool() {
            std::thread::sleep(std::time::Duration::from_millis(60));
            return;
        }
        let view = self.app.view(self.scale, hand);
        let shown = self.sea.borrow().show(&view);
        match shown {
            Ok(true) => self.trouble = 0,
            Ok(false) => std::thread::sleep(std::time::Duration::from_millis(60)),
            // The graphics card went away, as it does when its driver is renewed.
            Err(_) => {
                self.trouble += 1;
                if self.trouble > 3 {
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }
                if let Ok(mut sea) = Sea::new() {
                    let [w, h] = size_at(self.scale);
                    if sea.onto(self.window, w as u32, h as u32).is_ok() {
                        *self.sea.borrow_mut() = sea;
                    }
                }
            }
        }
    }

    fn scaled(&mut self, scale: f32) {
        self.scale = scale;
        let [w, h] = size_at(scale);
        let _ = self.sea.borrow().resize(w as u32, h as u32);
        self.app.turned = true;
    }
}

fn size_at(scale: f32) -> [i32; 2] {
    [
        (WIDTH * scale).round() as i32,
        (HEIGHT * scale).round() as i32,
    ]
}

fn step() {
    STAND.with(|stand| {
        // While it is dragged Windows asks from within. One at a time.
        if let Ok(mut stand) = stand.try_borrow_mut()
            && let Some(stand) = stand.as_mut()
        {
            stand.step();
        }
    });
}

unsafe extern "system" fn hear(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match message {
            // The whole window is ours to paint, its frame too.
            WM_NCCALCSIZE if w.0 != 0 => return LRESULT(0),
            WM_NCACTIVATE => return DefWindowProcW(window, message, w, LPARAM(-1)),
            WM_NCHITTEST => return LRESULT(HTCAPTION as isize),
            WM_ERASEBKGND => return LRESULT(1),
            WM_PAINT => {
                let _ = ValidateRect(Some(window), None);
                return LRESULT(0);
            }
            WM_COMMAND => {
                let id = w.0 & 0xffff;
                if id == IDCANCEL.0 as usize {
                    ACTED.with_borrow_mut(|acted| acted.push(Act::Close));
                } else if let Some(act) = id.checked_sub(FIRST).and_then(|i| ACTS.get(i)) {
                    ACTED.with_borrow_mut(|acted| acted.push(*act));
                }
                return LRESULT(0);
            }
            WM_CLOSE => {
                ACTED.with_borrow_mut(|acted| acted.push(Act::Close));
                return LRESULT(0);
            }
            // Windows keeps to itself while the window is dragged. The sea goes on.
            WM_ENTERSIZEMOVE => {
                SetTimer(Some(window), TICK, 10, None);
            }
            WM_EXITSIZEMOVE => {
                let _ = KillTimer(Some(window), TICK);
            }
            WM_TIMER => step(),
            WM_DPICHANGED => {
                let to = *(l.0 as *const RECT);
                let scale = scale_for((w.0 & 0xffff) as u32, room_of(window));
                let [wide, tall] = size_at(scale);
                let keep = SWP_NOZORDER | SWP_NOACTIVATE;
                let _ = SetWindowPos(window, None, to.left, to.top, wide, tall, keep);
                STAND.with(|stand| {
                    if let Ok(mut stand) = stand.try_borrow_mut()
                        && let Some(stand) = stand.as_mut()
                    {
                        stand.scaled(scale);
                    }
                });
                return LRESULT(0);
            }
            _ => {}
        }
        DefWindowProcW(window, message, w, l)
    }
}

pub fn run() -> Result<()> {
    let sea = Rc::new(RefCell::new(Sea::new()?));
    unsafe {
        let program = GetModuleHandleW(None)?;
        let class = w!("NagiSetup");
        RegisterClassExW(&WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(hear),
            hInstance: program.into(),
            hIcon: LoadIconW(Some(program.into()), windows::core::PCWSTR(1 as _))
                .unwrap_or_default(),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            lpszClassName: class,
            ..Default::default()
        });
        let title = HSTRING::from(format!("{} setup", install::DISPLAY_NAME));
        let window = CreateWindowExW(
            WS_EX_APPWINDOW,
            class,
            &title,
            WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            WIDTH as i32,
            HEIGHT as i32,
            None,
            None,
            Some(program.into()),
            None,
        )?;
        let room = room_of(window);
        let scale = scale_for(GetDpiForWindow(window), room);
        let [w, h] = size_at(scale);
        let (x, y) = (
            (room.left + room.right - w) / 2,
            (room.top + room.bottom - h) / 2,
        );
        SetWindowPos(window, None, x, y, w, h, SWP_NOZORDER | SWP_FRAMECHANGED)?;
        let set = |what, value: u32| {
            let _ = DwmSetWindowAttribute(window, what, &raw const value as _, 4);
        };
        set(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND.0 as u32);
        set(DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE);
        set(DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
        // One pixel of glass keeps the shadow around a window with no frame.
        let _ = DwmExtendFrameIntoClientArea(
            window,
            &windows::Win32::UI::Controls::MARGINS {
                cyTopHeight: 1,
                ..Default::default()
            },
        );
        sea.borrow_mut().onto(window, w as u32, h as u32)?;

        let words = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT,
            w!("STATIC"),
            None,
            WS_CHILD | WS_VISIBLE,
            (64.0 * scale) as i32,
            (240.0 * scale) as i32,
            8,
            8,
            Some(window),
            None,
            None,
            None,
        )?;
        faint(words);
        let measures = sea.clone();
        let mut stand = Stand {
            window,
            app: App::new(
                install::here(),
                install::dark_windows(),
                wants_still(),
                Box::new(move |font, text| measures.borrow().ink.measure(font, text)),
            ),
            sea,
            scale,
            last: Instant::now(),
            controls: Vec::new(),
            words,
            keys: false,
            fading: false,
            done: false,
            trouble: 0,
        };
        // The first picture is there before the window is.
        stand.step();
        STAND.set(Some(stand));
        show(window);

        loop {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                match message.message {
                    WM_KEYDOWN if message.wParam.0 == VK_TAB.0 as usize => keys(true),
                    WM_LBUTTONDOWN | WM_NCLBUTTONDOWN => keys(false),
                    _ => {}
                }
                if !IsDialogMessageW(window, &message).as_bool() {
                    let _ = TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
            }
            step();
            if STAND.with_borrow(|stand| stand.as_ref().is_some_and(|s| s.done)) {
                break;
            }
        }
        let _ = ShowWindow(window, SW_HIDE);
        STAND.set(None);
        let _ = DestroyWindow(window);
    }
    Ok(())
}

fn show(window: HWND) {
    unsafe {
        // For looking at it while somebody works at the same computer.
        #[cfg(feature = "pictures")]
        if std::env::var_os("NAGI_SETUP_BEHIND").is_some() {
            let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW;
            let _ = SetWindowPos(window, Some(HWND_BOTTOM), 0, 0, 0, 0, keep);
            return;
        }
        let _ = ShowWindow(window, SW_SHOWNORMAL);
        let _ = SetForegroundWindow(window);
    }
}

fn keys(on: bool) {
    STAND.with(|stand| {
        if let Ok(mut stand) = stand.try_borrow_mut()
            && let Some(stand) = stand.as_mut()
        {
            stand.keys = on;
        }
    });
}

/// `--picture <file> <ready|working|fetching|failed|dawn> <seconds> [scale] [dark] [still]`
#[cfg(feature = "pictures")]
pub fn picture(given: Vec<String>) {
    let has = |word: &str| given.iter().any(|g| g == word);
    let seconds: f32 = given[2].parse().unwrap();
    let scale = given.get(3).and_then(|s| s.parse().ok()).unwrap_or(1.0);
    let sea = Rc::new(RefCell::new(Sea::new().unwrap()));
    let mut app = App::new(
        None,
        has("dark"),
        has("still"),
        Box::new(move |font, text| sea.borrow().ink.measure(font, text)),
    );
    let hand = Hand::default();
    let run = |app: &mut App, seconds: f32| {
        for _ in 0..(seconds * 60.0) as u32 {
            app.step(1.0 / 60.0, hand, &|_| false);
        }
    };
    if given[1] != "ready" {
        run(&mut app, 2.0);
        app.pretend(&given[1]);
    }
    run(&mut app, seconds);
    crate::sea::picture(&app.view(scale, hand), &given[0]).unwrap();
}
