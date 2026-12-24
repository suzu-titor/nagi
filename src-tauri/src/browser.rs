mod native;
mod tabs;
use crate::{
    error::{AppError, Result},
    store::{now_ms, Store},
    MAIN_WINDOW, UI_WEBVIEW,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
pub use tabs::*;
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, State, Webview, WebviewUrl,
};
use url::Url;

fn missing() -> AppError {
    AppError::NotFound("This tab is no longer available.".into())
}
fn failed() -> AppError {
    AppError::Unavailable("The page did not respond.".into())
}
pub(crate) fn web_url(raw: &str) -> Result<Url> {
    let bad = || AppError::Invalid("Enter an HTTP or HTTPS address.".into());
    if raw.len() > 32768 {
        return Err(bad());
    }
    let url = Url::parse(raw).map_err(|_| bad())?;
    let host = url.host_str().ok_or_else(bad)?.trim_end_matches('.');
    let internal = matches!(
        host,
        "tauri.localhost" | "ipc.localhost" | "asset.localhost"
    ) || host.ends_with(".tauri.localhost")
        || host.ends_with(".ipc.localhost")
        || host.ends_with(".asset.localhost");
    let loopback = host == "localhost"
        || host.ends_with(".localhost")
        || match url.host() {
            Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
            Some(url::Host::Ipv6(ip)) => {
                ip.is_loopback()
                    || ip.is_unspecified()
                    || ip
                        .to_ipv4_mapped()
                        .is_some_and(|v| v.is_loopback() || v.is_unspecified())
            }
            _ => false,
        };
    if !matches!(url.scheme(), "http" | "https")
        || internal
        || (url.port() == Some(5317) && loopback)
    {
        return Err(bad());
    }
    Ok(url)
}
#[derive(Deserialize, Clone, Copy)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
impl Bounds {
    fn rect(self) -> Result<Rect> {
        if ![self.x, self.y, self.width, self.height]
            .into_iter()
            .all(|v| (0.0..=65536.0).contains(&v))
            || self.width < 1.0
            || self.height < 1.0
        {
            return Err(AppError::Invalid("Invalid page bounds.".into()));
        }
        Ok(Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width, self.height).into(),
        })
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Runtime {
    id: String,
    url: String,
    title: String,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
    live: bool,
    audible: bool,
    error: Option<Value>,
    #[serde(skip)]
    hidden: Option<Instant>,
    #[serde(skip)]
    restore: f64,
}
impl Runtime {
    fn new(t: &Tab) -> Self {
        Self {
            id: t.id.clone(),
            url: t.url.clone(),
            title: t.title.clone(),
            loading: true,
            can_go_back: false,
            can_go_forward: false,
            live: true,
            audible: false,
            error: None,
            hidden: None,
            restore: t.scroll_y,
        }
    }
}
/// Only worker commands take the gate. UI callbacks never wait on a command
/// that may itself be waiting for the WebView2 message pump.
#[derive(Default)]
pub struct Browser {
    active: Mutex<Option<String>>,
    pages: Mutex<HashMap<String, Runtime>>,
    dark: AtomicBool,
}
impl Browser {
    fn gate(&self) -> MutexGuard<'_, Option<String>> {
        self.active.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn pages(&self) -> MutexGuard<'_, HashMap<String, Runtime>> {
        self.pages.lock().unwrap_or_else(|e| e.into_inner())
    }
}
/// Tells pages which theme Nagi uses, as sites with their own dark style expect.
pub fn set_dark(app: &AppHandle, dark: bool) {
    app.state::<Browser>().dark.store(dark, Ordering::Relaxed);
    // Every page shares one profile, so telling any one of them is enough.
    let page = app
        .webviews()
        .into_values()
        .find(|w| w.label().starts_with("tab-"));
    if let Some(w) = page {
        let _ = native::set_dark(&w, dark);
    }
}
fn update(app: &AppHandle, id: &str, f: impl FnOnce(&mut Runtime)) {
    let state = app.state::<Browser>();
    let (snapshot, changed) = {
        let mut pages = state.pages();
        let Some(page) = pages.get_mut(id) else {
            return;
        };
        let old = (page.url.clone(), page.title.clone());
        f(page);
        (page.clone(), old.0 != page.url || old.1 != page.title)
    };
    if changed {
        let _=app.state::<Store>().conn().execute("UPDATE tabs SET url=?1,title=?2,scroll_y=CASE WHEN url=?1 THEN scroll_y ELSE 0 END WHERE id=?3 AND closed_at IS NULL",rusqlite::params![snapshot.url,snapshot.title,id]);
    }
    let _ = app.emit_to(UI_WEBVIEW, "browser:tab", snapshot);
}
fn view(app: &AppHandle, id: &str) -> Result<Webview> {
    app.get_webview(&format!("tab-{id}")).ok_or_else(missing)
}
fn destroy(app: &AppHandle, id: &str) -> Result<()> {
    app.state::<Browser>().pages().remove(id);
    if let Ok(w) = view(app, id) {
        w.hide()?;
        w.close()?
    }
    Ok(())
}
fn script(w: &Webview, js: &str) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    w.eval_with_callback(js, move |raw| {
        let _ = tx.send(raw);
    })?;
    let raw = rx
        .recv_timeout(Duration::from_millis(1200))
        .map_err(|_| failed())?;
    if raw.len() > 512000 {
        return Err(failed());
    }
    Ok(serde_json::from_str(&raw)?)
}
fn save_scroll(app: &AppHandle, id: &str) {
    if let Ok(w) = view(app, id) {
        let app = app.clone();
        let id = id.to_owned();
        let _ = w.eval_with_callback("window.scrollY", move |s| {
            if let Ok(y) = serde_json::from_str::<f64>(&s) {
                let _ = app.state::<Store>().conn().execute(
                    "UPDATE tabs SET scroll_y=?1 WHERE id=?2 AND scroll_y<>?1",
                    rusqlite::params![y.clamp(0., 1e9), id],
                );
            }
        });
    }
}
fn hide(app: &AppHandle, id: &str) -> Result<()> {
    if let Ok(w) = view(app, id) {
        w.hide()?;
        if let Some(page) = app.state::<Browser>().pages().get_mut(id) {
            page.hidden.get_or_insert_with(Instant::now);
        }
        save_scroll(app, id);
    }
    Ok(())
}
pub(crate) fn activate(app: &AppHandle, next: Option<String>) -> Result<()> {
    let b = app.state::<Browser>();
    let mut gate = b.gate();
    let ids: Vec<_> = b.pages().keys().cloned().collect();
    for id in ids {
        hide(app, &id)?
    }
    *gate = next;
    Ok(())
}
pub(crate) fn forget(app: &AppHandle, workspace: &str) -> Result<()> {
    let b = app.state::<Browser>();
    let mut gate = b.gate();
    if gate.as_deref() == Some(workspace) {
        *gate = None
    }
    let ids: Vec<_> = b.pages().keys().cloned().collect();
    for id in ids {
        if tab(&app.state::<Store>(), &id).is_ok_and(|t| t.workspace_id == workspace) {
            destroy(app, &id)?
        }
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_hide_all(app: AppHandle) -> Result<()> {
    activate(&app, None)
}
#[tauri::command(async)]
pub fn browser_hide(app: AppHandle, id: String) -> Result<()> {
    let b = app.state::<Browser>();
    let _gate = b.gate();
    hide(&app, &id)
}
#[tauri::command(async)]
pub fn browser_set_bounds(app: AppHandle, id: String, bounds: Bounds) -> Result<()> {
    let b = app.state::<Browser>();
    let _gate = b.gate();
    if b.pages().get(&id).is_some_and(|p| p.hidden.is_none()) {
        view(&app, &id)?.set_bounds(bounds.rect()?)?
    }
    Ok(())
}
// The Tauri globals are non-configurable. Security is enforced natively by
// the UI-only capability and command guard, with WebMessage disabled as well.
// These page observations are advisory and cannot trigger a privileged action.
const PAGE_INIT: &str = r#"(() => {
  let edited = false;
  const markEdited = () => { edited = true };
  addEventListener('input', markEdited, true);
  addEventListener('change', markEdited, true);
  const tracks = new Set();
  Object.defineProperty(window, '__nagiIdle', { get() {
    return !edited && !document.querySelector('iframe') &&
      ![...tracks].some(t => t.readyState === 'live') &&
      ![...document.querySelectorAll('video,audio')].some(e => e.srcObject?.active);
  }});
  for (const method of ['getUserMedia', 'getDisplayMedia']) {
    const devices = navigator.mediaDevices;
    if (!devices?.[method]) continue;
    const request = devices[method].bind(devices);
    devices[method] = async (...args) => {
      const stream = await request(...args);
      for (const t of stream.getTracks()) tracks.add(t);
      return stream;
    };
  }
})()"#;

