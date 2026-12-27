//! WebView2 request blocking. The handler runs on the page thread and must not wait.
use super::{engine::request_type_from_context, tally, Decision, Shield};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    sync::mpsc,
    time::Duration,
};
use tauri::{AppHandle, Manager, Webview};
use webview2_com::{
    take_pwstr, AddScriptToExecuteOnDocumentCreatedCompletedHandler,
    Microsoft::Web::WebView2::Win32::*, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, WebResourceRequestedEventHandler,
};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows_core::{w, Interface, HSTRING, PCWSTR, PWSTR};

/// How often the number beside the shield moves while a page loads.
const TELL_EVERY: Duration = Duration::from_millis(80);

/// Hooks request blocking and cosmetic injection on one page.
///
/// # Safety
/// `core` must be the WebView2 instance for this page, used on its STA thread.
pub unsafe fn attach(core: &ICoreWebView2, app: AppHandle, id: String) -> windows_core::Result<()> {
    if let Ok(wv22) = core.cast::<ICoreWebView2_22>() {
        wv22.AddWebResourceRequestedFilterWithRequestSourceKinds(
            w!("*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;
    } else {
        core.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
    }
    let handle = app.clone();
    let tab_req = id.clone();
    core.add_WebResourceRequested(
        &WebResourceRequestedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            decide(&handle, &tab_req, &sender, &args)
        })),
        &mut 0,
    )?;
    let handle = app.clone();
    let tab = id.clone();
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let url = take_pwstr(uri);
            let mut nav_id = 0u64;
            let _ = args.NavigationId(&mut nav_id);
            PENDING.with(|m| {
                m.borrow_mut().insert(
                    tab.clone(),
                    PendingNav {
                        uri: url.clone(),
                        navigation_id: nav_id,
                    },
                );
            });
            if let Some(shield) = handle.try_state::<Shield>() {
                shield.note_page(&tab, &url);
            }
            let ready = SCRIPTS.with(|m| {
                let mut map = m.borrow_mut();
                let first = map.get_mut(&tab).and_then(|slot| slot.first.take());
                first.is_some_and(|first| same_page(&first, &url))
            });
            if !ready {
                inject(&handle, &tab, &sender, &url, None);
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let handle = app.clone();
    let tab = id.clone();
    core.add_FrameNavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            inject_frame(&handle, &tab, &sender, &take_pwstr(uri));
            Ok(())
        })),
        &mut 0,
    )?;
    let tab = id.clone();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut nav_id = 0u64;
            let _ = args.NavigationId(&mut nav_id);
            PENDING.with(|m| {
                let mut map = m.borrow_mut();
                if map
                    .get(&tab)
                    .is_some_and(|pending| pending.navigation_id == nav_id)
                {
                    map.remove(&tab);
                }
            });
            Ok(())
        })),
        &mut 0,
    )?;
    Ok(())
}

#[derive(Clone)]
struct PendingNav {
    uri: String,
    navigation_id: u64,
}

#[derive(Default)]
struct ScriptSlot {
    ids: Vec<String>,
    generation: u64,
    /// The sites of the frames that have theirs already.
    frames: HashSet<String>,
    /// The page a new view is about to open, when its scripts are in place already.
    first: Option<String>,
}

thread_local! {
    static SCRIPTS: RefCell<HashMap<String, ScriptSlot>> = RefCell::new(HashMap::new());
    static PENDING: RefCell<HashMap<String, PendingNav>> = RefCell::new(HashMap::new());
}

pub(crate) fn forget_private(id: &str) {
    PENDING.with(|m| m.borrow_mut().remove(id));
    SCRIPTS.with(|m| m.borrow_mut().remove(id));
}

/// Whether Mist works on the page at this address.
fn works_on(shield: &Shield, url: &str) -> bool {
    shield.on()
        && crate::site::normalize_origin(url).map_or(true, |origin| {
            origin.is_empty() || shield.site_blocked(&origin)
        })
}

/// Puts the scripts for the first page of a new view in place and waits until they are. While a
/// view is that young, scripts given to it as the page starts to load come too late for it.
pub fn prepare(w: &Webview, app: &AppHandle, id: &str, url: &str) {
    let (done, all_done) = mpsc::channel();
    let (app, id, url) = (app.clone(), id.to_owned(), url.to_owned());
    let asked = w.with_webview(move |platform| unsafe {
        if let Ok(core) = platform.controller().CoreWebView2() {
            inject(&app, &id, &core, &url, Some(done));
            SCRIPTS.with(|m| m.borrow_mut().entry(id).or_default().first = Some(url));
        }
    });
    if asked.is_ok() {
        // Nobody sends anything: it ends when the last script has let go of its end. A page
        // that would have to wait longer opens without them.
        let _ = all_done.recv_timeout(Duration::from_millis(800));
    }
}

