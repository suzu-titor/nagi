use crate::error::{Result, Unread};
// WebView2 COM objects stay on the owning window's STA. Command workers
// receive only owned values, and never pump a nested Windows message loop.
use super::tools::{heard_zoom, note_zoom, zoom_for};
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{cell::Cell, rc::Rc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::{
    Foundation::S_FALSE,
    System::Com::{IStream, STREAM_SEEK_END, STREAM_SEEK_SET},
    UI::{Input::KeyboardAndMouse::*, Shell::SHCreateMemStream},
};
use windows_core::{w, Interface, BOOL, PWSTR};
type Com = windows_core::Result<()>;
pub(super) fn dispatch(
    w: &Webview,
    f: impl FnOnce(ICoreWebView2Controller, ICoreWebView2) -> Com + Send + 'static,
) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    w.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let result = controller
            .CoreWebView2()
            .and_then(|core| f(controller, core));
        let _ = tx.send(result);
    })?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| failed())?
        .map_err(|e| {
            AppError::Unavailable(format!("WebView2 could not complete the request ({e})."))
        })
}
/// Before the page goes anywhere, so that its first sound is already as loud as it should be.
pub(super) fn prepare_sound(w: &Webview, t: &Tab, instance: u64) -> Result<()> {
    let (id, volume, muted) = (t.id.clone(), t.volume, t.muted);
    dispatch(w, move |_, core| unsafe {
        sound::prepare(&core, &id, instance, volume, muted)
    })
}
/// Returns whether the sound the page makes could be reached.
pub(super) fn set_sound(w: &Webview, t: &Tab, instance: u64) -> Result<bool> {
    let (id, level) = (t.id.clone(), (t.volume, t.muted));
    let (tx, rx) = mpsc::channel();
    dispatch(w, move |_, core| unsafe {
        sound::set(&core, &id, instance, level, tx)
    })?;
    // Ends when every document has answered, or has been waited for long enough.
    let end = Instant::now() + Duration::from_millis(800);
    while let Ok(heard) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
        if heard {
            return Ok(true);
        }
    }
    Ok(false)
}
pub(super) enum Action {
    Back,
    Forward,
    Stop,
    Resume,
    /// Lets a hidden page answer. Its window stays hidden, so nothing is drawn.
    Peek,
    EndPeek,
}
pub(crate) fn set_memory_low(core: &ICoreWebView2, low: bool) {
    // Older WebView2 runtimes without ICoreWebView2_19 simply keep normal level.
    if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = unsafe { wv19.SetMemoryUsageTargetLevel(level) };
    }
}
pub(super) fn action(w: &Webview, action: Action) -> Result<()> {
    dispatch(w, move |controller, core| unsafe {
        match action {
            Action::Back => core.GoBack(),
            Action::Forward => core.GoForward(),
            Action::Stop => core.Stop(),
            Action::Resume => {
                set_memory_low(&core, false);
                core.cast::<ICoreWebView2_3>()?.Resume()
            }
            Action::Peek => {
                set_memory_low(&core, false);
                controller.SetIsVisible(true)?;
                core.cast::<ICoreWebView2_3>()?.Resume()
            }
            Action::EndPeek => controller.SetIsVisible(false),
        }
    })
}
pub(crate) fn scheme(core: &ICoreWebView2, dark: bool) -> Com {
    unsafe {
        core.cast::<ICoreWebView2_13>()?
            .Profile()?
            .SetPreferredColorScheme(if dark {
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
            } else {
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
            })
    }
}
pub(super) fn set_zoom(w: &Webview, factor: f64) -> Result<()> {
    dispatch(w, move |controller, _| unsafe {
        controller.SetZoomFactor(factor)
    })
}

const NO_FIND: &str = "Finding words on a page needs a newer WebView2. Windows Update installs it.";

fn finder(core: &ICoreWebView2) -> windows_core::Result<ICoreWebView2Find> {
    unsafe { core.cast::<ICoreWebView2_28>()?.Find() }
}

/// Runs something with the page's own search. Older runtimes have none to offer.
fn with_finder(
    w: &Webview,
    f: impl FnOnce(&ICoreWebView2, &ICoreWebView2Find) -> Com + Send + 'static,
) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    dispatch(w, move |_, core| {
        let find = finder(&core);
        let _ = tx.send(find.is_ok());
        find.map_or(Ok(()), |find| f(&core, &find))
    })?;
    if rx.recv().unwrap_or(false) {
        Ok(())
    } else {
        Err(AppError::Unavailable(NO_FIND.into()))
    }
}

unsafe fn tell_found(app: &AppHandle, tab: &str, find: &ICoreWebView2Find) {
    let (mut count, mut at) = (0, 0);
    if find.MatchCount(&mut count).is_ok() && find.ActiveMatchIndex(&mut at).is_ok() {
        tell_about(
            app,
            tab,
            "browser:find",
            json!({ "tabId": tab, "count": count.max(0), "at": at.max(0) }),
        );
    }
}

pub(super) fn find(
    w: &Webview,
    app: &AppHandle,
    id: &str,
    text: String,
    match_case: bool,
) -> Result<()> {
    let (app, id) = (app.clone(), id.to_owned());
    with_finder(w, move |core, find| unsafe {
        let options = core
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment15>()?
            .CreateFindOptions()?;
        options.SetFindTerm(&windows_core::HSTRING::from(text))?;
        options.SetIsCaseSensitive(match_case)?;
        options.SetShouldHighlightAllMatches(true)?;
        // Nagi has a field of its own for it.
        options.SetSuppressDefaultFindDialog(true)?;
        // A search begun before a PDF was open never answers again until it is ended.
        find.Stop()?;
        let done = find.clone();
        find.Start(
            &options,
            &FindStartCompletedHandler::create(Box::new(move |_| {
                tell_found(&app, &id, &done);
                Ok(())
            })),
        )
    })
}

/// WebView2's own bar for finding words on a page, for pages that have no field of Nagi's.
pub(super) fn open_find(w: &Webview) -> Result<()> {
    w.set_focus()?;
    with_finder(w, |core, find| unsafe {
        let options = core
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment15>()?
            .CreateFindOptions()?;
        find.Start(
            &options,
            &FindStartCompletedHandler::create(Box::new(|_| Ok(()))),
        )
    })
}

pub(super) fn find_next(w: &Webview, back: bool) -> Result<()> {
    with_finder(w, move |_, find| unsafe {
        if back {
            find.FindPrevious()
        } else {
            find.FindNext()
        }
    })
}

pub(super) fn end_find(w: &Webview) -> Result<()> {
    with_finder(w, |_, find| unsafe { find.Stop() })
}