fn create(app: &AppHandle, t: &Tab) -> Result<Webview> {
    let url = web_url(&t.url)?;
    let id = t.id.clone();
    let handle = app.clone();

    let builder = WebviewBuilder::new(
        format!("tab-{id}"),
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .data_directory(app.state::<Store>().1.join("pages"))
    .focused(false)
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .on_navigation(|u| web_url(u.as_str()).is_ok())
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .initialization_script(PAGE_INIT)
    .on_document_title_changed(move |_, title| {
        update(&handle, &id, |p| {
            p.title = title.chars().take(512).collect()
        })
    });
    let w = app.get_window(MAIN_WINDOW).ok_or_else(missing)?.add_child(
        builder,
        LogicalPosition::new(-100., -100.),
        LogicalSize::new(1., 1.),
    )?;
    w.hide()?;
    app.state::<Browser>()
        .pages()
        .insert(t.id.clone(), Runtime::new(t));
    if let Err(e) =
        native::install(&w, app.clone(), t.id.clone()).and_then(|_| Ok(w.navigate(url)?))
    {
        let _ = destroy(app, &t.id);
        return Err(e);
    }
    Ok(w)
}
#[tauri::command(async)]
pub fn browser_show(app: AppHandle, id: String, bounds: Bounds) -> Result<()> {
    let rect = bounds.rect()?;
    let b = app.state::<Browser>();
    let gate = b.gate();
    let store = app.state::<Store>();
    let t = tab(&store, &id)?;
    if gate.as_deref() != Some(&t.workspace_id) {
        return Err(missing());
    }
    let w = match view(&app, &id) {
        Ok(w) => w,
        Err(_) => create(&app, &t)?,
    };
    native::action(&w, native::Action::Resume)?;
    w.set_bounds(rect)?;
    w.show()?;
    update(&app, &id, |p| {
        p.hidden = None;
        p.live = true
    });
    store.conn().execute(
        "UPDATE tabs SET last_active_at=? WHERE id=?",
        rusqlite::params![now_ms(), id],
    )?;
    Ok(())
}
#[tauri::command(async)]
pub fn browser_navigate(app: AppHandle, id: String, url: String) -> Result<()> {
    let url = web_url(&url)?;
    let b = app.state::<Browser>();
    let gate = b.gate();
    let store = app.state::<Store>();
    let t = tab(&store, &id)?;
    if gate.as_deref() != Some(&t.workspace_id) {
        return Err(missing());
    }
    if let Ok(w) = view(&app, &id) {
        native::action(&w, native::Action::Resume)?;
        w.navigate(url)?
    } else {
        store.conn().execute(
            "UPDATE tabs SET url=?,title='',scroll_y=0 WHERE id=?",
            [url.as_str(), &id],
        )?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_back(app: AppHandle, id: String) -> Result<()> {
    native::action(&view(&app, &id)?, native::Action::Back)
}
#[tauri::command(async)]
pub fn browser_forward(app: AppHandle, id: String) -> Result<()> {
    native::action(&view(&app, &id)?, native::Action::Forward)
}
#[tauri::command(async)]
pub fn browser_stop(app: AppHandle, id: String) -> Result<()> {
    native::action(&view(&app, &id)?, native::Action::Stop)
}
#[tauri::command(async)]
pub fn browser_reload(app: AppHandle, id: String) -> Result<()> {
    view(&app, &id)?.reload()?;
    Ok(())
}
#[tauri::command(async)]
pub fn browser_focus(app: AppHandle, id: String) -> Result<()> {
    if app
        .state::<Browser>()
        .pages()
        .get(&id)
        .is_some_and(|p| p.hidden.is_none())
    {
        view(&app, &id)?.set_focus()?
    }
    Ok(())
}
#[tauri::command(async)]
pub fn browser_focus_ui(app: AppHandle) -> Result<()> {
    app.get_webview(UI_WEBVIEW)
        .ok_or_else(missing)?
        .set_focus()?;
    Ok(())
}
#[tauri::command(async)]
pub fn browser_snapshot(app: AppHandle, id: String) -> Result<Option<String>> {
    native::snapshot(&view(&app, &id)?)
}
#[tauri::command(async)]
pub fn browser_capture_selection(app: AppHandle, id: String) -> Result<Option<Value>> {
    let w = view(&app, &id)?;
    let url = w.url()?;
    let v = script(
        &w,
        r#"(() => {
        const s = window.getSelection()?.toString();
        if (typeof s !== 'string') return null;
        // Leave room for 20,001 surrogate pairs. Avoid cutting a pair in half.
        const end = 40002;
        const cut = s.charCodeAt(end - 1);
        return s.slice(0, cut >= 0xd800 && cut <= 0xdbff ? end - 1 : end);
    })()"#,
    )?;
    let Some(s) = v.as_str().filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    if w.url()? != url {
        return Ok(None);
    }
    let title = app
        .state::<Browser>()
        .pages()
        .get(&id)
        .ok_or_else(missing)?
        .title
        .clone();
    let mut chars = s.chars();
    let text: String = chars.by_ref().take(20000).collect();
    Ok(Some(
        json!({"tabId":id,"text":text,"truncated":chars.next().is_some(),"source":{"url":crate::notes::clean_source_url(url.as_str())?,"title":title,"capturedAt":now_ms()}}),
    ))
}
fn suspend_policy(minutes: u64, env_seconds: Option<&str>) -> (Duration, Option<Duration>) {
    if let Some(secs) = env_seconds
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&s| (1..=86_400).contains(&s))
    {
        return (
            Duration::from_secs(secs.min(2)),
            Some(Duration::from_secs(secs)),
        );
    }
    let threshold = (minutes > 0).then(|| Duration::from_secs(minutes.saturating_mul(60)));
    (Duration::from_secs(15), threshold)
}

