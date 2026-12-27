//! The small window of a password manager, below its button in Nagi's bar.
use super::{native, Button, PasswordManager};
use crate::{
    engine,
    error::{AppError, Result},
    store::Store,
    UI_WEBVIEW,
};
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle},
    AppHandle, Emitter, Manager, PhysicalPosition, Url, WebviewWindow,
};

const WINDOW: &str = "passwords";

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
fn to_a_tab(app: &AppHandle, url: &str) {
    if let Ok(url) = crate::browser::web_url(url) {
        if let Some(window) = app.get_window(crate::MAIN_WINDOW) {
            let _ = window.set_focus();
        }
        let url = serde_json::json!({ "url": url.as_str() });
        let _ = app.emit_to(UI_WEBVIEW, "app:open-url", url);
    }
}

/// The corner of a window that hangs from a button: right edge on right edge, and all of it on
/// the screen. `screen` is its left, top, right and bottom.
fn corner(button: (i32, i32), size: (i32, i32), screen: (i32, i32, i32, i32)) -> (i32, i32) {
    let (left, top, right, bottom) = screen;
    (
        (button.0 - size.0).min(right - size.0).max(left),
        button.1.min(bottom - size.1).max(top),
    )
}

/// Puts the manager's window below its button in Nagi's bar.
fn hang(window: &WebviewWindow, main: &tauri::Window, button: Button) -> Result<()> {
    let start = main.inner_position()?;
    let at = (start.x + button.right, start.y + button.bottom);
    let Some(monitor) = main.current_monitor()? else {
        return Ok(());
    };
    let area = monitor.work_area();
    let (left, top) = (area.position.x, area.position.y);
    let screen = (
        left,
        top,
        left + area.size.width as i32,
        top + area.size.height as i32,
    );
    // Its size changes when it comes to a screen with another scale, so it is put there twice.
    for _ in 0..2 {
        let size = window.outer_size()?;
        let (x, y) = corner(at, (size.width as i32, size.height as i32), screen);
        window.set_position(PhysicalPosition::new(x, y))?;
    }
    Ok(())
}

/// The manager's own page in a small window. It reaches nothing of Nagi's, and links in it to
/// the web open in Nagi's tabs, never here.
pub fn open(app: &AppHandle, manager: &PasswordManager, button: Option<Button>) -> Result<()> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        if button.is_some() {
            window.close()?;
            return Ok(());
        }
        window.unminimize()?;
        window.set_focus()?;
        return Ok(());
    }
    // It has to be in the profile before its page can open.
    crate::browser::with_pages_profile(app, |_| Ok(()))?;
    let own = format!("chrome-extension://{}/", manager.id);
    let address = Url::parse(&format!("{own}{}", manager.popup))
        .map_err(|_| AppError::Unavailable(manager.name.into()))?;
    let start = manager
        .start
        .map(|page| ask_for_start(&format!("{own}{page}")));
    let (from_link, from_window) = (app.clone(), app.clone());
    let first = engine::first(&address);
    let mut builder = engine::WindowBuilder::new(app, WINDOW, first)
        .data_directory(engine::profile(&app.state::<Store>().1, "pages"))
        .browser_extensions_enabled(true)
        .title(manager.name)
        .inner_size(400.0, 640.0)
        .min_inner_size(360.0, 420.0)
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        .on_navigation(move |u| {
            let stays = u.as_str() == "about:blank" || u.as_str().starts_with(&own);
            if !stays {
                to_a_tab(&from_link, u.as_str());
            }
            stays
        })
        .on_new_window(move |u, _| {
            to_a_tab(&from_window, u.as_str());
            NewWindowResponse::Deny
        });
    if let Some(args) = crate::browser::pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    // It stays in front of Nagi, and goes away with it.
    let main = app.get_window(crate::MAIN_WINDOW);
    if let Some(main) = &main {
        builder = builder.owner_raw(main.hwnd()?);
    }
    let builder = native::prepare(builder, start.clone());
    let window = builder.visible(false).build()?;
    if let (Some(main), Some(button)) = (&main, button) {
        hang(&window, main, button)?;
    }
    window.show()?;
    window.set_focus()?;
    native::begin(&window, app, address, start)
}

#[cfg(test)]
mod tests {
    use super::corner;

    #[test]
    fn hangs_from_its_button_and_stays_on_the_screen() {
        let screen = (0, 0, 1920, 1040);
        assert_eq!(corner((1500, 44), (400, 680), screen), (1100, 44));
        // Nagi in the lower left corner of a second screen to the left of the first.
        let left = (-1920, 0, 0, 1040);
        assert_eq!(corner((-1700, 700), (400, 680), left), (-1920, 360));
        // Past the right edge, and on a screen that is smaller than the window.
        assert_eq!(corner((2000, 44), (400, 680), screen), (1520, 44));
        assert_eq!(corner((300, 44), (400, 680), (0, 0, 320, 480)), (0, 0));
    }
}
