//! The system web view: WebKitGTK on Linux, WKWebView on macOS. Pages stay in
//! their own view; reading runs in an isolated script world named `reader`.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

pub(super) enum Action {
    Back,
    Forward,
    Stop,
    Resume,
    Peek,
    EndPeek,
}

pub(super) struct MainFrame {
    pub url: String,
    pub pdf: bool,
}

pub(super) enum Arrived {
    Yes,
    Elsewhere,
    #[allow(dead_code)]
    No,
}

fn failed_view() -> AppError {
    AppError::Unavailable("The page did not respond.".into())
}

pub(super) fn prepare_sound(w: &Webview, t: &Tab, instance: u64) -> Result<()> {
    sound::prepare(w, t, instance)
}

pub(super) fn set_sound(w: &Webview, t: &Tab, instance: u64) -> Result<bool> {
    let (tx, rx) = mpsc::channel();
    sound::set(w, &t.id, instance, (t.volume, t.muted), tx)?;
    Ok(rx.recv_timeout(Duration::from_millis(800)).unwrap_or(false))
}

pub(super) fn action(w: &Webview, action: Action) -> Result<()> {
    match action {
        Action::Back => w.eval("history.back()").map_err(|_| failed_view()),
        Action::Forward => w.eval("history.forward()").map_err(|_| failed_view()),
        Action::Stop => w.eval("window.stop()").map_err(|_| failed_view()),
        Action::Resume | Action::Peek => w.show().map_err(|_| failed_view()),
        Action::EndPeek => w.hide().map_err(|_| failed_view()),
    }
}

pub(super) fn set_zoom(w: &Webview, factor: f64) -> Result<()> {
    let factor = factor.clamp(0.25, 5.0);
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::WebViewExt;
            platform.inner().set_zoom_level(factor);
        }
        #[cfg(target_os = "macos")]
        {
            macos::set_zoom(platform.inner(), factor);
        }
    })?;
    Ok(())
}

pub(super) fn find(
    w: &Webview,
    app: &AppHandle,
    id: &str,
    text: String,
    match_case: bool,
) -> Result<()> {
    let flags = if match_case { "" } else { "i" };
    let js = format!(
        "(() => {{ const t = {}; const re = new RegExp(t.replace(/[.*+?^${{}}()|[\\]\\\\]/g, '\\\\$&'), '{}g'); const body = document.body ? document.body.innerText : ''; const count = (body.match(re) || []).length; window.find(t, {}, false, true); return {{ count, at: count ? 1 : 0 }}; }})()",
        serde_json::to_string(&text).unwrap_or_else(|_| "\"\"".into()),
        flags,
        if match_case { "true" } else { "false" }
    );
    let value = eval_page(w, &js, Duration::from_secs(2), 4096)?;
    tell_about(
        app,
        id,
        "browser:find",
        json!({
            "tabId": id,
            "count": value["count"].as_i64().unwrap_or(0),
            "at": value["at"].as_i64().unwrap_or(0),
        }),
    );
    Ok(())
}

pub(super) fn find_next(w: &Webview, back: bool) -> Result<()> {
    w.eval(format!(
        "window.find(window.getSelection()?.toString() || '', false, {back}, true)"
    ))
    .map_err(|_| failed_view())
}

pub(super) fn end_find(w: &Webview) -> Result<()> {
    w.eval("window.getSelection()?.removeAllRanges()")
        .map_err(|_| failed_view())
}

/// What the page itself answers to a script. Frames are not asked here.
pub(super) fn in_documents(
    w: &Webview,
    _id: &str,
    _instance: u64,
    js: String,
    only: Option<usize>,
    timeout: Duration,
) -> Result<Vec<(usize, String)>> {
    if only.is_some_and(|at| at != 0) {
        return Ok(Vec::new());
    }
    let said = eval_page(w, &js, timeout, 64 * 1024)?;
    Ok(vec![(0, said.to_string())])
}

/// The system decides here whether this counts as a press by the person.
pub(super) fn pressed(w: &Webview, js: &str, timeout: Duration) -> Result<()> {
    eval_page(w, js, timeout, 64 * 1024).map(drop)
}

/// Without one the page is drawn again when it comes back.
pub(crate) fn keepsake(_w: &Webview) -> Result<Option<String>> {
    Ok(None)
}

pub(super) fn set_memory_low_view(_w: &Webview, _low: bool) -> Result<()> {
    Ok(())
}

pub(crate) fn disable_ui_reputation_check(_w: &Webview) {}

pub(super) fn install_profile_host(_w: &Webview, _app: &AppHandle) -> Result<()> {
    Ok(())
}