unsafe fn inject(
    app: &AppHandle,
    id: &str,
    core: &ICoreWebView2,
    url: &str,
    done: Option<mpsc::Sender<()>>,
) {
    let Some(shield) = app.try_state::<Shield>() else {
        return;
    };
    let (generation, old) = SCRIPTS.with(|m| {
        let mut map = m.borrow_mut();
        let slot = map.entry(id.to_owned()).or_default();
        slot.generation = slot.generation.saturating_add(1);
        slot.frames.clear();
        (slot.generation, std::mem::take(&mut slot.ids))
    });
    for old in old {
        let _ = core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(old));
    }
    if works_on(&shield, url) {
        for script in shield.engine().page_scripts(url) {
            add_script(core, id, generation, script, done.clone());
        }
    }
}

/// A frame of another site, such as a video in an article, has rules of its own.
unsafe fn inject_frame(app: &AppHandle, id: &str, core: &ICoreWebView2, url: &str) {
    let Some(shield) = app.try_state::<Shield>() else {
        return;
    };
    let page = shield.page_url(id);
    if !works_on(&shield, &page) {
        return;
    }
    let host = |url: &str| {
        let url = url::Url::parse(url).ok()?;
        url.host_str().map(str::to_owned)
    };
    let Some(frame) = host(url).filter(|frame| Some(frame) != host(&page).as_ref()) else {
        return;
    };
    let generation = SCRIPTS.with(|m| {
        let mut map = m.borrow_mut();
        let slot = map.entry(id.to_owned()).or_default();
        // A page can go on making frames, and each script stays until the page goes.
        let new = slot.frames.len() < 64 && slot.frames.insert(frame);
        new.then_some(slot.generation)
    });
    if let Some(generation) = generation {
        for script in shield.engine().frame_scripts(url) {
            add_script(core, id, generation, script, None);
        }
    }
}

/// Stays until the page goes elsewhere. One that is only ready after that goes at once.
unsafe fn add_script(
    core: &ICoreWebView2,
    id: &str,
    generation: u64,
    script: String,
    done: Option<mpsc::Sender<()>>,
) {
    let (again, id) = (core.clone(), id.to_owned());
    let _ = core.AddScriptToExecuteOnDocumentCreated(
        &HSTRING::from(script),
        &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, sid| {
            let _done = &done;
            let late = SCRIPTS.with(|m| match m.borrow_mut().get_mut(&id) {
                Some(slot) if slot.generation == generation => {
                    slot.ids.push(sid.clone());
                    false
                }
                _ => true,
            });
            if late {
                let _ =
                    unsafe { again.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(sid)) };
            }
            Ok(())
        })),
    );
}

/// Takes the empty box of a stopped frame off the page.
unsafe fn take_away(core: &ICoreWebView2, url: &str) {
    let Ok(url) = serde_json::to_string(url) else {
        return;
    };
    let script = format!(
        "((u) => {{ for (const f of document.querySelectorAll(\"iframe\")) if (f.src === u) \
         f.style.setProperty(\"display\", \"none\", \"important\"); }})({url})"
    );
    let _ = core.ExecuteScript(&HSTRING::from(script), None);
}

