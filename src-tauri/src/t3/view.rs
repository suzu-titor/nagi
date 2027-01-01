//! The page of Build, in a webview with a profile of its own. It may show the server's own
//! address and nothing else; whatever else it links to opens as a tab of Nagi.
use super::{native, page as pages, server, server::Live, Look, Server};
use crate::{
    browser::{self, web_url, Bounds},
    engine::{self, WebviewBuilder},
    error::{AppError, Result},
    frame,
    store::Store,
    MAIN_WINDOW, UI_WEBVIEW,
};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview,
};

/// Its label, and the name the window's frame knows it by.
pub const VIEW: &str = "build-view";
/// As with the apps: it draws at its full size beside the window until there is something to see.
const OUT_OF_SIGHT: f64 = 20_000.0;
const ARRIVE_WITHIN: Duration = Duration::from_secs(40);

#[derive(Default)]
struct Inner {
    /// The page has drawn, and takes Nagi's calls.
    ready: bool,
    shown: bool,
    /// The window it is in, kept here because asking the page for it can wait for the main thread.
    host: Option<String>,
    bounds: Option<Bounds>,
    look: Look,
    /// Where to go once it can. Only the last wish counts.
    wanted: Option<Value>,
}

#[derive(Default)]
pub struct View {
    /// Held by what makes, moves or ends the page. Page callbacks never take it.
    gate: Mutex<()>,
    inner: Mutex<Inner>,
    /// Counts the pages loaded, so that a watcher of an earlier one stops.
    life: AtomicU64,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn page(app: &AppHandle) -> Option<Webview> {
    app.get_webview(VIEW)
}

/// The window that Build is in, which may be one of its own.
pub(super) fn host(app: &AppHandle) -> Option<String> {
    lock(&app.try_state::<View>()?.inner).host.clone()
}

/// Tells the interface around the page.
pub(super) fn tell_host(app: &AppHandle, event: &'static str, what: serde_json::Value) {
    let host = host(app).unwrap_or_else(|| MAIN_WINDOW.into());
    crate::windowing::tell_window(app, &host, event, what);
}

fn inside(url: &Url, origin: &str) -> bool {
    url.as_str() == "about:blank" || url.origin().ascii_serialization() == origin
}

/// What the page can ask of Nagi, as addresses of its own that nothing answers: another mode, and
/// a page that a conversation made (`page.rs`).
fn mode_in(url: &Url) -> Option<&'static str> {
    match url.path() {
        "/nagi/mode/browse" => Some("browse"),
        "/nagi/mode/research" => Some("research"),
        _ => None,
    }
}

/// A mode that was taken off the switch there. The pointer still holds it.
fn lifted_in(url: &Url) -> Option<&'static str> {
    match url.path() {
        "/nagi/lift/browse" => Some("browse"),
        "/nagi/lift/research" => Some("research"),
        "/nagi/lift/build" => Some("build"),
        _ => None,
    }
}

/// What asked for a window of its own. Pages of Build open in Build.
pub(super) fn window_wanted(app: &AppHandle, url: &Url) {
    let origin = app.state::<Server>().live().map(|live| live.origin());
    if !origin.is_some_and(|origin| inside(url, &origin)) {
        return link(app, url);
    }
    if let Some(mode) = mode_in(url) {
        let _ = app.emit_to(UI_WEBVIEW, "t3:mode", json!({ "mode": mode }));
    } else if let Some(mode) = lifted_in(url) {
        let _ = app.emit_to(UI_WEBVIEW, "t3:lift", json!({ "mode": mode }));
    } else if let Some((thread, path)) = pages::asked(url) {
        let _ = app.emit_to(
            UI_WEBVIEW,
            "t3:page",
            json!({ "threadId": thread, "path": path }),
        );
    } else if let Some(w) = page(app) {
        let at = json!(&url[url::Position::BeforePath..]);
        let _ = w.eval(format!("window.__nagi?.at({at})"));
    }
}

