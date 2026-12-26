//! WebView2 request blocking. The handler runs on the page thread and must not wait.
use super::{engine::request_type_from_context, tally, Decision, Shield};
use crate::UI_WEBVIEW;
use std::{cell::RefCell, collections::HashMap, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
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
            inject(&handle, &tab, &sender, &url);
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

struct ScriptSlot {
    id: Option<String>,
    generation: u64,
}

thread_local! {
    static SCRIPTS: RefCell<HashMap<String, ScriptSlot>> = RefCell::new(HashMap::new());
    static PENDING: RefCell<HashMap<String, PendingNav>> = RefCell::new(HashMap::new());
}

unsafe fn inject(app: &AppHandle, id: &str, core: &ICoreWebView2, url: &str) {
    let Some(shield) = app.try_state::<Shield>() else {
        return;
    };
    let generation = SCRIPTS.with(|m| {
        let mut map = m.borrow_mut();
        let slot = map.entry(id.to_owned()).or_insert(ScriptSlot {
            id: None,
            generation: 0,
        });
        slot.generation = slot.generation.saturating_add(1);
        if let Some(old) = slot.id.take() {
            let wide = HSTRING::from(old);
            let _ = core.RemoveScriptToExecuteOnDocumentCreated(PCWSTR(wide.as_ptr()));
        }
        slot.generation
    });
    if !shield.on() {
        return;
    }
    if let Ok(origin) = crate::site::normalize_origin(url) {
        if !origin.is_empty() && !shield.site_blocked(&origin) {
            return;
        }
    }
    let script = shield.engine().page_script(url);
    let core_add = core.clone();
    let id_owned = id.to_owned();
    let wide = HSTRING::from(script);
    let _ = core.AddScriptToExecuteOnDocumentCreated(
        PCWSTR(wide.as_ptr()),
        &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, sid| {
            SCRIPTS.with(|m| {
                let mut map = m.borrow_mut();
                if let Some(slot) = map.get_mut(&id_owned) {
                    if slot.generation == generation {
                        slot.id = Some(sid);
                    } else {
                        let wide = HSTRING::from(sid);
                        let _ = unsafe {
                            core_add.RemoveScriptToExecuteOnDocumentCreated(PCWSTR(wide.as_ptr()))
                        };
                    }
                }
            });
            Ok(())
        })),
    );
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
            let (mime, body) = empty_for(context);
            answer(core, args, 200, mime, &body)?;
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
    let tracker = tally::tracker_of(url, page_url);
    let first = shield.note_block(id, &tracker) == 1;
    if shield.tally.add(&tracker) {
        tally::write_later(app);
    }
    if first {
        let _ = app.emit_to(UI_WEBVIEW, "shield:page", shield.page(id));
    } else if shield.tell(id) {
        let (app, id) = (app.clone(), id.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(TELL_EVERY);
            let shield = app.state::<Shield>();
            shield.told(&id);
            let _ = app.emit_to(UI_WEBVIEW, "shield:page", shield.page(&id));
        });
    }
}

fn same_page(a: &str, b: &str) -> bool {
    fn strip(url: &str) -> &str {
        url.split('#').next().unwrap_or(url).trim_end_matches('/')
    }
    !a.is_empty() && strip(a).eq_ignore_ascii_case(strip(b))
}

fn empty_for(context: COREWEBVIEW2_WEB_RESOURCE_CONTEXT) -> (&'static str, Vec<u8>) {
    match context {
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => ("application/javascript", b";".to_vec()),
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => ("text/css", Vec::new()),
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => (
            "image/gif",
            b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;".to_vec(),
        ),
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => {
            ("text/html", b"<!doctype html><title></title>".to_vec())
        }
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => ("font/woff2", Vec::new()),
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => ("application/octet-stream", Vec::new()),
        _ => ("text/plain", Vec::new()),
    }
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