pub(super) fn set_dark(w: &Webview, dark: bool) -> Result<()> {
    let scheme = if dark { "dark" } else { "light" };
    w.eval(format!(
        "document.documentElement.style.colorScheme='{scheme}'"
    ))
    .map_err(|_| failed_view())
}

pub(super) fn main_frame(w: &Webview, timeout: Duration) -> Result<MainFrame> {
    let url = w.url().map(|u| u.to_string()).unwrap_or_default();
    let kind = eval_page(w, "document.contentType || ''", timeout, 1024)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    Ok(MainFrame {
        pdf: kind == "application/pdf",
        url,
    })
}

pub(super) fn load_again(_w: &Webview, frame: &MainFrame, max_bytes: usize) -> Result<Vec<u8>> {
    let url = web_url(&frame.url)?;
    crate::http_unix::get_page(url.as_str(), Duration::from_secs(25), max_bytes)
}

pub(super) fn eval_isolated(
    w: &Webview,
    expression: &str,
    timeout: Duration,
    _eval_timeout_ms: u64,
    max_bytes: usize,
) -> Result<Value> {
    eval_world(w, expression, timeout, max_bytes)
}

pub(crate) fn snapshot(w: &Webview) -> Result<Option<String>> {
    let (tx, rx) = mpsc::channel();
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        linux::snapshot(platform.inner(), tx);
        #[cfg(target_os = "macos")]
        macos::snapshot(platform.inner(), tx);
    })?;
    Ok(rx
        .recv_timeout(Duration::from_millis(650))
        .ok()
        .flatten()
        .map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes))))
}

pub(super) fn suspend(
    w: &Webview,
    app: AppHandle,
    id: String,
    instance: u64,
    generation: u64,
    _save_memory: bool,
) -> Result<()> {
    let _ = w.hide();
    complete_suspend(&app, &id, instance, generation, true);
    Ok(())
}

pub(super) fn install_lookup(
    w: &Webview,
    app: &AppHandle,
    id: String,
    arrived: mpsc::Sender<Arrived>,
) -> Result<()> {
    watch(w, app, id, 0, Some(arrived), true)
}

pub(super) fn install(w: &Webview, app: AppHandle, id: String, instance: u64) -> Result<()> {
    watch(w, &app, id, instance, None, false)
}

fn watch(
    w: &Webview,
    app: &AppHandle,
    id: String,
    instance: u64,
    arrived: Option<mpsc::Sender<Arrived>>,
    lookup: bool,
) -> Result<()> {
    let handle = app.clone();
    let view = w.clone();
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        linux::watch(
            platform.inner(),
            handle,
            view,
            id,
            instance,
            arrived,
            lookup,
        );
        #[cfg(target_os = "macos")]
        macos::watch(
            platform.inner(),
            handle,
            view,
            id,
            instance,
            arrived,
            lookup,
        );
    })?;
    Ok(())
}

fn eval_page(w: &Webview, js: &str, timeout: Duration, max_bytes: usize) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    w.eval_with_callback(js, move |raw| {
        let _ = tx.send(raw);
    })?;
    let raw = rx.recv_timeout(timeout).map_err(|_| failed_view())?;
    if raw.len() > max_bytes {
        return Err(failed_view());
    }
    serde_json::from_str(&raw).or_else(|_| Ok(Value::String(raw)))
}

fn eval_world(w: &Webview, expression: &str, timeout: Duration, max_bytes: usize) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    let script = expression.to_owned();
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        linux::eval_world(platform.inner(), script, tx);
        #[cfg(target_os = "macos")]
        macos::eval_world(platform.inner(), script, tx);
    })?;
    let value = rx.recv_timeout(timeout).map_err(|_| failed_view())??;
    let raw = value.to_string();
    if raw.len() > max_bytes {
        return Err(failed_view());
    }
    Ok(value)
}

fn finish_load(app: &AppHandle, id: &str, instance: u64, url: &str, lookup: bool) {
    if lookup {
        return;
    }
    if web_url(url).is_err() {
        return;
    }
    let mut scroll = 0.;
    update_instance(app, id, instance, |p| {
        p.loading = false;
        p.warning = false;
        p.error = None;
        p.url = url.to_owned();
        scroll = std::mem::take(&mut p.restore);
    });
    record_history_visit(app, id, instance);
    if scroll > 0. {
        if let Some(w) = app.get_webview(&format!("tab-{id}")) {
            let _ = w.eval(format!(
                "scrollTo({{ top: {scroll}, behavior: 'instant' }})"
            ));
        }
    }
}