/// A link out of Build. Only the web goes to a tab, never a file or another program.
fn link(app: &AppHandle, url: &Url) {
    if web_url(url.as_str()).is_ok() {
        let _ = app.emit_to(UI_WEBVIEW, "t3:link", json!({ "url": url.as_str() }));
    }
}

fn address(live: &Live) -> Result<Url> {
    format!("{}/#token={}", live.origin(), live.token)
        .parse()
        .map_err(|_| AppError::Internal("Build has no address.".into()))
}

/// Runs in the page before its own scripts, so its first picture has Nagi's look.
fn first_look(look: &Look) -> String {
    format!(
        "if (location.hostname === '127.0.0.1') window.__nagiLook = {};",
        json!(look)
    )
}

fn create(app: &AppHandle, live: &Live) -> Result<Webview> {
    let look = look(app);
    let main = app
        .get_window(MAIN_WINDOW)
        .ok_or_else(|| AppError::NotFound("Nagi's window is gone.".into()))?;
    let (nav, popup) = (app.clone(), app.clone());
    let origin_of = |app: &AppHandle| app.state::<Server>().live().map(|l| l.origin());
    let first = address(live)?;
    let mut builder = WebviewBuilder::new(VIEW, engine::first(&first))
        .data_directory(engine::profile(&app.state::<Store>().1, "build-view"))
        .focused(false)
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        // The page takes files that are dropped on it.
        .disable_drag_drop_handler()
        .initialization_script(first_look(&look))
        .on_navigation(move |url| {
            let own = origin_of(&nav).is_some_and(|origin| inside(url, &origin));
            if !own {
                link(&nav, url);
            }
            own
        })
        .on_new_window(move |url, _| {
            window_wanted(&popup, &url);
            NewWindowResponse::Deny
        });
    if let Some(args) = browser::pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let w = engine::add_child(
        &main,
        native::prepare(builder, app),
        LogicalPosition::new(-100., -100.),
        LogicalSize::new(1., 1.),
    )?;
    let ready = w
        .hide()
        .map_err(AppError::from)
        .and_then(|()| native::install(&w, app))
        .and_then(|()| match engine::CHROMIUM {
            true => Ok(()),
            false => Ok(w.navigate(first)?),
        });
    if let Err(e) = ready {
        let _ = w.close();
        return Err(e);
    }
    arrive(app);
    Ok(w)
}

/// True once the page takes Nagi's calls and has something to look at.
const HAS_ARRIVED: &str =
    "!!window.__nagi && !!document.body && document.body.innerText.trim().length > 0";

/// Puts the page on screen as soon as it has drawn. One that takes too long says so, and what it was
/// asked for stays until it is there.
fn arrive(app: &AppHandle) {
    let life = app.state::<View>().life.fetch_add(1, Ordering::Relaxed) + 1;
    lock(&app.state::<View>().inner).ready = false;
    let _ = app.emit("t3:view", json!({ "ready": false }));
    let app = app.clone();
    let end = Instant::now() + ARRIVE_WITHIN;
    std::thread::spawn(move || {
        let state = app.state::<View>();
        let mut said = false;
        loop {
            if state.life.load(Ordering::Relaxed) != life {
                return;
            }
            let Some(w) = page(&app) else { return };
            let limit = Duration::from_millis(1500);
            let drawn =
                browser::script_with_limit(&w, HAS_ARRIVED, limit, 16).is_ok_and(|v| v == true);
            if drawn {
                break;
            }
            let late = Instant::now() >= end;
            if late && !said {
                said = true;
                let _ = app.emit("t3:view", json!({ "ready": false, "late": true }));
            }
            std::thread::sleep(Duration::from_millis(if late { 500 } else { 60 }));
        }
        let _gate = lock(&state.gate);
        lock(&state.inner).ready = true;
        // What changed while it was loading.
        put_on(&app);
        follow_wish(&app);
        if let (Some(w), Some(bounds)) = (page(&app), lock(&state.inner).bounds) {
            if let Ok(rect) = bounds.rect() {
                let _ = w.set_bounds(rect);
            }
        }
        if lock(&state.inner).shown {
            frame::fit_corners(&app, VIEW);
        }
        let _ = app.emit("t3:view", json!({ "ready": true }));
    });
}

