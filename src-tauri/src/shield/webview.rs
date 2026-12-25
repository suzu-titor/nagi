//! WebView2 request blocking. The handler runs on the page thread and must not wait.
use super::{engine::request_type_from_context, Decision, Shield};
use crate::UI_WEBVIEW;
use std::{cell::RefCell, collections::HashMap};
use tauri::{AppHandle, Emitter, Manager};
use webview2_com::{
    take_pwstr, AddScriptToExecuteOnDocumentCreatedCompletedHandler,
    Microsoft::Web::WebView2::Win32::*, NavigationStartingEventHandler,
    WebResourceRequestedEventHandler,
};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows_core::{w, Interface, HSTRING, PCWSTR, PWSTR};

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
            inject(&handle, &tab, &sender, &url);
            Ok(())
        })),
        &mut 0,
    )?;
    Ok(())
}

thread_local! {
    static SCRIPTS: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
}

unsafe fn inject(app: &AppHandle, id: &str, core: &ICoreWebView2, url: &str) {
    let Some(shield) = app.try_state::<Shield>() else {
        return;
    };
    if let Some(old) = SCRIPTS.with(|m| m.borrow_mut().remove(id)) {
        let wide = HSTRING::from(old);
        let _ = core.RemoveScriptToExecuteOnDocumentCreated(PCWSTR(wide.as_ptr()));
    }
    if !shield.on() {
        return;
    }
    if let Ok(origin) = crate::site::normalize_origin(url) {
        if !shield.site_blocked(&origin) {
            return;
        }
    }
    let script = shield.engine().page_script(url);
    let core = core.clone();
    let id = id.to_owned();
    let wide = HSTRING::from(script);
    let _ = core.AddScriptToExecuteOnDocumentCreated(
        PCWSTR(wide.as_ptr()),
        &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, sid| {
            SCRIPTS.with(|m| {
                m.borrow_mut().insert(id, sid);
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
    let main_document = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
        && (same_page(&url, &source) || source.is_empty() || source == "about:blank");

    if main_document {
        shield.note_page(id, &url);
        return Ok(());
    }

    let page_url = {
        let noted = shield.page(id).url;
        if !noted.is_empty() {
            noted
        } else if !source.is_empty() {
            source.clone()
        } else {
            url.clone()
        }
    };
    let origin = crate::site::normalize_origin(&page_url).unwrap_or_default();
    if !origin.is_empty() && !shield.site_blocked(&origin) {
        return Ok(());
    }
    if !shield.on() {
        return Ok(());
    }

    let kind = request_type_from_context(context.0 as u32);
    let engine = shield.engine();
    match engine.decide(&url, &source, kind, &method, false) {
        Decision::Allow => Ok(()),
        Decision::Rewrite { url: next } => {
            let wide = HSTRING::from(next);
            request.SetUri(PCWSTR(wide.as_ptr()))
        }
        Decision::Block => {
            let (mime, body) = empty_for(context);
            answer(core, args, 200, mime, &body)?;
            let blocked = shield.note_block(id);
            let _ = app.emit_to(
                UI_WEBVIEW,
                "shield:page",
                shield.page(id).with_blocked(blocked),
            );
            Ok(())
        }
        Decision::Redirect { body, mime } => {
            answer(core, args, 200, &mime, &body)?;
            let blocked = shield.note_block(id);
            let _ = app.emit_to(
                UI_WEBVIEW,
                "shield:page",
                shield.page(id).with_blocked(blocked),
            );
            Ok(())
        }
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
    let headers = HSTRING::from(format!(
        "Content-Type: {mime}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *"
    ));
    let response =
        env.CreateWebResourceResponse(stream.as_ref(), status, w!("OK"), PCWSTR(headers.as_ptr()))?;
    args.SetResponse(&response)
}

impl super::PageShield {
    fn with_blocked(mut self, blocked: u32) -> Self {
        self.blocked = blocked;
        self
    }
}