fn began(app: &AppHandle, id: &str, instance: u64, url: &str, lookup: bool) {
    if lookup || web_url(url).is_err() {
        return;
    }
    crate::site::cancel_prompts_for_tab(app, id);
    update_instance(app, id, instance, |p| {
        p.loading = true;
        p.warning = false;
        p.error = None;
        p.last_history_url = None;
        p.navigation = p.navigation.wrapping_add(1);
        if !same_origin(&p.url, url) {
            p.favicon = None;
            p.favicon_gen = p.favicon_gen.wrapping_add(1);
        }
        p.url = url.to_owned();
    });
}

#[cfg(target_os = "linux")]
fn failed_load(app: &AppHandle, id: &str, instance: u64, lookup: bool) {
    if lookup {
        return;
    }
    update_instance(app, id, instance, |p| {
        p.loading = false;
        p.error = Some(json!({"code":"navigation","message":"This page could not load."}));
    });
}

#[cfg(target_os = "linux")]
fn note_history(app: &AppHandle, id: &str, instance: u64, url: &str, back: bool, forward: bool) {
    if web_url(url).is_err() {
        return;
    }
    update_instance(app, id, instance, |p| {
        p.can_go_back = back;
        p.can_go_forward = forward;
        p.url = url.to_owned();
    });
}

#[cfg(target_os = "linux")]
fn shortcut(app: &AppHandle, id: &str, combo: &str) {
    let keys = app.state::<crate::keys::Forwarded>();
    if keys.has(combo) {
        tell_about(
            app,
            id,
            "browser:shortcut",
            json!({"tabId": id, "combo": combo}),
        );
    }
}