/// For the page, which knows its projects by its own ids.
fn look(app: &AppHandle) -> Look {
    let mut look = lock(&app.state::<View>().inner).look.clone();
    look.aside = server::projects_of(app, &look.aside);
    look.left = server::projects_left(app);
    look.usual = look
        .usual
        .map(|name| super::assistants::agent_named(&name).to_owned());
    look
}

/// Which projects stand aside is said in the page's own ids, and those are new.
pub fn pairs_changed(app: &AppHandle) {
    if lock(&app.state::<View>().inner).ready {
        put_on(app);
    }
}

fn put_on(app: &AppHandle) {
    let look = look(app);
    if let Some(w) = page(app) {
        let _ = w.eval(format!("window.__nagi?.look({})", json!(look)));
    }
}

fn follow_wish(app: &AppHandle) {
    let wish = lock(&app.state::<View>().inner).wanted.take();
    if let (Some(wish), Some(w)) = (wish, page(app)) {
        let _ = w.eval(format!("window.__nagi?.go({wish})"));
    }
}

/// Whether the page has drawn, for a window that comes to it later.
pub fn is_ready(app: &AppHandle) -> bool {
    lock(&app.state::<View>().inner).ready
}

/// The server answers under a new secret. A page that is open signs in again and stays where it
/// was, since its address keeps the place.
pub fn server_started(app: &AppHandle, live: &Live) {
    let Some(w) = page(app) else { return };
    let here = w.url().ok().map(|url| url.path().to_owned());
    if let Ok(mut url) = address(live) {
        url.set_path(here.as_deref().unwrap_or("/"));
        // Only a changed fragment would load nothing.
        url.set_query(Some("again"));
        let _ = w.navigate(url);
        arrive(app);
    }
}

fn placed(bounds: Bounds, ready: bool) -> Result<Rect> {
    if ready {
        return bounds.rect();
    }
    Bounds {
        x: bounds.x + OUT_OF_SIGHT,
        ..bounds
    }
    .rect()
}

/// Says whether the page has drawn.
pub fn show(app: &AppHandle, window: &tauri::Window, bounds: Bounds, under: bool) -> Result<bool> {
    bounds.rect()?;
    let state = app.state::<View>();
    let _gate = lock(&state.gate);
    let Some(live) = app.state::<Server>().live() else {
        return Ok(false);
    };
    let w = match page(app) {
        Some(w) => w,
        None => create(app, &live)?,
    };
    let ready = {
        let mut inner = lock(&state.inner);
        inner.shown = true;
        inner.bounds = Some(bounds);
        inner.ready
    };
    native::save_memory(&w, false);
    // Build may have been given a window of its own, or come back from it.
    if w.window().label() != window.label() {
        crate::apps::move_to(app, &w, window)?;
    }
    lock(&state.inner).host = Some(window.label().to_owned());
    w.set_bounds(placed(bounds, ready)?)?;
    if under {
        frame::slide_under(app.clone(), VIEW.into(), true);
    } else {
        frame::fit_corners(app, VIEW);
    }
    w.show()?;
    Ok(ready)
}

pub fn place(app: &AppHandle, bounds: Bounds) -> Result<()> {
    bounds.rect()?;
    let state = app.state::<View>();
    let _gate = lock(&state.gate);
    let (shown, ready) = {
        let mut inner = lock(&state.inner);
        inner.bounds = Some(bounds);
        (inner.shown, inner.ready)
    };
    if let (true, Some(w)) = (shown, page(app)) {
        w.set_bounds(placed(bounds, ready)?)?;
        frame::fit_corners(app, VIEW);
    }
    Ok(())
}

/// Off the screen. The page stays, with whatever was typed into it, and its agents go on.
/// Asked by the window that had it, which may come after another one has taken it.
pub fn hide_in(app: &AppHandle, window: &tauri::Window) -> Result<()> {
    match page(app) {
        Some(w) if w.window().label() != window.label() => Ok(()),
        _ => hide(app),
    }
}