/// Follows a page's size and what is found on it.
unsafe fn watch_tools(
    controller: &ICoreWebView2Controller,
    core: &ICoreWebView2,
    app: &AppHandle,
    id: &str,
    instance: u64,
) -> Com {
    let mut token = 0;
    core.Settings()?.SetIsZoomControlEnabled(true)?;
    let (handle, tab) = (app.clone(), id.to_owned());
    controller.add_ZoomFactorChanged(
        &ZoomFactorChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(controller) = sender else {
                return Ok(());
            };
            let mut factor = 1.0;
            controller.ZoomFactor(&mut factor)?;
            // Set by Nagi it lasts, set by the person only until the next page.
            match heard_zoom(&handle, &tab, instance, factor) {
                Some(factor) => controller.SetZoomFactor(factor),
                None => Ok(()),
            }
        })),
        &mut token,
    )?;
    // The first moment that the new page is there and the one before is not.
    let (handle, tab, keep) = (app.clone(), id.to_owned(), controller.clone());
    core.add_ContentLoading(
        &ContentLoadingEventHandler::create(Box::new(move |sender, _| {
            let Some(core) = sender else { return Ok(()) };
            let mut uri = PWSTR::null();
            core.Source(&mut uri)?;
            let Ok(url) = web_url(&take_pwstr(uri)) else {
                return Ok(());
            };
            if !is_current(&handle, &tab, instance) {
                return Ok(());
            }
            let factor = zoom_for(&handle, url.as_str());
            note_zoom(&handle, &tab, instance, factor);
            keep.SetZoomFactor(factor)
        })),
        &mut token,
    )?;
    if let Ok(find) = finder(core) {
        let (handle, tab) = (app.clone(), id.to_owned());
        find.add_MatchCountChanged(
            &FindMatchCountChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(find) = sender {
                    tell_found(&handle, &tab, &find);
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.to_owned());
        find.add_ActiveMatchIndexChanged(
            &FindActiveMatchIndexChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(find) = sender {
                    tell_found(&handle, &tab, &find);
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

/// Notes whether the page that has loaded is a PDF. The browser says so, not the page.
unsafe fn note_kind(core: &ICoreWebView2, app: &AppHandle, id: &str, instance: u64) -> Com {
    let (app, id) = (app.clone(), id.to_owned());
    core.CallDevToolsProtocolMethod(
        w!("Page.getFrameTree"),
        w!("{}"),
        &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, raw| {
            if status.is_ok() {
                let tree: Value = serde_json::from_str(&raw).unwrap_or_default();
                let kind = tree.pointer("/frameTree/frame/mimeType");
                let pdf = kind.and_then(Value::as_str) == Some("application/pdf");
                update_instance(&app, &id, instance, |p| p.pdf = pdf);
            }
            Ok(())
        })),
    )
}

pub(super) fn with_core(
    w: &Webview,
    f: impl FnOnce(&ICoreWebView2) -> Com + Send + 'static,
) -> Result<()> {
    dispatch(w, move |_, core| f(&core))
}

pub(super) fn set_memory_low_view(w: &Webview, low: bool) -> Result<()> {
    dispatch(w, move |_, core| {
        set_memory_low(&core, low);
        Ok(())
    })
}

/// Tells WebView2 whether Microsoft SmartScreen should check pages and downloads.
/// Every webview sharing a user data folder must agree, because any `true` enables it for all.
pub(crate) unsafe fn apply_reputation_check(core: &ICoreWebView2, required: bool) {
    if let Ok(settings8) = core
        .Settings()
        .and_then(|s| s.cast::<ICoreWebView2Settings8>())
    {
        let _ = settings8.SetIsReputationCheckingRequired(required);
    }
}

/// The interface webview only loads local files, so it never needs SmartScreen checks.
pub(crate) fn disable_ui_reputation_check(w: &Webview) {
    let _ = dispatch(w, |_, core| unsafe {
        apply_reputation_check(&core, false);
        Ok(())
    });
}

pub(super) fn install_profile_host(w: &Webview, app: &AppHandle) -> Result<()> {
    let browser = app.state::<Browser>();
    let dark = browser.dark.load(Ordering::Relaxed);
    let init_profile = browser.claim_profile_init();
    let prefs = app
        .try_state::<crate::prefs::PrefsState>()
        .map(|p| p.get())
        .unwrap_or_default();
    let smart_screen = smart_screen_active(app);
    let app = app.clone();
    dispatch(w, move |_, core| unsafe {
        scheme(&core, dark)?;
        core.Settings()?.SetIsWebMessageEnabled(false)?;
        core.Settings()?.SetAreHostObjectsAllowed(false)?;
        apply_reputation_check(&core, smart_screen);
        if init_profile {
            crate::site::apply_tracking_on_core(&core, prefs.privacy.tracking);
            crate::passwords::apply(&core, &app);
        }
        let _ = crate::downloads::attach_download_handler(&core, app);
        Ok(())
    })
}

const SCROLL_BINDING: &str = "__nagiScroll";
const SCROLL_WORLD: &str = "nagi_scroll";
/// Runs inside a dedicated isolated world (`nagi_scroll`) so page scripts cannot
/// see or invoke `__nagiScroll`, and pushes scroll position continuously and cheaply.
const SCROLL_TRACKER: &str = r#"(() => {
  if (window !== window.top) return;
  const getY = Object.getOwnPropertyDescriptor(Window.prototype, 'scrollY')?.get;
  let lastY = -1;
  let lastHref = '';
  let timer = 0;
  const send = () => {
    if (timer) { clearTimeout(timer); timer = 0; }
    try {
      const href = String(document.location?.href || '');
      const raw = getY ? getY.call(window) : window.scrollY;
      const y = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
      if (y === lastY && href === lastHref) return;
      lastY = y;
      lastHref = href;
      if (typeof __nagiScroll === 'function') {
        __nagiScroll(JSON.stringify([href, y]));
      }
    } catch {}
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(send, 120);
  };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('pagehide', send, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') send();
  }, { passive: true });
})()"#;

/// How long a page that is still growing is tried again.
const RETURNING: Duration = Duration::from_secs(5);
/// Returns a page to where it was left. A page that is still growing is tried
/// again for a few seconds; a reader who has already moved is left alone.
fn return_to(scroll: f64) -> String {
    format!(
        r#"(() => {{
  if (scrollY > 0 && !location.hash) return;
  const until = Date.now() + {};
  let moved = false;
  const heard = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const stop = () => {{ moved = true; for (const e of heard) removeEventListener(e, stop, true); }};
  for (const e of heard) addEventListener(e, stop, {{ capture: true, passive: true }});
  const go = () => {{
    if (moved) return;
    scrollTo({{ top: {scroll}, behavior: 'instant' }});
    if (Math.abs(scrollY - {scroll}) > 1 && Date.now() < until) setTimeout(go, 100);
    else stop();
  }};
  go();
}})()"#,
        RETURNING.as_millis()
    )
}

