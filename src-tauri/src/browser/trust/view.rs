//! Certificates and cookies on WebView2.
use super::{went_on, Result};
use crate::browser::{failed, native};
use std::{sync::mpsc, time::Duration};
use tauri::Webview;
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{Interface, HSTRING, PWSTR};

/// Lets through what the person said yes to. Anything else stays refused.
pub(in crate::browser) unsafe fn watch(core: &ICoreWebView2) -> windows_core::Result<()> {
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

/// Runs `then` with the cookies the page in this tab is sent.
fn with_cookies<T: Send + 'static>(
    w: &Webview,
    then: impl Fn(&ICoreWebView2CookieManager, &ICoreWebView2CookieList) -> windows_core::Result<T>
        + Send
        + 'static,
) -> Result<T> {
    let (tx, rx) = mpsc::channel();
    native::with_core(w, move |core| unsafe {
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

/// How many cookies this page's address gets.
pub(super) fn cookies(w: &Webview) -> Result<u32> {
    with_cookies(w, |_, list| {
        let mut cookies = 0;
        unsafe { list.Count(&mut cookies)? };
        Ok(cookies)
    })
}

pub(super) fn forget_cookies(w: &Webview) -> Result<()> {
    with_cookies(w, |manager, list| unsafe {
        let mut count = 0;
        list.Count(&mut count)?;
        for at in 0..count {
            manager.DeleteCookie(&list.GetValueAtIndex(at)?)?;
        }
        Ok(())
    })
}
