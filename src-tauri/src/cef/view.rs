//! Asking a page something, on Chromium's own thread and through the browser's side of
//! DevTools. The page never sees the questions, and no port is opened for them.
use crate::error::{AppError, Result};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::Webview;
use tauri_runtime_cef::{
    allocate_devtools_message_id,
    cef::{
        browser_view_get_for_browser, parse_json, write_json, Browser, CefString, ImplBrowser,
        ImplBrowserHost, ImplFrame, ImplPreferenceManager, ImplView, JsonParserOptions,
        JsonWriterOptions,
    },
    page_out, WebviewCefExt,
};

type Then = Box<dyn FnOnce(Option<&[u8]>)>;

thread_local! {
    /// Questions that wait for their answer, and the browser each was put to.
    static WAITING: RefCell<HashMap<i32, (i32, Then)>> = RefCell::new(HashMap::new());
}

fn failed() -> AppError {
    AppError::Unavailable("The page did not respond.".into())
}

/// Does something with the page on Chromium's thread, and waits until it is done.
pub(crate) fn run<T: Send + 'static>(
    w: &Webview,
    f: impl FnOnce(&Browser) -> T + Send + 'static,
) -> Result<T> {
    let (tx, rx) = mpsc::channel();
    w.with_cef_webview(move |view| {
        let _ = tx.send(f(&view.browser()));
    })?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| failed())
}

/// Puts a question to a page, or to one of its frames that DevTools gave a `session`. The
/// answer comes on this same thread, whole and unread. None when it failed or never came.
pub(crate) fn ask(
    browser: &Browser,
    session: &str,
    method: &str,
    params: Value,
    then: impl FnOnce(Option<&[u8]>) + 'static,
) {
    let Ok(id) = allocate_devtools_message_id() else {
        return then(None);
    };
    let mut message = json!({ "id": id, "method": method, "params": params });
    if !session.is_empty() {
        message["sessionId"] = session.into();
    }
    let from = browser.identifier();
    WAITING.with_borrow_mut(|all| all.insert(id, (from, Box::new(then))));
    let sent = browser
        .host()
        .is_some_and(|host| host.send_dev_tools_message(Some(message.to_string().as_bytes())) != 0);
    if !sent {
        answer(id, None);
    }
}

/// Asks for something whose answer changes nothing.
pub(crate) fn tell(browser: &Browser, session: &str, method: &str, params: Value) {
    ask(browser, session, method, params, |_| {});
}

fn answer(id: i32, raw: Option<&[u8]>) {
    // Taken out first: an answer may ask the next question.
    let waiting = WAITING.with_borrow_mut(|all| all.remove(&id));
    if let Some((_, then)) = waiting {
        then(raw);
    }
}

/// Hands an answer to whoever waits for it. False when the message is something else.
pub(super) fn answered(message: &[u8]) -> bool {
    let Some(rest) = message.strip_prefix(b"{\"id\":") else {
        return false;
    };
    let digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
    let id = std::str::from_utf8(&rest[..digits]).ok();
    if let Some(id) = id.and_then(|id| id.parse().ok()) {
        let good = rest[digits..].starts_with(b",\"result\":");
        answer(id, good.then_some(message));
    }
    true
}

/// Lets go of everything a browser that has gone will never answer.
pub(super) fn forget(browser: i32) {
    let gone: Vec<i32> = WAITING.with_borrow(|all| {
        let of = all.iter().filter(|(_, (from, _))| *from == browser);
        of.map(|(id, _)| *id).collect()
    });
    for id in gone {
        answer(id, None);
    }
}

/// What an answer says.
pub(crate) fn read(raw: Option<&[u8]>) -> Option<Value> {
    let mut whole: Value = serde_json::from_slice(raw?).ok()?;
    Some(whole["result"].take())
}

/// Asks and waits. Never on Chromium's own thread, which would have to answer.
pub(crate) fn call(
    w: &Webview,
    method: &str,
    params: &Value,
    deadline: Instant,
    max_bytes: usize,
) -> Result<Value> {
    let (method, params) = (method.to_owned(), params.clone());
    let (tx, rx) = mpsc::channel();
    run(w, move |browser| {
        ask(browser, "", &method, params, move |raw| {
            let fits = raw.filter(|raw| raw.len() <= max_bytes + 64);
            let _ = tx.send(fits.map(<[u8]>::to_vec));
        });
    })?;
    let raw = rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| failed())?;
    read(raw.as_deref()).ok_or_else(failed)
}

/// Runs a script in the page itself.
pub(crate) fn script(browser: &Browser, js: &str) {
    if let Some(frame) = browser.main_frame() {
        frame.execute_java_script(Some(&CefString::from(js)), None, 0);
    }
}

/// Sites count on white where they paint nothing. Chromium leaves a page here see-through, and
/// beneath it is the colour of Chrome's own dark theme, which each change of theme brings back.
pub(crate) fn whiten(browser: &Browser) {
    const WHITE: u32 = 0xffff_ffff;
    if let Some(view) = browser_view_get_for_browser(Some(&mut browser.clone())) {
        view.set_background_color(WHITE);
        if let Some(window) = view.window() {
            window.set_background_color(WHITE);
        }
    }
}

pub(crate) fn mute(browser: &Browser, muted: bool) {
    if let Some(host) = browser.host() {
        host.set_audio_muted(i32::from(muted));
    }
}

/// The page lifecycle's own frozen state: timers, scripts and loading stop.
pub(crate) fn freeze(browser: &Browser, frozen: bool, then: impl FnOnce(bool) + 'static) {
    let state = if frozen { "frozen" } else { "active" };
    let params = json!({ "state": state });
    ask(browser, "", "Page.setWebLifecycleState", params, |raw| {
        then(raw.is_some())
    });
}

/// Gives back what a page that nobody looks at does not need.
pub(crate) fn use_less(browser: &Browser) {
    let again = browser.clone();
    let method = "HeapProfiler.collectGarbage";
    ask(browser, "", method, json!({}), move |_| page_out(&again));
}

/// A picture of the page as it is now, as an address.
pub(crate) fn picture(
    browser: &Browser,
    format: &'static str,
    then: impl FnOnce(Option<String>) + 'static,
) {
    let params = json!({ "format": format });
    ask(browser, "", "Page.captureScreenshot", params, move |raw| {
        let answer = read(raw.filter(|raw| raw.len() <= 43 * 1024 * 1024));
        let data = answer.as_ref().and_then(|a| a["data"].as_str());
        then(data.map(|data| format!("data:image/{format};base64,{data}")));
    });
}

/// What Chromium's own settings say, by the names it keeps them under.
pub(crate) fn preference(browser: &Browser, name: &str) -> Option<Value> {
    let context = browser.host()?.request_context()?;
    let mut value = context.preference(Some(&CefString::from(name)))?;
    let text = write_json(Some(&mut value), JsonWriterOptions::default());
    serde_json::from_str(&CefString::from(&text).to_string()).ok()
}

/// Changes one of them for every page. False when Chromium does not take it.
pub(crate) fn prefer(browser: &Browser, name: &str, value: Value) -> bool {
    let Some(context) = browser.host().and_then(|host| host.request_context()) else {
        return false;
    };
    let text = CefString::from(value.to_string().as_str());
    let mut value = parse_json(Some(&text), JsonParserOptions::default());
    let name = CefString::from(name);
    // Without somewhere to write what is wrong, nothing is set at all.
    let mut wrong = CefString::from("");
    context.set_preference(Some(&name), value.as_mut(), Some(&mut wrong)) != 0
}
