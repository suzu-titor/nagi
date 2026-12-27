//! What the lock says about a site: its connection, what it keeps here, and the sites the person
//! went on to although their certificate could not be verified.

use super::{failed, native, view, web_url, AppError, Browser, Result};
use serde::Serialize;
use serde_json::json;
use std::{collections::HashSet, sync::mpsc, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{w, Interface, HSTRING, PWSTR};

/// Only until Nagi closes, and only for the address it was said about.
static ANYWAY: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn origin(url: &str) -> Option<String> {
    let url = web_url(url).ok()?;
    Some(url.origin().ascii_serialization())
}

/// Whether the person said to go on to this address without a certificate that holds.
pub(super) fn went_on(url: &str) -> bool {
    let all = ANYWAY.lock().unwrap_or_else(|e| e.into_inner());
    all.as_ref()
        .is_some_and(|all| origin(url).is_some_and(|o| all.contains(&o)))
}

/// Lets through what the person said yes to. Anything else stays refused.
pub(super) unsafe fn watch(core: &ICoreWebView2) -> windows_core::Result<()> {
    core.cast::<ICoreWebView2_14>()?
        .add_ServerCertificateErrorDetected(
            &ServerCertificateErrorDetectedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    let (mut uri, mut status) = (PWSTR::null(), Default::default());
                    args.RequestUri(&mut uri)?;
                    args.ErrorStatus(&mut status)?;
                    let uri = take_pwstr(uri);
                    if status != COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED && went_on(&uri)
                    {
                        args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW)?;
                    }
                }
                Ok(())
            })),
            &mut 0,
        )
}

/// The person goes on to the page that was refused for its certificate.
#[tauri::command(async)]
pub fn browser_go_anyway(app: AppHandle, id: String) -> Result<()> {
    let view = view(&app, &id)?;
    let refused = {
        let browser = app.state::<Browser>();
        let pages = browser.pages();
        pages.get(&id).and_then(|page| {
            let why = page.error.as_ref()?;
            (why["code"] == "tls").then(|| origin(&page.url)).flatten()
        })
    };
    let refused = refused.ok_or_else(|| {
        AppError::Invalid("This page is not held back by its certificate.".into())
    })?;
    ANYWAY
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_default()
        .insert(refused);
    view.reload()?;
    Ok(())
}

#[derive(Serialize)]
pub struct Kept {
    /// How many cookies this page's address gets, its own and its parent's.
    cookies: u32,
}

/// Runs `then` with the cookies the page in this tab is sent.
fn with_cookies<T: Send + 'static>(
    app: &AppHandle,
    id: &str,
    then: impl Fn(&ICoreWebView2CookieManager, &ICoreWebView2CookieList) -> windows_core::Result<T>
        + Send
        + 'static,
) -> Result<T> {
    let (tx, rx) = mpsc::channel();
    native::with_core(&view(app, id)?, move |core| unsafe {
        let mut uri = PWSTR::null();
        core.Source(&mut uri)?;
        let manager = core.cast::<ICoreWebView2_2>()?.CookieManager()?;
        let own = manager.clone();
        manager.GetCookies(
            &HSTRING::from(take_pwstr(uri)),
            &GetCookiesCompletedHandler::create(Box::new(move |status, list| {
                status?;
                if let Some(list) = list {
                    let _ = tx.send(then(&own, &list));
                }
                Ok(())
            })),
        )
    })?;
    rx.recv_timeout(Duration::from_secs(3))
        .ok()
        .and_then(|said| said.ok())
        .ok_or_else(failed)
}

#[tauri::command(async)]
pub fn browser_site(app: AppHandle, id: String) -> Result<Kept> {
    with_cookies(&app, &id, |_, list| {
        let mut cookies = 0;
        unsafe { list.Count(&mut cookies)? };
        Ok(Kept { cookies })
    })
}

/// Forgets everything the site keeps on this computer, and loads its page again.
#[tauri::command(async)]
pub fn browser_clear_site(app: AppHandle, id: String) -> Result<()> {
    with_cookies(&app, &id, |manager, list| unsafe {
        let mut count = 0;
        list.Count(&mut count)?;
        for at in 0..count {
            manager.DeleteCookie(&list.GetValueAtIndex(at)?)?;
        }
        Ok(())
    })?;
    let (tx, rx) = mpsc::channel();
    native::with_core(&view(&app, &id)?, move |core| unsafe {
        let mut uri = PWSTR::null();
        core.Source(&mut uri)?;
        let what = json!({ "origin": origin(&take_pwstr(uri)), "storageTypes": "all" });
        let page = core.clone();
        core.CallDevToolsProtocolMethod(
            w!("Storage.clearDataForOrigin"),
            &HSTRING::from(what.to_string()),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, _| {
                let _ = tx.send(status.is_ok());
                page.Reload()
            })),
        )
    })?;
    match rx.recv_timeout(Duration::from_secs(10)) {
        Ok(true) => Ok(()),
        _ => Err(failed()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn going_on_counts_for_one_address_only() {
        assert!(!went_on("https://boat.invalid/"));
        ANYWAY
            .lock()
            .unwrap()
            .get_or_insert_default()
            .insert(origin("https://boat.invalid/in").unwrap());
        assert!(went_on("https://boat.invalid/other?a=1"));
        for other in [
            "http://boat.invalid/",
            "https://boat.invalid:8443/",
            "https://www.boat.invalid/",
            "not an address",
        ] {
            assert!(!went_on(other), "{other}");
        }
    }
}