pub(super) fn set_dark(w: &Webview, dark: bool) -> Result<()> {
    dispatch(w, move |_, core| scheme(&core, dark))
}
pub(super) fn call_cdp(
    w: &Webview,
    method: &str,
    params: &Value,
    deadline: Instant,
    max_bytes: usize,
) -> Result<Value> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(failed());
    }
    let method_w = windows_core::HSTRING::from(method);
    let params_w = windows_core::HSTRING::from(params.to_string());
    let (tx, rx) = mpsc::channel();
    dispatch(w, move |_, core| unsafe {
        core.CallDevToolsProtocolMethod(
            &method_w,
            &params_w,
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, raw| {
                let _ = tx.send(status.map(|()| raw));
                Ok(())
            })),
        )
    })?;
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(failed());
    }
    let raw = rx
        .recv_timeout(remaining)
        .map_err(|_| failed())?
        .map_err(|_| failed())?;
    if raw.len() > max_bytes {
        return Err(failed());
    }
    Ok(serde_json::from_str(&raw)?)
}
/// The page itself, without its embedded frames.
pub(super) struct MainFrame {
    id: String,
    pub url: String,
    pub pdf: bool,
}
pub(super) fn main_frame(w: &Webview, timeout: Duration) -> Result<MainFrame> {
    let deadline = Instant::now() + timeout;
    let tree = call_cdp(w, "Page.getFrameTree", &json!({}), deadline, 256 * 1024)?;
    let text = |key: &str| {
        let found = tree.pointer(&format!("/frameTree/frame/{key}"));
        found.and_then(Value::as_str).map(str::to_owned)
    };
    Ok(MainFrame {
        id: text("id").ok_or_else(failed)?,
        url: text("url").unwrap_or_default(),
        pdf: text("mimeType").as_deref() == Some("application/pdf"),
    })
}
/// The file a page shows, from the cache or asked for once more the way the
/// page would, with the person's own session for that site.
pub(super) fn load_again(w: &Webview, frame: &MainFrame, max_bytes: usize) -> Result<Vec<u8>> {
    const PIECE: usize = 1024 * 1024;
    let deadline = Instant::now() + Duration::from_secs(25);
    let loaded = call_cdp(
        w,
        "Network.loadNetworkResource",
        &json!({
            "frameId": frame.id,
            "url": frame.url,
            "options": {"disableCache": false, "includeCredentials": true},
        }),
        deadline,
        256 * 1024,
    )?;
    let found = loaded.pointer("/resource/success") == Some(&Value::Bool(true));
    let stream = loaded.pointer("/resource/stream").and_then(Value::as_str);
    let Some(stream) = stream.filter(|_| found) else {
        return Err(failed());
    };
    let mut bytes = Vec::new();
    let read = loop {
        let piece = call_cdp(
            w,
            "IO.read",
            &json!({"handle": stream, "size": PIECE}),
            deadline,
            PIECE * 2,
        );
        let Ok(piece) = piece else {
            break Err(failed());
        };
        let data = piece["data"].as_str().unwrap_or_default();
        if piece["base64Encoded"] == true {
            match STANDARD.decode(data) {
                Ok(more) => bytes.extend(more),
                Err(_) => break Err(failed()),
            }
        } else {
            bytes.extend(data.as_bytes());
        }
        if bytes.len() > max_bytes {
            break Err(AppError::CannotRead(Unread::LargePdf));
        }
        if piece["eof"] == true {
            break Ok(bytes);
        }
    };
    let close = json!({"handle": stream});
    let _ = call_cdp(
        w,
        "IO.close",
        &close,
        Instant::now() + Duration::from_secs(1),
        1024,
    );
    read
}
/// A world of Nagi's own in the main frame, which the page's scripts cannot reach.
pub(super) fn isolated_world(w: &Webview, name: &str, deadline: Instant) -> Result<i64> {
    let left = deadline.saturating_duration_since(Instant::now());
    let params = json!({"frameId": main_frame(w, left)?.id, "worldName": name});
    let world = call_cdp(w, "Page.createIsolatedWorld", &params, deadline, 16 * 1024)?;
    let id = world.get("executionContextId").and_then(Value::as_i64);
    id.ok_or_else(failed)
}
/// What the person did while pointing at a part of a page.
pub(super) enum Pointed {
    Node(i64),
    Area(Value),
    /// Escape, with the keyboard in the page.
    Left,
}
/// Hears about it from the engine itself. No script of a page can send these.
pub(super) fn listen_pointed(w: &Webview, app: AppHandle, id: String, instance: u64) -> Result<()> {
    dispatch(w, move |_, core| unsafe {
        for name in [
            w!("Overlay.inspectNodeRequested"),
            w!("Overlay.screenshotRequested"),
            w!("Overlay.inspectModeCanceled"),
        ] {
            let (app, id) = (app.clone(), id.clone());
            core.GetDevToolsProtocolEventReceiver(name)?
                .add_DevToolsProtocolEventReceived(
                    &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                        let mut raw = PWSTR::null();
                        if let Some(args) = args {
                            args.ParameterObjectAsJson(&mut raw)?;
                        }
                        let said: Value =
                            serde_json::from_str(&take_pwstr(raw)).unwrap_or_default();
                        let event = match said["backendNodeId"].as_i64() {
                            Some(node) => Pointed::Node(node),
                            None if said["viewport"].is_object() => {
                                Pointed::Area(said["viewport"].clone())
                            }
                            None => Pointed::Left,
                        };
                        pick::heard(&app, &id, instance, event);
                        Ok(())
                    })),
                    &mut 0,
                )?;
        }
        Ok(())
    })
}
/// Runs an expression in an isolated world for the main frame
/// without enabling any DevTools domain or remote debugging port.
pub(super) fn eval_isolated(
    w: &Webview,
    expression: &str,
    timeout: Duration,
    eval_timeout_ms: u64,
    max_bytes: usize,
) -> Result<Value> {
    let deadline = Instant::now() + timeout;
    let context_id = isolated_world(w, "reader", deadline)?;
    let evaluated = call_cdp(
        w,
        "Runtime.evaluate",
        &json!({
            "expression": expression,
            "contextId": context_id,
            "returnByValue": true,
            "awaitPromise": false,
            "timeout": eval_timeout_ms,
        }),
        deadline,
        max_bytes,
    )?;
    if evaluated.get("exceptionDetails").is_some() {
        return Err(failed());
    }
    Ok(evaluated
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}
pub(crate) fn snapshot(w: &Webview) -> Result<Option<String>> {
    picture(w, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, "png")
}
pub(super) fn keepsake(w: &Webview) -> Result<Option<String>> {
    picture(w, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG, "jpeg")
}
fn picture(
    w: &Webview,
    format: COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT,
    kind: &str,
) -> Result<Option<String>> {
    let (tx, rx) = mpsc::channel();
    dispatch(w, move |_, core| unsafe {
        let Some(stream) = SHCreateMemStream(None) else {
            return Ok(());
        };
        let output = stream.clone();
        core.CapturePreview(
            format,
            &stream,
            &CapturePreviewCompletedHandler::create(Box::new(move |status| {
                status?;
                let mut size = 0;
                output.Seek(0, STREAM_SEEK_END, Some(&mut size))?;
                if size > 0 && size <= 32 * 1024 * 1024 {
                    output.Seek(0, STREAM_SEEK_SET, None)?;
                    let mut bytes = vec![0u8; size as usize];
                    let mut read = 0;
                    output
                        .Read(bytes.as_mut_ptr().cast(), size as u32, Some(&mut read))
                        .ok()?;
                    if read as u64 == size {
                        let _ = tx.send(bytes);
                    }
                }
                Ok(())
            })),
        )
    })?;
    Ok(rx
        .recv_timeout(Duration::from_millis(650))
        .ok()
        .map(|bytes| format!("data:image/{kind};base64,{}", STANDARD.encode(bytes))))
}
pub(crate) unsafe fn read_stream_capped(stream: &IStream, max_bytes: usize) -> Option<Vec<u8>> {
    let _ = stream.Seek(0, STREAM_SEEK_SET, None);
    let mut out = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let want = (max_bytes + 1 - out.len()).min(buf.len()) as u32;
        let mut read = 0u32;
        let hr = stream.Read(buf.as_mut_ptr().cast(), want, Some(&mut read));
        if hr.is_err() {
            return None;
        }
        if read == 0 {
            break;
        }
        let n = (read as usize).min(want as usize);
        out.extend_from_slice(&buf[..n]);
        if out.len() > max_bytes {
            return None;
        }
        if hr == S_FALSE {
            break;
        }
    }
    Some(out)
}
pub(super) fn suspend(
    w: &Webview,
    app: AppHandle,
    id: String,
    instance: u64,
    generation: u64,
    save_memory: bool,
) -> Result<()> {
    let cancel_app = app.clone();
    let cancel_id = id.clone();
    let res = dispatch(w, move |controller, core| unsafe {
        let mut audio = BOOL::default();
        core.cast::<ICoreWebView2_8>()?
            .IsDocumentPlayingAudio(&mut audio)?;
        if audio.as_bool() {
            complete_suspend(&app, &id, instance, generation, false);
            return Ok(());
        }
        let wv3 = core.cast::<ICoreWebView2_3>()?;
        let (resume_wv, mem_core) = (wv3.clone(), core.clone());
        if save_memory {
            set_memory_low(&core, true);
        }
        let started = wv3.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(
            move |result, ok| {
                let (action, visible) =
                    complete_suspend(&app, &id, instance, generation, result.is_ok() && ok);
                match action {
                    SuspendAction::ResumeNeeded => {
                        set_memory_low(&mem_core, false);
                        let _ = resume_wv.Resume();
                        if visible {
                            let _ = controller.SetIsVisible(true);
                        }
                    }
                    SuspendAction::Noop => {
                        if !save_memory {
                            set_memory_low(&mem_core, false);
                        }
                    }
                    SuspendAction::Suspended => {}
                }
                Ok(())
            },
        )));
        if started.is_err() && !save_memory {
            set_memory_low(&core, false);
        }
        started
    });
    if res.is_err() {
        complete_suspend(&cancel_app, &cancel_id, instance, generation, false);
    }
    res
}
fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}
fn navigation_error(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> Value {
    match status {
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => {
            error("dns", "Check the address and your internet connection.")
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE
        | COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => error(
            "offline",
            "Could not connect to this site. Check your internet connection.",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => {
            error("tls", "Its certificate was made for another address.")
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED => error(
            "tls",
            "Its certificate has expired, or this computer's clock is wrong.",
        ),
        // Taken back by whoever gave it out, so there is no going on.
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => {
            error("revoked", "Its certificate was withdrawn.")
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID => error(
            "tls",
            "Nobody that this computer trusts has signed its certificate.",
        ),
        _ => error("navigation", "This page could not load."),
    }
}
/// The navigation a page is on. WebView2 also reports the end of one that was left for another,
/// after the other has begun, and its trouble is not the new page's.
#[derive(Clone, Default)]
pub(crate) struct Course(Rc<Cell<(u64, Shown)>>);

/// What a navigation has put on screen so far. One that ends as a download, without content
/// or because it was stopped never puts anything there, and the page before it stays.
#[derive(Clone, Copy, Default, PartialEq)]
enum Shown {
    #[default]
    Nothing,
    Page,
    /// The browser's own page about what went wrong.
    Trouble,
}

/// Language-independent positive proof that the current WebView2 internal error document
/// (`chrome-error://chromewebdata/`) is Microsoft Defender SmartScreen's warning interstitial.
/// Ordinary HTTP 4xx/5xx pages and generic Chromium error pages (empty 404/500, ERR_UNSAFE_PORT,
/// ERR_BLOCKED_BY_RESPONSE, etc.) never satisfy this check, and websites cannot forge the
/// `chrome-error://chromewebdata/` origin.
const SMARTSCREEN_PROBE_JS: &str = r#"(() => {
  if (location.href !== 'chrome-error://chromewebdata/') return false;
  if (document.getElementById('SmartScreenOutro')) return true;
  if (document.getElementById('moreInformationDropdownLink') && document.getElementById('closePageButton')) return true;
  if (typeof loadTimeData === 'object' && loadTimeData && loadTimeData.data_ && 'smartScreenPageTitle' in loadTimeData.data_) return true;
  return false;
})()"#;

fn is_smartscreen_probe_positive(raw_json: &str) -> bool {
    raw_json.trim() == "true"
}

/// What became of a completed navigation.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Outcome {
    /// Normal page load (`loaded = true`, including HTTP 4xx/5xx pages), or an
    /// interrupted/download/204/auth load that left the previous page alone (`loaded = false`).
    Ok { loaded: bool },
    /// SmartScreen was on at startup and WebView2 put an internal error page on screen with
    /// no HTTP status code (`http_status == 0`) and UNKNOWN/CANCELED status. Caller must
    /// positively verify the document is a SmartScreen warning page; otherwise treat as `Ok`.
    MaybeWarning {
        nav_id: u64,
        loaded_if_not_warning: bool,
    },
    /// Network, DNS, or TLS failure: Nagi hides the webview and shows its own error card.
    Error(Value),
}

impl Outcome {
    pub(crate) fn is_trouble(&self) -> bool {
        !matches!(self, Self::Ok { .. })
    }
}

impl Course {
    pub(crate) unsafe fn follow(core: &ICoreWebView2) -> windows_core::Result<Self> {
        let course = Self::default();
        let on = course.clone();
        core.add_ContentLoading(
            &ContentLoadingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let (mut id, mut trouble) = (0, BOOL::default());
                    args.NavigationId(&mut id)?;
                    args.IsErrorPage(&mut trouble)?;
                    on.arrived(
                        id,
                        if trouble.as_bool() {
                            Shown::Trouble
                        } else {
                            Shown::Page
                        },
                    );
                }
                Ok(())
            })),
            &mut 0,
        )?;
        Ok(course)
    }
    pub(crate) unsafe fn begins(
        &self,
        args: &ICoreWebView2NavigationStartingEventArgs,
    ) -> windows_core::Result<()> {
        let mut id = 0;
        args.NavigationId(&mut id)?;
        self.set_out(id);
        Ok(())
    }
    fn is_current(&self, id: u64) -> bool {
        self.0.get().0 == id
    }
    /// Nothing when this is about a page that was left. Otherwise whether it loaded,
    /// might be a SmartScreen warning interstitial needing document verification, or
    /// failed with an error card.
    pub(crate) unsafe fn ends(
        &self,
        args: &ICoreWebView2NavigationCompletedEventArgs,
        smart_screen: bool,
    ) -> windows_core::Result<Option<Outcome>> {
        let (mut id, mut status) = (0, COREWEBVIEW2_WEB_ERROR_STATUS::default());
        args.NavigationId(&mut id)?;
        args.WebErrorStatus(&mut status)?;
        let mut http_status = 0i32;
        if let Ok(args2) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
            let _ = args2.HttpStatusCode(&mut http_status);
        }
        Ok(self.outcome(id, status, http_status, smart_screen))
    }
    fn set_out(&self, id: u64) {
        self.0.set((id, Shown::Nothing));
    }
    fn arrived(&self, id: u64, shown: Shown) {
        if self.0.get().0 == id {
            self.0.set((id, shown));
        }
    }
    fn outcome(
        &self,
        id: u64,
        status: COREWEBVIEW2_WEB_ERROR_STATUS,
        http_status: i32,
        smart_screen: bool,
    ) -> Option<Outcome> {
        let (now, shown) = self.0.get();
        if now != id {
            return None;
        }
        // A download, 204, or stopped load never puts an error page on screen.
        if shown != Shown::Trouble && status == COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED {
            return Some(Outcome::Ok { loaded: false });
        }
        if let Some(err) = page_error(status) {
            return Some(Outcome::Error(err));
        }
        let loaded = status == COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        // Only probe for SmartScreen when the protection was enabled at startup, WebView2
        // committed an internal error page (IsErrorPage == true) with no HTTP status code
        // (empty 404/500 report 404/500 here), and the status is UNKNOWN or CANCELED.
        if smart_screen
            && shown == Shown::Trouble
            && http_status == 0
            && matches!(
                status,
                COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN
                    | COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
            )
        {
            return Some(Outcome::MaybeWarning {
                nav_id: id,
                loaded_if_not_warning: loaded,
            });
        }
        Some(Outcome::Ok { loaded })
    }
}
/// What to say when a page did not load, or nothing when it did or was only interrupted.
fn page_error(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> Option<Value> {
    (!matches!(
        status,
        COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN
            | COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
            // The empty page behind a password prompt.
            | COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED
            | COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED
    ))
    .then(|| navigation_error(status))
}
fn is_pdf(app: &AppHandle, id: &str) -> bool {
    let browser = app.state::<Browser>();
    let pdf = browser.pages().get(id).is_some_and(|p| p.pdf);
    pdf
}
fn is_warning(app: &AppHandle, id: &str) -> bool {
    app.state::<Browser>()
        .pages()
        .get(id)
        .is_some_and(|p| p.warning)
}
struct MenuTarget<'a> {
    app: &'a AppHandle,
    tab: &'a str,
    instance: u64,
}
unsafe fn add_action_item(
    env: &ICoreWebView2Environment9,
    items: &ICoreWebView2ContextMenuItemCollection,
    index: u32,
    label: windows_core::PCWSTR,
    target: &MenuTarget<'_>,
    action: &'static str,
) -> Com {
    let item =
        env.CreateContextMenuItem(label, None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
    let (handle, tab, instance) = (target.app.clone(), target.tab.to_owned(), target.instance);
    item.add_CustomItemSelected(
        &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
            if is_current(&handle, &tab, instance) {
                tell_about(
                    &handle,
                    &tab,
                    "browser:action",
                    json!({"tabId": tab, "action": action}),
                );
            }
            Ok(())
        })),
        &mut 0,
    )?;
    items.InsertValueAtIndex(index, &item)
}
/// What became of an address that a research opened.
pub(super) enum Arrived {
    Yes,
    /// The page went on to another one before it was there.
    Elsewhere,
    No,
}
/// A page nobody sees: it asks nothing, saves nothing and makes no sound.
pub(super) fn install_lookup(
    w: &Webview,
    app: &AppHandle,
    id: String,
    arrived: mpsc::Sender<Arrived>,
) -> Result<()> {
    let smart_screen = smart_screen_active(app);
    let app = app.clone();
    dispatch(w, move |_, core| unsafe {
        let settings = core.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        apply_reputation_check(&core, smart_screen);
        core.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
        crate::shield::webview::attach(&core, app, id)?;
        let mut token = 0;
        core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetCancel(true)?;
                    a.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        let error_page = Rc::new(Cell::new(false));
        if smart_screen {
            let reset_err = error_page.clone();
            core.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, _| {
                    reset_err.set(false);
                    Ok(())
                })),
                &mut token,
            )?;
            let note_err = error_page.clone();
            core.add_ContentLoading(
                &ContentLoadingEventHandler::create(Box::new(move |_, args| {
                    if let Some(a) = args {
                        let mut is_err = BOOL::default();
                        a.IsErrorPage(&mut is_err)?;
                        note_err.set(is_err.as_bool());
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
                let (Some(s), Some(a)) = (sender, args) else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                s.Source(&mut uri)?;
                if web_url(&take_pwstr(uri)).is_err() {
                    return Ok(());
                }
                let mut good = BOOL::default();
                a.IsSuccess(&mut good)?;
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                a.WebErrorStatus(&mut status)?;
                let warning_err = smart_screen && error_page.get();
                let _ = arrived.send(match (good.as_bool() && !warning_err, status) {
                    (true, _) => Arrived::Yes,
                    (_, COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) if !warning_err => {
                        Arrived::Elsewhere
                    }
                    _ => Arrived::No,
                });
                Ok(())
            })),
            &mut token,
        )
    })
}