unsafe fn decide(
    app: &AppHandle,
    id: &str,
    core: &ICoreWebView2,
    args: &ICoreWebView2WebResourceRequestedEventArgs,
) -> windows_core::Result<()> {
    let Some(shield) = app.try_state::<Shield>() else {
        return Ok(());
    };
    let request = args.Request()?;
    let mut uri_ptr = PWSTR::null();
    request.Uri(&mut uri_ptr)?;
    let url = take_pwstr(uri_ptr);
    if url.is_empty() || url.starts_with("data:") || url.starts_with("blob:") {
        return Ok(());
    }
    let mut method_ptr = PWSTR::null();
    request.Method(&mut method_ptr)?;
    let method = take_pwstr(method_ptr);
    let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_OTHER;
    args.ResourceContext(&mut context)?;

    let mut source_ptr = PWSTR::null();
    core.Source(&mut source_ptr)?;
    let source = take_pwstr(source_ptr);
    let pending = PENDING.with(|m| m.borrow().get(id).cloned());
    let noted = shield.page_url(id);
    let main_document = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
        && (pending
            .as_ref()
            .is_some_and(|nav| same_page(&url, &nav.uri))
            || same_page(&url, &source)
            || source.is_empty()
            || source == "about:blank");

    if main_document {
        shield.note_page(id, &url);
        return Ok(());
    }

    let page_url = document_url(pending.as_ref(), &noted, &source, &request, &url);
    let origin = crate::site::normalize_origin(&page_url).unwrap_or_default();
    if !origin.is_empty() && !shield.site_blocked(&origin) {
        return Ok(());
    }
    if !shield.on() {
        return Ok(());
    }

    let kind = request_type_from_context(context.0 as u32);
    let engine = shield.engine();
    match engine.decide(&url, &page_url, kind, &method, false) {
        Decision::Allow => Ok(()),
        Decision::Rewrite { url: next } => {
            if http_url(&next) {
                let wide = HSTRING::from(next);
                request.SetUri(PCWSTR(wide.as_ptr()))
            } else {
                Ok(())
            }
        }
        Decision::Block => {
            if context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT {
                answer(
                    core,
                    args,
                    200,
                    "text/html",
                    b"<!doctype html><title></title>",
                )?;
                take_away(core, &url);
            } else {
                // Lists count on a stopped request failing, as it does in other browsers: a
                // page then takes the way it has for that. WebView2 has no way to refuse a
                // request, but the engine refuses this port before it asks anybody.
                request.SetUri(w!("https://0.0.0.0:1/"))?;
            }
            stopped(app, &shield, id, &url, &page_url);
            Ok(())
        }
        Decision::Redirect { body, mime } => {
            answer(core, args, 200, &mime, &body)?;
            stopped(app, &shield, id, &url, &page_url);
            Ok(())
        }
    }
}

fn document_url(
    pending: Option<&PendingNav>,
    noted: &str,
    source: &str,
    request: &ICoreWebView2WebResourceRequest,
    fallback: &str,
) -> String {
    if let Some(nav) = pending {
        if !nav.uri.is_empty() {
            return nav.uri.clone();
        }
    }
    if !noted.is_empty() {
        return noted.to_owned();
    }
    if let Some(referer) = referer_of(request) {
        if !referer.is_empty() {
            return referer;
        }
    }
    if !source.is_empty()
        && source != "about:blank"
        && (noted.is_empty() || same_page(source, noted))
    {
        return source.to_owned();
    }
    fallback.to_owned()
}

fn referer_of(request: &ICoreWebView2WebResourceRequest) -> Option<String> {
    unsafe {
        let headers = request.Headers().ok()?;
        let mut value = PWSTR::null();
        headers.GetHeader(w!("Referer"), &mut value).ok()?;
        let text = take_pwstr(value);
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
}

fn http_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

/// Counts a stopped request and lets the interface know, a few times a second at most. The last
/// number always arrives.
fn stopped(app: &AppHandle, shield: &Shield, id: &str, url: &str, page_url: &str) {
    // Nothing about an incognito page is counted or told.
    if id.starts_with("private-") {
        return;
    }
    let tracker = tally::tracker_of(url, page_url);
    let first = shield.note_block(id, &tracker) == 1;
    if shield.tally.add(&tracker) {
        tally::write_later(app);
    }
    if first {
        crate::windowing::tell(app, "shield:page", shield.page(id));
    } else if shield.tell(id) {
        let (app, id) = (app.clone(), id.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(TELL_EVERY);
            let shield = app.state::<Shield>();
            shield.told(&id);
            crate::windowing::tell(&app, "shield:page", shield.page(&id));
        });
    }
}

fn same_page(a: &str, b: &str) -> bool {
    fn strip(url: &str) -> &str {
        url.split('#').next().unwrap_or(url).trim_end_matches('/')
    }
    !a.is_empty() && strip(a).eq_ignore_ascii_case(strip(b))
}

unsafe fn answer(
    core: &ICoreWebView2,
    args: &ICoreWebView2WebResourceRequestedEventArgs,
    status: i32,
    mime: &str,
    body: &[u8],
) -> windows_core::Result<()> {
    let env = core.cast::<ICoreWebView2_2>()?.Environment()?;
    let stream = SHCreateMemStream(Some(body));
    let headers = HSTRING::from(format!("Content-Type: {mime}\r\nCache-Control: no-store"));
    let response =
        env.CreateWebResourceResponse(stream.as_ref(), status, w!("OK"), PCWSTR(headers.as_ptr()))?;
    args.SetResponse(&response)
}