fn hide(app: &AppHandle) -> Result<()> {
    let state = app.state::<View>();
    let _gate = lock(&state.gate);
    lock(&state.inner).shown = false;
    if let Some(w) = page(app) {
        w.hide()?;
        frame::drop_corners(app, VIEW);
        native::save_memory(&w, true);
    }
    Ok(())
}

/// For when the interface itself has gone and cannot ask.
pub fn hide_now(app: &AppHandle) {
    let _ = hide(app);
}

pub fn toggle_sidebar(app: &AppHandle) {
    if let Some(w) = page(app) {
        let _ = w.eval("window.__nagi?.sidebar()");
    }
}

/// The pointer is at the edge of the window beside the page, where the page cannot hear it. With
/// `now` the list is there or gone at once, as the sidebar was in the mode before.
pub fn peek(app: &AppHandle, out: bool, now: bool) {
    if let Some(w) = page(app) {
        let _ = w.eval(format!("window.__nagi?.peek?.({out}, {now})"));
    }
}

pub fn snapshot(app: &AppHandle) -> Result<Option<String>> {
    let ready = lock(&app.state::<View>().inner).ready;
    match page(app) {
        Some(w) if ready => browser::snapshot(&w),
        _ => Ok(None),
    }
}

/// A smaller picture, for while the page comes back.
pub fn keepsake(app: &AppHandle) -> Result<Option<String>> {
    let ready = lock(&app.state::<View>().inner).ready;
    match page(app) {
        Some(w) if ready => browser::snapshot(&w),
        _ => Ok(None),
    }
}

pub fn reload(app: &AppHandle) -> Result<()> {
    let live = server::reach(app)?;
    server_started(app, &live);
    Ok(())
}

pub fn focus(app: &AppHandle) -> Result<()> {
    let shown = lock(&app.state::<View>().inner).shown;
    if let (true, Some(w)) = (shown, page(app)) {
        w.set_focus()?;
    }
    Ok(())
}

pub fn wear(app: &AppHandle, look: Look) {
    let state = app.state::<View>();
    {
        let mut inner = lock(&state.inner);
        if inner.look == look {
            return;
        }
        inner.look = look;
    }
    if lock(&state.inner).ready {
        put_on(app);
    }
}

pub fn go(app: &AppHandle, to: &Value) {
    let state = app.state::<View>();
    let ready = {
        let mut inner = lock(&state.inner);
        inner.wanted = Some(to.clone());
        inner.ready
    };
    if ready {
        follow_wish(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_servers_own_address_is_inside() {
        let own = "http://127.0.0.1:4100";
        let inside = |url: &str| inside(&url.parse().unwrap(), own);
        let url = |path: &str| format!("{own}{path}").parse::<Url>().unwrap();
        assert!(inside("http://127.0.0.1:4100/settings"));
        assert!(inside("about:blank"));
        assert_eq!(mode_in(&url("/nagi/mode/browse")), Some("browse"));
        assert_eq!(mode_in(&url("/nagi/mode/build")), None);
        assert_eq!(lifted_in(&url("/nagi/lift/build")), Some("build"));
        assert_eq!(lifted_in(&url("/nagi/lift/settings")), None);
        for other in [
            "http://127.0.0.1:4101/",
            "https://127.0.0.1:4100/",
            "http://localhost:4100/",
            "http://127.0.0.1.example.com:4100/",
            "file:///C:/Windows/win.ini",
        ] {
            assert!(!inside(other), "{other}");
        }
    }

    #[test]
    fn a_look_cannot_carry_a_script() {
        let look = Look {
            dark: true,
            tokens: [("accent".into(), "\"; alert(1); //</script>".into())].into(),
            modes: Vec::new(),
            aside: Vec::new(),
            left: Vec::new(),
            usual: None,
            waits: None,
            side: None,
            hides: false,
            flush: None,
            scale: None,
            still: false,
            model: None,
        };
        let script = first_look(&look);
        assert!(script.contains(r#"\"; alert(1)"#), "{script}");
    }
}
