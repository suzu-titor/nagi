//! The page of a password manager inside a sheet of the interface, as a menu of the browser.
use super::{native, PasswordManager, Place};
use crate::{
    engine,
    error::{AppError, Result},
    store::Store,
};
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc,
};
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Url, Window,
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

/// The number of the manager's page that is open, which is part of its name. A page that was closed
/// a moment ago may still have the last one.
static TURN: AtomicU32 = AtomicU32::new(0);

fn name(turn: u32) -> String {
    format!("passwords-{turn}")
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
    pub fn label(&self) -> String {
        name(self.turn)
    }
    /// It has something to show now. Not when it was closed while it loaded.
    pub fn arrived(&self) {
        if TURN.load(Ordering::Relaxed) != self.turn {
            return;
        }
        if let Some(page) = self.app.get_webview(&self.label()) {
            let _ = page.show();
            crate::frame::fit_corners(&self.app, page.label());
            let _ = page.set_focus();
        }
    }
    /// Escape closes it, as it closes every menu.
    pub fn escape(&self) {
        let _ = self.app.emit_to(self.ui.as_str(), "passwords:close", ());
    }
}

/// It reaches nothing of Nagi's, and links in it to the web open in Nagi's tabs, never here. It
/// is not seen before it has something to show.
pub fn open(window: &Window, manager: &PasswordManager, place: Place) -> Result<String> {
    let app = window.app_handle().clone();
    close(&app);
    // It has to be in the profile before its page can open.
    crate::browser::with_pages_profile(&app, |_| Ok(()))?;
    let own = format!("chrome-extension://{}/", manager.id);
    let ui = crate::windowing::ui_of(window.label());
    let sheet = Arc::new(Sheet {
        app: app.clone(),
        ui: ui.clone(),
        turn: TURN.fetch_add(1, Ordering::Relaxed) + 1,
        address: Url::parse(&format!("{own}{}", manager.popup))
            .map_err(|_| AppError::Unavailable(manager.name.into()))?,
        start: manager
            .start
            .map(|page| ask_for_start(&format!("{own}{page}"))),
    });
    let label = sheet.label();
    let (from_link, from_window) = ((app.clone(), ui.clone()), (app.clone(), ui));
    let mut builder = engine::WebviewBuilder::new(&label, engine::first(&sheet.address))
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
    let bounds = rectangle(place);
    let builder = native::prepare(builder, &sheet);
    let page = engine::add_child(window, builder, bounds.position, bounds.size)?;
    page.hide()?;
    native::begin(&page, &sheet)?;
    Ok(label)
}

/// Follows the sheet it is in.
pub fn place(app: &AppHandle, at: Place) -> Result<()> {
    let label = name(TURN.load(Ordering::Relaxed));
    if let Some(page) = app.get_webview(&label) {
        page.set_bounds(rectangle(at))?;
        crate::frame::fit_corners(app, &label);
    }
    Ok(())
}

pub fn close(app: &AppHandle) {
    let label = name(TURN.fetch_add(1, Ordering::Relaxed));
    crate::frame::drop_corners(app, &label);
    if let Some(page) = app.get_webview(&label) {
        let _ = page.hide();
        let _ = page.close();
    }
}
