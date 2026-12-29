//! The page of a password manager inside a sheet of the interface, as a menu of the browser.
use super::{native, PasswordManager, Place};
use crate::{
    engine,
    error::{AppError, Result},
    store::Store,
};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, PoisonError,
};
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Url, Webview, Window,
};

/// A manager says that its button has no popup now, and a browser then lets it open a page of
/// its own. Here the small window goes to that page. The manager may still be starting, so it
/// is asked for a while, and only from its popup.
fn ask_for_start(page: &str) -> String {
    format!(
        r#"if (!location.pathname.startsWith("/app/") && globalThis.chrome?.action) {{
  let left = 20;
  const ask = async () => {{
    if (!(await chrome.action.getPopup({{}}))) location.replace("{page}");
    else if (--left) setTimeout(ask, 400);
  }};
  ask();
}}"#
    )
}

/// A link to the web, such as the one to sign in, is a page like any other.
fn to_a_tab(app: &AppHandle, ui: &str, url: &str) {
    if let Ok(url) = crate::browser::web_url(url) {
        let _ = app.emit_to(ui, "passwords:close", ());
        let url = serde_json::json!({ "url": url.as_str() });
        let _ = app.emit_to(ui, "app:open-url", url);
    }
}

/// The number of the manager's page, which is part of its name. One that was closed a moment ago
/// may still have the last one.
static TURN: AtomicU32 = AtomicU32::new(0);
/// The sheet is on screen.
static OPEN: AtomicBool = AtomicBool::new(false);
/// The page has something to show.
static READY: AtomicBool = AtomicBool::new(false);
/// In which window there is a page, and of which manager. Never taken on the main thread, which making
/// a page waits for.
static WHOSE: Mutex<Option<(String, &'static str)>> = Mutex::new(None);

fn name(turn: u32) -> String {
    format!("passwords-{turn}")
}

fn now(app: &AppHandle) -> Option<Webview> {
    app.get_webview(&name(TURN.load(Ordering::Relaxed)))
}

/// Not seen before it has something to show, nor when it was closed while it loaded.
fn show_ready(page: &Webview) {
    if OPEN.load(Ordering::Relaxed) && READY.load(Ordering::Relaxed) {
        let _ = page.show();
        crate::frame::fit_corners(page.app_handle(), page.label());
        let _ = page.set_focus();
    }
}

fn rectangle(place: Place) -> tauri::Rect {
    tauri::Rect {
        position: PhysicalPosition::new(place.x, place.y).into(),
        size: PhysicalSize::new(place.width.max(1), place.height.max(1)).into(),
    }
}

/// What the engine is told of the page, and tells of it.
pub(super) struct Sheet {
    pub app: AppHandle,
    ui: String,
    turn: u32,
    pub address: Url,
    /// Runs in the page each time it is there.
    pub start: Option<String>,
}

impl Sheet {
    /// It has something to show now.
    pub fn arrived(&self) {
        if TURN.load(Ordering::Relaxed) != self.turn {
            return;
        }
        READY.store(true, Ordering::Relaxed);
        if let Some(page) = now(&self.app) {
            show_ready(&page);
        }
    }
    /// Escape closes it, as it closes every menu.
    pub fn escape(&self) {
        let _ = self.app.emit_to(self.ui.as_str(), "passwords:close", ());
    }
}

/// Makes the manager's page, hidden. It reaches nothing of Nagi's, and links in it to the web open
/// in Nagi's tabs, never here.
fn make(window: &Window, manager: &PasswordManager) -> Result<Webview> {
    let app = window.app_handle().clone();
    // It has to be in the profile before its page can open.
    crate::browser::with_pages_profile(&app, |_| Ok(()))?;
    let own = format!("chrome-extension://{}/", manager.id);
    let ui = crate::windowing::ui_of(window.label());
    READY.store(false, Ordering::Relaxed);
    let turn = TURN.fetch_add(1, Ordering::Relaxed) + 1;
    let sheet = Arc::new(Sheet {
        app: app.clone(),
        ui: ui.clone(),
        turn,
        address: Url::parse(&format!("{own}{}", manager.popup))
            .map_err(|_| AppError::Unavailable(manager.name.into()))?,
        start: manager
            .start
            .map(|page| ask_for_start(&format!("{own}{page}"))),
    });
    let (from_link, from_window) = ((app.clone(), ui.clone()), (app.clone(), ui));
    let mut builder = engine::WebviewBuilder::new(name(turn), engine::first(&sheet.address))
        .data_directory(engine::profile(&app.state::<Store>().1, "pages"))
        .browser_extensions_enabled(true)
        .focused(false)
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        .on_navigation(move |u| {
            let stays = u.as_str() == "about:blank" || u.as_str().starts_with(&own);
            if !stays {
                to_a_tab(&from_link.0, &from_link.1, u.as_str());
            }
            stays
        })
        .on_new_window(move |u, _| {
            to_a_tab(&from_window.0, &from_window.1, u.as_str());
            NewWindowResponse::Deny
        });
    if let Some(args) = crate::browser::pages_browser_args(&app) {
        builder = builder.additional_browser_args(&args);
    }
    let builder = native::prepare(builder, &sheet);
    let page = engine::add_child(
        window,
        builder,
        PhysicalPosition::new(-100, -100),
        PhysicalSize::new(1, 1),
    )?;
    page.hide()?;
    native::begin(&page, &sheet)?;
    Ok(page)
}

fn take_away(app: &AppHandle) {
    READY.store(false, Ordering::Relaxed);
    let label = name(TURN.fetch_add(1, Ordering::Relaxed));
    crate::frame::drop_corners(app, &label);
    if let Some(page) = app.get_webview(&label) {
        let _ = page.hide();
        let _ = page.close();
    }
}

/// The page of this manager in this window, made if there is none or only another one.
fn ensure(window: &Window, manager: &'static PasswordManager) -> Result<Webview> {
    let app = window.app_handle();
    let mut whose = WHOSE.lock().unwrap_or_else(PoisonError::into_inner);
    let wanted = Some((window.label().to_owned(), manager.id));
    if *whose == wanted {
        if let Some(page) = now(app) {
            return Ok(page);
        }
    }
    take_away(app);
    *whose = None;
    let page = make(window, manager)?;
    *whose = wanted;
    Ok(page)
}

/// Keeps the page of the chosen manager ready and hidden, so that its sheet opens at once. Takes it
/// away when none is chosen.
pub fn follow(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some((manager, _)) = super::folder(&app) {
            // The one of another window is ready too, and may be on screen there.
            let kept = {
                let whose = WHOSE.lock().unwrap_or_else(PoisonError::into_inner);
                whose.as_ref().is_some_and(|(_, id)| *id == manager.id)
            };
            if kept && now(&app).is_some() {
                return;
            }
            if let Some(window) = app.get_window(crate::MAIN_WINDOW) {
                let _ = ensure(&window, manager);
            }
            return;
        }
        let mut whose = WHOSE.lock().unwrap_or_else(PoisonError::into_inner);
        if whose.take().is_some() {
            OPEN.store(false, Ordering::Relaxed);
            take_away(&app);
        }
    });
}

/// Wakes the manager's background, for when the pointer rests on its button.
pub fn wake(app: &AppHandle) {
    match now(app) {
        Some(page) => {
            let _ = page.eval("void 0");
        }
        None => follow(app),
    }
}

pub fn open(window: &Window, manager: &'static PasswordManager, place: Place) -> Result<String> {
    OPEN.store(true, Ordering::Relaxed);
    let page = ensure(window, manager)?;
    page.set_bounds(rectangle(place))?;
    show_ready(&page);
    Ok(page.label().into())
}

/// Follows the sheet it is in.
pub fn place(app: &AppHandle, at: Place) -> Result<()> {
    if let Some(page) = now(app) {
        page.set_bounds(rectangle(at))?;
        if OPEN.load(Ordering::Relaxed) {
            crate::frame::fit_corners(app, page.label());
        }
    }
    Ok(())
}

pub fn close(app: &AppHandle) {
    OPEN.store(false, Ordering::Relaxed);
    if let Some(page) = now(app) {
        crate::frame::drop_corners(app, page.label());
        let _ = page.hide();
    }
    crate::browser::front_again(app);
}