#[cfg(target_os = "linux")]
pub(crate) mod linux {
    use super::*;
    use gtk::prelude::WidgetExt;
    use javascriptcore::ValueExt;
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};

    pub fn eval_world(view: WebView, script: String, tx: mpsc::Sender<Result<Value>>) {
        view.evaluate_javascript(
            &script,
            Some("reader"),
            None,
            None::<&gio::Cancellable>,
            move |result| {
                let value = result.map_err(|_| failed_view()).and_then(|v| json_of(&v));
                let _ = tx.send(value);
            },
        );
    }

    fn json_of(value: &javascriptcore::Value) -> Result<Value> {
        if let Some(json) = value.to_json(0) {
            serde_json::from_str(&json).map_err(|_| failed_view())
        } else if value.is_string() {
            Ok(Value::String(value.to_str().to_string()))
        } else {
            Ok(Value::Null)
        }
    }

    pub fn snapshot(view: WebView, tx: mpsc::Sender<Option<Vec<u8>>>) {
        view.snapshot(
            webkit2gtk::SnapshotRegion::Visible,
            webkit2gtk::SnapshotOptions::NONE,
            None::<&gio::Cancellable>,
            move |result| {
                let bytes = result.ok().and_then(png_of);
                let _ = tx.send(bytes);
            },
        );
    }

    fn png_of(surface: cairo::Surface) -> Option<Vec<u8>> {
        let mut png = Vec::new();
        surface.write_to_png(&mut png).ok()?;
        Some(png)
    }

    pub fn watch(
        view: WebView,
        app: AppHandle,
        _w: Webview,
        id: String,
        instance: u64,
        arrived: Option<mpsc::Sender<Arrived>>,
        lookup: bool,
    ) {
        let start_app = app.clone();
        let start_id = id.clone();
        view.connect_load_changed(move |view, event| {
            let url = view.uri().map(|u| u.to_string()).unwrap_or_default();
            match event {
                LoadEvent::Started => began(&start_app, &start_id, instance, &url, lookup),
                LoadEvent::Committed => {
                    note_history(
                        &start_app,
                        &start_id,
                        instance,
                        &url,
                        view.can_go_back(),
                        view.can_go_forward(),
                    );
                }
                LoadEvent::Finished => {
                    finish_load(&start_app, &start_id, instance, &url, lookup);
                    if let Some(tx) = &arrived {
                        let _ = tx.send(if web_url(&url).is_ok() {
                            Arrived::Yes
                        } else {
                            Arrived::Elsewhere
                        });
                    }
                }
                _ => {}
            }
        });
        let fail_app = app.clone();
        let fail_id = id.clone();
        view.connect_load_failed(move |_, _, _, _| {
            failed_load(&fail_app, &fail_id, instance, lookup);
            false
        });
        view.connect_key_press_event(move |_, event| {
            if let Some(combo) = combo_of(event) {
                shortcut(&app, &id, &combo);
                if app.state::<crate::keys::Forwarded>().has(&combo) {
                    return gtk::glib::Propagation::Stop;
                }
            }
            gtk::glib::Propagation::Proceed
        });
    }

    pub(crate) fn combo_of(event: &gdk::EventKey) -> Option<String> {
        let key = event.keyval();
        let name = key.name()?.to_string().to_ascii_lowercase();
        let key = match name.as_str() {
            " " | "space" => "space".into(),
            other if other.len() == 1 => other.to_string(),
            other => other.to_string(),
        };
        let state = event.state();
        let mut combo = String::new();
        if state.contains(gdk::ModifierType::CONTROL_MASK) {
            combo.push_str("ctrl+");
        }
        if state.contains(gdk::ModifierType::MOD1_MASK) {
            combo.push_str("alt+");
        }
        if state.contains(gdk::ModifierType::SHIFT_MASK) {
            combo.push_str("shift+");
        }
        if state.contains(gdk::ModifierType::META_MASK)
            || state.contains(gdk::ModifierType::SUPER_MASK)
        {
            combo.push_str("meta+");
        }
        combo.push_str(&key);
        Some(combo)
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;

    pub fn set_zoom(view: *mut std::ffi::c_void, factor: f64) {
        unsafe {
            let view = &*(view as *mut objc2_web_kit::WKWebView);
            view.setPageZoom(factor);
        }
    }

    pub fn eval_world(
        view: *mut std::ffi::c_void,
        script: String,
        tx: mpsc::Sender<Result<Value>>,
    ) {
        unsafe {
            let view = &*(view as *mut objc2_web_kit::WKWebView);
            let Some(mtm) = objc2::MainThreadMarker::new() else {
                let _ = tx.send(Err(failed_view()));
                return;
            };
            let world = objc2_web_kit::WKContentWorld::worldWithName(
                &objc2_foundation::NSString::from_str("reader"),
                mtm,
            );
            let js = objc2_foundation::NSString::from_str(&script);
            view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                &js,
                None,
                &world,
                Some(&block2::RcBlock::new(
                    move |value: *mut objc2::runtime::AnyObject, _err| {
                        let parsed = ns_to_json(value);
                        let _ = tx.send(parsed);
                    },
                )),
            );
        }
    }

    unsafe fn ns_to_json(value: *mut objc2::runtime::AnyObject) -> Result<Value> {
        if value.is_null() {
            return Ok(Value::Null);
        }
        let obj = &*value;
        if let Some(text) = obj.downcast_ref::<objc2_foundation::NSString>() {
            return Ok(Value::String(text.to_string()));
        }
        let data = objc2_foundation::NSJSONSerialization::dataWithJSONObject_options_error(
            obj,
            objc2_foundation::NSJSONWritingOptions::empty(),
        )
        .map_err(|_| failed_view())?;
        serde_json::from_slice(&data.to_vec()).map_err(|_| failed_view())
    }

    pub fn snapshot(view: *mut std::ffi::c_void, tx: mpsc::Sender<Option<Vec<u8>>>) {
        unsafe {
            let view = &*(view as *mut objc2_web_kit::WKWebView);
            view.takeSnapshotWithConfiguration_completionHandler(
                None,
                &block2::RcBlock::new(
                    move |image: *mut objc2_app_kit::NSImage,
                          error: *mut objc2_foundation::NSError| {
                        let _ = tx.send(png_of(image, error));
                    },
                ),
            );
        }
    }

    unsafe fn png_of(
        image: *mut objc2_app_kit::NSImage,
        error: *mut objc2_foundation::NSError,
    ) -> Option<Vec<u8>> {
        if !error.is_null() || image.is_null() {
            return None;
        }
        let tiff = (*image).TIFFRepresentation()?;
        let rep = objc2_app_kit::NSBitmapImageRep::imageRepWithData(&tiff)?;
        let empty =
            objc2_foundation::NSDictionary::from_slices::<objc2_foundation::NSString>(&[], &[]);
        let png = rep.representationUsingType_properties(
            objc2_app_kit::NSBitmapImageFileType::PNG,
            &empty,
        )?;
        Some(png.to_vec())
    }

    pub fn watch(
        _view: *mut std::ffi::c_void,
        app: AppHandle,
        w: Webview,
        id: String,
        instance: u64,
        arrived: Option<mpsc::Sender<Arrived>>,
        lookup: bool,
    ) {
        // wry owns the navigation delegate, so the tab follows the view's address.
        std::thread::spawn(move || {
            let mut last = String::new();
            loop {
                std::thread::sleep(Duration::from_millis(200));
                let Ok(url) = w.url() else { break };
                let now = url.to_string();
                if now != last {
                    began(&app, &id, instance, &now, lookup);
                    finish_load(&app, &id, instance, &now, lookup);
                    if let Some(tx) = &arrived {
                        let _ = tx.send(if web_url(&now).is_ok() {
                            Arrived::Yes
                        } else {
                            Arrived::Elsewhere
                        });
                    }
                    last = now;
                }
            }
        });
    }
}