pub(super) fn install(w: &Webview, app: AppHandle, id: String, instance: u64) -> Result<()> {
    let browser = app.state::<Browser>();
    let dark = browser.dark.load(Ordering::Relaxed);
    let init_profile = browser.claim_profile_init();
    let tracking = app
        .try_state::<crate::prefs::PrefsState>()
        .map(|p| p.get().privacy.tracking)
        .unwrap_or_default();
    let smart_screen = smart_screen_active(&app);
    dispatch(w, move |controller, core| unsafe {
        let mut token = 0;
        scheme(&core, dark)?;
        if init_profile {
            crate::site::apply_tracking_on_core(&core, tracking);
            crate::passwords::apply(&core, &app);
        }
        crate::frame::watch_page(&core, app.clone(), id.clone())?;
        crate::apps::watch_focus(&controller, app.clone())?;
        watch_tools(&controller, &core, &app, &id, instance)?;
        core.Settings()?.SetIsWebMessageEnabled(false)?;
        core.Settings()?.SetAreHostObjectsAllowed(false)?;
        apply_reputation_check(&core, smart_screen);
        crate::downloads::attach_download_handler(&core, app.clone())?;
        #[cfg(windows)]
        crate::shield::webview::attach(&core, app.clone(), id.clone())?;

        // Continuous isolated-world scroll reporting so a busy close cannot lose scroll place.
        if let Ok(receiver) = core.GetDevToolsProtocolEventReceiver(w!("Runtime.bindingCalled")) {
            let (handle, tab) = (app.clone(), id.clone());
            let _ = receiver.add_DevToolsProtocolEventReceived(
                &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut raw_ptr = PWSTR::null();
                    if args.ParameterObjectAsJson(&mut raw_ptr).is_err() {
                        return Ok(());
                    }
                    let raw = take_pwstr(raw_ptr);
                    if raw.len() > 8192 {
                        return Ok(());
                    }
                    if let Ok(msg) = serde_json::from_str::<Value>(&raw) {
                        if msg.get("name").and_then(Value::as_str) == Some(SCROLL_BINDING) {
                            if let Some(payload) = msg.get("payload").and_then(Value::as_str) {
                                if payload.len() <= 4096 {
                                    if let Ok((href, y)) =
                                        serde_json::from_str::<(String, f64)>(payload)
                                    {
                                        if y.is_finite() {
                                            if let Ok(url) = web_url(&href) {
                                                record_scroll_push(
                                                    &handle,
                                                    &tab,
                                                    instance,
                                                    url.into(),
                                                    y,
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Ok(())
                })),
                &mut token,
            );
            let _ = core.CallDevToolsProtocolMethod(w!("Page.enable"), w!("{}"), None);
            watch_paint(&core, &app, &id, instance)?;
            let _ = core.CallDevToolsProtocolMethod(w!("Runtime.enable"), w!("{}"), None);
            links::watch(&core, id.clone())?;
            let binding_params = windows_core::HSTRING::from(
                json!({
                    "name": SCROLL_BINDING,
                    "executionContextName": SCROLL_WORLD,
                })
                .to_string(),
            );
            let _ =
                core.CallDevToolsProtocolMethod(w!("Runtime.addBinding"), &binding_params, None);
            let script_params = windows_core::HSTRING::from(
                json!({
                    "source": SCROLL_TRACKER,
                    "worldName": SCROLL_WORLD,
                })
                .to_string(),
            );
            let _ = core.CallDevToolsProtocolMethod(
                w!("Page.addScriptToEvaluateOnNewDocument"),
                &script_params,
                None,
            );
        }

        let (handle, tab) = (app.clone(), id.clone());
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(a) = args {
                    if !is_current(&handle, &tab, instance) {
                        a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        return Ok(());
                    }
                    crate::site::handle_permission_requested(&handle, &tab, &a)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.clone());
        core.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(
                    move |_, args| match args {
                        Some(a) if is_current(&handle, &tab, instance) => {
                            outside::launching(&handle, &tab, &a)
                        }
                        Some(a) => a.SetCancel(true),
                        None => Ok(()),
                    },
                )),
                &mut token,
            )?;
        let (handle, tab) = (app.clone(), id.clone());
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |sender, args| {
                if let Some(a) = args {
                    // Refused first, whatever happens next.
                    a.SetHandled(true)?;
                    if !is_current(&handle, &tab, instance) {
                        return Ok(());
                    }
                    let mut uri = PWSTR::null();
                    a.Uri(&mut uri)?;
                    let mut user = BOOL::default();
                    a.IsUserInitiated(&mut user)?;
                    let page = sender.and_then(|s| {
                        let mut src = PWSTR::null();
                        s.Source(&mut src).ok().map(|()| take_pwstr(src))
                    });
                    let uri = take_pwstr(uri);
                    let Ok(url) = web_url(&uri) else {
                        let from = page.unwrap_or_default();
                        outside::asked(&handle, &tab, uri, &from, user.as_bool());
                        return Ok(());
                    };
                    if let Some(page) = &page {
                        let shield = handle.state::<crate::shield::Shield>();
                        if shield.stops_window(url.as_str(), page) {
                            return Ok(());
                        }
                    }
                    let page_origin = page.and_then(|s| crate::site::normalize_origin(&s).ok());
                    let rule = page_origin
                        .as_deref()
                        .and_then(|origin| {
                            crate::site::get_popup_permission(&handle.state::<Store>(), origin).ok()
                        })
                        .unwrap_or(crate::site::PermissionState::Default);
                    match (rule, user.as_bool()) {
                        (crate::site::PermissionState::Deny, _) => {}
                        (crate::site::PermissionState::Allow, _)
                        | (crate::site::PermissionState::Default, true) => {
                            tell_about(
                                &handle,
                                &tab,
                                "browser:popup",
                                json!({"tabId":tab,"url":url.as_str(),"behind":links::behind(&tab)}),
                            );
                        }
                        (crate::site::PermissionState::Default, false) => {
                            if let Some(origin) = page_origin {
                                crate::site::ask_popup_permission(
                                    &handle,
                                    &tab,
                                    origin,
                                    url.into(),
                                );
                            }
                        }
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.clone());
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                if !is_current(&handle, &tab, instance) {
                    return Ok(());
                }
                let Some(a) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                a.KeyEventKind(&mut kind)?;
                if matches!(
                    kind,
                    COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                ) {
                    let mut key = 0;
                    a.VirtualKey(&mut key)?;
                    let down = |k: VIRTUAL_KEY| GetKeyState(k.0 as i32) < 0;
                    // Ctrl with the right Alt is AltGr, which types characters.
                    let altgr = down(VK_CONTROL) && down(VK_RMENU);
                    if !down(VK_LWIN) && !down(VK_RWIN) && !altgr {
                        if let Some(combo) = crate::keys::combo_name(
                            key,
                            down(VK_CONTROL),
                            down(VK_SHIFT),
                            down(VK_MENU),
                        )
                        .filter(|combo| {
                            let keys = handle.state::<crate::keys::Forwarded>();
                            // A PDF comes with a search and sizes of its own.
                            let own = keys.is_tool(combo) && is_pdf(&handle, &tab);
                            keys.has(combo) && !own
                        }) {
                            a.SetHandled(true)?;
                            tell_about(
                                &handle,
                                &tab,
                                "browser:shortcut",
                                json!({"tabId":tab,"combo":combo}),
                            );
                        }
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.clone());
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
                let (Some(sender), Some(args)) = (sender, args) else {
                    return Ok(());
                };
                let mut selected = BOOL::default();
                args.ContextMenuTarget()?.HasSelection(&mut selected)?;
                let env = sender
                    .cast::<ICoreWebView2_2>()?
                    .Environment()?
                    .cast::<ICoreWebView2Environment9>()?;
                let items = args.MenuItems()?;
                let target = MenuTarget {
                    app: &handle,
                    tab: &tab,
                    instance,
                };
                // A warning page is not the site: do not offer to send its text to Nagi or Notebook.
                if !is_warning(&handle, &tab) {
                    if selected.as_bool() {
                        let item = env.CreateContextMenuItem(
                            w!("Keep in Notebook"),
                            None,
                            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
                        )?;
                        let (h, t) = (handle.clone(), tab.clone());
                        item.add_CustomItemSelected(
                            &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                                let (h, t) = (h.clone(), t.clone());
                                std::thread::spawn(move || {
                                    if !is_current(&h, &t, instance) {
                                        return;
                                    }
                                    let from = t.clone();
                                    if let Ok(Some(value)) = browser_capture_selection(h.clone(), t)
                                    {
                                        tell_about(&h, &from, "browser:capture", value);
                                    }
                                });
                                Ok(())
                            })),
                            &mut 0,
                        )?;
                        items.InsertValueAtIndex(0, &item)?;
                        add_action_item(
                            &env,
                            &items,
                            1,
                            w!("Ask Nagi about this"),
                            &target,
                            "ask",
                        )?;
                        add_action_item(&env, &items, 2, w!("Explain this"), &target, "explain")?;
                    } else {
                        add_action_item(
                            &env,
                            &items,
                            0,
                            w!("Ask about this page"),
                            &target,
                            "ask",
                        )?;
                        add_action_item(
                            &env,
                            &items,
                            1,
                            w!("Summarize this page"),
                            &target,
                            "summarize",
                        )?;
                    }
                }
                // Nagi draws these, its own rows among them, as it draws every menu.
                if is_current(&handle, &tab, instance) {
                    crate::menu::ask(&handle, tab.clone(), &sender, &args)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        // Older WebView2 runtimes without ICoreWebView2_15 simply keep favicon as null.
        if let Ok(wv15) = core.cast::<ICoreWebView2_15>() {
            let (handle, tab) = (app.clone(), id.clone());
            let _ = wv15.add_FaviconChanged(
                &FaviconChangedEventHandler::create(Box::new(move |sender, _| {
                    let Some(sender) = sender else {
                        return Ok(());
                    };
                    let Ok(wv15) = sender.cast::<ICoreWebView2_15>() else {
                        return Ok(());
                    };
                    let Some(req_gen) = begin_favicon(&handle, &tab, instance) else {
                        return Ok(());
                    };
                    let mut uri = PWSTR::null();
                    let favicon_uri = if wv15.FaviconUri(&mut uri).is_ok() {
                        take_pwstr(uri)
                    } else {
                        String::new()
                    };
                    if favicon_uri.is_empty() {
                        update_favicon(&handle, &tab, instance, req_gen, None);
                        return Ok(());
                    }
                    let (h, t) = (handle.clone(), tab.clone());
                    let _ = wv15.GetFavicon(
                        COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
                        &GetFaviconCompletedHandler::create(Box::new(move |status, stream| {
                            let icon = if status.is_ok() {
                                stream
                                    .as_ref()
                                    .and_then(|s| read_stream_capped(s, MAX_FAVICON_BYTES))
                                    .and_then(|bytes| encode_favicon(&bytes))
                            } else {
                                None
                            };
                            update_favicon(&h, &t, instance, req_gen, icon);
                            Ok(())
                        })),
                    );
                    Ok(())
                })),
                &mut token,
            );
        }
        let (handle, tab) = (app.clone(), id.clone());
        let course = Course::follow(&core)?;
        let going = course.clone();
        trust::watch(&core)?;
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |sender, args| {
                if let Some(a) = args {
                    let mut uri = PWSTR::null();
                    a.Uri(&mut uri)?;
                    let uri = take_pwstr(uri);
                    // The view itself has refused these already.
                    let Ok(next) = web_url(&uri) else {
                        a.SetCancel(true)?;
                        if is_current(&handle, &tab, instance) {
                            let (mut from, mut user) = (PWSTR::null(), BOOL::default());
                            if let Some(page) = sender {
                                page.Source(&mut from)?;
                            }
                            a.IsUserInitiated(&mut user)?;
                            outside::asked(&handle, &tab, uri, &take_pwstr(from), user.as_bool());
                        }
                        return Ok(());
                    };
                    let mut cancel = BOOL::default();
                    a.Cancel(&mut cancel)?;
                    if cancel.as_bool() {
                        return Ok(());
                    }
                    crate::site::cancel_prompts_for_tab(&handle, &tab);
                    going.begins(&a)?;
                    update_instance(&handle, &tab, instance, |p| {
                        p.loading = true;
                        p.warning = false;
                        p.error = None;
                        p.last_history_url = None;
                        p.navigation = p.navigation.wrapping_add(1);
                        if !same_origin(&p.url, next.as_str()) {
                            p.favicon = None;
                            p.favicon_gen = p.favicon_gen.wrapping_add(1);
                        }
                    });
                }
                Ok(())
            })),
            &mut token,
        )?;
        // SmartScreen's "Close page" button calls window.close(); close the tab cleanly
        // instead of leaving an empty tab behind after wry destroys the container HWND.
        let (handle, tab) = (app.clone(), id.clone());
        core.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                if is_current(&handle, &tab, instance) {
                    tell_about(&handle, &tab, "browser:close", json!({"tabId": tab}));
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.clone());
        core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(s) = sender {
                    let (mut back, mut next) = (BOOL::default(), BOOL::default());
                    s.CanGoBack(&mut back)?;
                    s.CanGoForward(&mut next)?;
                    let mut uri = PWSTR::null();
                    s.Source(&mut uri)?;
                    let url = web_url(&take_pwstr(uri));
                    let mut spa_nav = false;
                    update_instance(&handle, &tab, instance, |p| {
                        p.can_go_back = back.as_bool();
                        p.can_go_forward = next.as_bool();
                        p.navigation = p.navigation.wrapping_add(1);
                        if let Ok(url) = url {
                            let next_url: String = url.into();
                            if !p.loading && !p.warning && p.url != next_url {
                                spa_nav = true;
                            }
                            p.url = next_url;
                        }
                    });
                    if spa_nav {
                        record_history_visit(&handle, &tab, instance);
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.clone());
        let course_done = course.clone();
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
                if let (Some(s), Some(a)) = (sender, args) {
                    // A new view opens on about:blank, which may finish after this is
                    // listening. That is not the page: it must not use up the place to
                    // return to, nor count as loaded or visited.
                    let mut uri = PWSTR::null();
                    s.Source(&mut uri)?;
                    if web_url(&take_pwstr(uri)).is_err() {
                        return Ok(());
                    }
                    let Some(outcome) = course.ends(&a, smart_screen)? else {
                        return Ok(());
                    };
                    match outcome {
                        Outcome::Ok { loaded } => {
                            finish_normal_load(&s, &handle, &tab, instance, loaded)?;
                        }
                        Outcome::Error(err) => {
                            update_instance(&handle, &tab, instance, |p| {
                                p.loading = false;
                                p.warning = false;
                                p.error = Some(err);
                            });
                        }
                        Outcome::MaybeWarning {
                            nav_id,
                            loaded_if_not_warning,
                        } => {
                            let probe = windows_core::HSTRING::from(SMARTSCREEN_PROBE_JS);
                            let (h, t, core_probe, course_probe) =
                                (handle.clone(), tab.clone(), s.clone(), course_done.clone());
                            let scheduled = s.ExecuteScript(
                                &probe,
                                &ExecuteScriptCompletedHandler::create(Box::new(
                                    move |status, result| {
                                        if !course_probe.is_current(nav_id)
                                            || !is_current(&h, &t, instance)
                                        {
                                            return Ok(());
                                        }
                                        if status.is_ok() && is_smartscreen_probe_positive(&result)
                                        {
                                            update_instance(&h, &t, instance, |p| {
                                                p.loading = false;
                                                p.warning = true;
                                                p.title.clear();
                                                p.error = None;
                                                p.pdf = false;
                                                p.favicon = None;
                                                p.favicon_gen = p.favicon_gen.wrapping_add(1);
                                            });
                                            undo_recent_warning_history(&h, &t, instance);
                                        } else {
                                            finish_normal_load(
                                                &core_probe,
                                                &h,
                                                &t,
                                                instance,
                                                loaded_if_not_warning,
                                            )?;
                                        }
                                        Ok(())
                                    },
                                )),
                            );
                            if scheduled.is_err() {
                                finish_normal_load(
                                    &s,
                                    &handle,
                                    &tab,
                                    instance,
                                    loaded_if_not_warning,
                                )?;
                            }
                        }
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (handle, tab) = (app.clone(), id.clone());
        core.cast::<ICoreWebView2_8>()?
            .add_IsDocumentPlayingAudioChanged(
                &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(s) = sender {
                        let mut audio = BOOL::default();
                        s.cast::<ICoreWebView2_8>()?
                            .IsDocumentPlayingAudio(&mut audio)?;
                        let audible = audio.as_bool();
                        let mut hidden = false;
                        update_instance(&handle, &tab, instance, |p| {
                            p.audible = audible;
                            hidden = p.hidden.is_some();
                        });
                        if hidden {
                            let low = !audible && save_memory_enabled(&handle);
                            set_memory_low(&s, low);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(a) = args {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    a.ProcessFailedKind(&mut kind)?;
                    if matches!(
                        kind,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    ) {
                        update_instance(&app, &id, instance, |p| {
                            p.loading = false;
                            p.drawn = false;
                            p.error = Some(error("crash", "The page stopped working."))
                        })
                    } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
                        && is_current(&app, &id, instance)
                    {
                        tell_about(&app, &id, "browser:hangs", json!({ "tabId": id }));
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    })
}

/// Learns when a page first puts something on the screen, and then listens no longer.
unsafe fn watch_paint(core: &ICoreWebView2, app: &AppHandle, id: &str, instance: u64) -> Com {
    let events = core.GetDevToolsProtocolEventReceiver(w!("Page.lifecycleEvent"))?;
    let (app, id) = (app.clone(), id.to_owned());
    events.add_DevToolsProtocolEventReceived(
        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |sender, args| {
            let (Some(core), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut raw = PWSTR::null();
            args.ParameterObjectAsJson(&mut raw)?;
            let event: Value = serde_json::from_str(&take_pwstr(raw)).unwrap_or_default();
            // The empty page that every view opens with has nothing to paint.
            if event["name"] != "firstPaint" {
                return Ok(());
            }
            update_instance(&app, &id, instance, |p| p.drawn = true);
            core.CallDevToolsProtocolMethod(
                w!("Page.setLifecycleEventsEnabled"),
                w!("{\"enabled\":false}"),
                None,
            )
        })),
        &mut 0,
    )?;
    core.CallDevToolsProtocolMethod(
        w!("Page.setLifecycleEventsEnabled"),
        w!("{\"enabled\":true}"),
        None,
    )
}

unsafe fn finish_normal_load(
    core: &ICoreWebView2,
    app: &AppHandle,
    tab: &str,
    instance: u64,
    loaded: bool,
) -> Com {
    let mut scroll = 0.;
    update_instance(app, tab, instance, |p| {
        p.loading = false;
        // One without anything to see, or a PDF, never says that it has painted.
        p.drawn = true;
        if loaded {
            p.warning = false;
            p.error = None;
            scroll = std::mem::take(&mut p.restore);
            p.returning = (scroll > 0.).then(|| Instant::now() + RETURNING);
        }
    });
    if loaded {
        note_kind(core, app, tab, instance)?;
        record_history_visit(app, tab, instance);
    }
    if scroll > 0. {
        let js = windows_core::HSTRING::from(return_to(scroll));
        core.ExecuteScript(&js, None)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_end_of_a_page_that_was_left_says_nothing_about_the_next() {
        let aborted = COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED;
        let unknown = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        let canceled = COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED;
        let auth = COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED;
        let course = Course::default();
        course.set_out(1);
        course.arrived(1, Shown::Page);
        course.set_out(2);
        assert_eq!(course.outcome(1, aborted, 0, true), None);
        // A download, or a page that was stopped, leaves what was on screen as it was.
        assert_eq!(
            course.outcome(2, aborted, 0, true),
            Some(Outcome::Ok { loaded: false })
        );
        // A line that broke puts the browser's own page there, and that is trouble.
        course.arrived(2, Shown::Trouble);
        assert!(matches!(
            course.outcome(2, aborted, 0, true),
            Some(Outcome::Error(_))
        ));
        // Empty 404/500 pages have IsErrorPage=true with UNKNOWN, but report a real HTTP status:
        // they must never be flagged as SmartScreen warnings.
        assert_eq!(
            course.outcome(2, unknown, 404, true),
            Some(Outcome::Ok { loaded: true })
        );
        assert_eq!(
            course.outcome(2, unknown, 500, true),
            Some(Outcome::Ok { loaded: true })
        );
        // SmartScreen (or an engine error like ERR_UNSAFE_PORT) has IsErrorPage=true, UNKNOWN/CANCELED,
        // and http_status == 0: only when SmartScreen was on at startup do we probe the document.
        assert_eq!(
            course.outcome(2, unknown, 0, true),
            Some(Outcome::MaybeWarning {
                nav_id: 2,
                loaded_if_not_warning: true
            })
        );
        assert_eq!(
            course.outcome(2, canceled, 0, true),
            Some(Outcome::MaybeWarning {
                nav_id: 2,
                loaded_if_not_warning: false
            })
        );
        // When SmartScreen was off at startup, never treat anything as a warning.
        assert_eq!(
            course.outcome(2, unknown, 0, false),
            Some(Outcome::Ok { loaded: true })
        );
        assert_eq!(
            course.outcome(2, canceled, 0, false),
            Some(Outcome::Ok { loaded: false })
        );
        // Auth prompts leave the page alone.
        assert_eq!(
            course.outcome(2, auth, 401, true),
            Some(Outcome::Ok { loaded: false })
        );
        // Ordinary 200, 403, 404, and 500 pages with HTML bodies have Shown::Page: always loaded.
        course.arrived(2, Shown::Page);
        for code in [200, 403, 404, 500] {
            assert_eq!(
                course.outcome(2, unknown, code, true),
                Some(Outcome::Ok { loaded: true }),
                "HTTP {code} with body must load normally"
            );
        }
        // Once it is there, an image that never came does not take it away.
        assert_eq!(
            course.outcome(2, aborted, 0, true),
            Some(Outcome::Ok { loaded: false })
        );
    }

    #[test]
    fn smartscreen_probe_requires_strict_true_answer() {
        assert!(is_smartscreen_probe_positive("true"));
        assert!(is_smartscreen_probe_positive(" true \n"));
        assert!(!is_smartscreen_probe_positive("false"));
        assert!(!is_smartscreen_probe_positive("null"));
        assert!(!is_smartscreen_probe_positive(""));
        assert!(!is_smartscreen_probe_positive("\"true\""));
    }
    #[test]
    fn capped_stream_reader_enforces_hard_limit() {
        unsafe {
            let small = vec![42u8; 1024];
            let stream = SHCreateMemStream(Some(&small)).unwrap();
            assert_eq!(read_stream_capped(&stream, MAX_FAVICON_BYTES), Some(small));

            let exact = vec![7u8; MAX_FAVICON_BYTES];
            let stream = SHCreateMemStream(Some(&exact)).unwrap();
            assert_eq!(read_stream_capped(&stream, MAX_FAVICON_BYTES), Some(exact));

            let oversized = vec![9u8; MAX_FAVICON_BYTES + 1];
            let stream = SHCreateMemStream(Some(&oversized)).unwrap();
            assert_eq!(read_stream_capped(&stream, MAX_FAVICON_BYTES), None);
        }
    }
}