pub fn start(app: AppHandle) {
    tabs::forget_previews(&app.state::<Store>());
    let env_seconds = std::env::var("NAGI_SUSPEND_AFTER_SECONDS").ok();
    let (poll, _) = suspend_policy(0, env_seconds.as_deref());
    std::thread::spawn(move || loop {
        std::thread::sleep(poll);
        let b = app.state::<Browser>();
        let pages: Vec<_> = b.pages().values().filter(|p| p.live).cloned().collect();
        if pages.is_empty() {
            continue;
        }
        let Ok(settings) = crate::workspace::preferences(&app.state::<Store>()) else {
            continue;
        };
        let minutes = settings["suspendAfterMinutes"].as_u64().unwrap_or(0);
        let (_, threshold) = suspend_policy(minutes, env_seconds.as_deref());
        for page in pages {
            let id = page.id;
            if page.hidden.is_none() {
                save_scroll(&app, &id);
                continue;
            }
            let Some(limit) = threshold else {
                continue;
            };
            if page.hidden.is_none_or(|t| t.elapsed() < limit) || page.loading || page.audible {
                continue;
            }
            let Ok(w) = view(&app, &id) else { continue };
            if script(&w, "window.__nagiIdle === true").ok() != Some(json!(true)) {
                continue;
            }
            let _gate = b.gate();
            if b.pages()
                .get(&id)
                .is_some_and(|p| p.hidden == page.hidden && !p.loading && !p.audible)
            {
                let _ = native::suspend(&w, app.clone(), id);
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy() {
        for s in [
            "file:///C:/",
            "javascript:1",
            "data:text/html,x",
            "mailto:x",
            "tauri://localhost",
            "http://tauri.localhost./",
            "http://sub.tauri.localhost/",
            "https://ipc.localhost",
            "https://a.ipc.localhost/",
            "http://a.asset.localhost/",
            "http://localhost:5317",
            "http://sub.localhost:5317/",
            "http://127.0.0.1:5317",
            "http://127.0.0.2:5317/",
            "http://0.0.0.0:5317/",
            "http://[::1]:5317/",
            "http://[::ffff:127.0.0.1]:5317/",
            "nagi:newtab",
        ] {
            assert!(web_url(s).is_err(), "{s}")
        }
        for s in ["https://example.invalid", "http://127.0.0.1:8080/"] {
            assert!(web_url(s).is_ok())
        }
    }

    #[test]
    fn suspend_policy_env_override_is_bounded() {
        assert_eq!(
            suspend_policy(30, None),
            (Duration::from_secs(15), Some(Duration::from_secs(1800)))
        );
        assert_eq!(suspend_policy(0, None), (Duration::from_secs(15), None));
        assert_eq!(
            suspend_policy(30, Some("10")),
            (Duration::from_secs(2), Some(Duration::from_secs(10)))
        );
        assert_eq!(
            suspend_policy(30, Some("1")),
            (Duration::from_secs(1), Some(Duration::from_secs(1)))
        );
        // Zero, negative, or out-of-range overrides are ignored.
        for bad in ["0", "-5", "abc", "999999"] {
            assert_eq!(
                suspend_policy(30, Some(bad)),
                (Duration::from_secs(15), Some(Duration::from_secs(1800))),
                "{bad}"
            );
        }
    }
}
