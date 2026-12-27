//! What the lock says about a site: its connection, what it keeps here, and the sites the person
//! went on to although their certificate could not be verified.

use super::{native, view, web_url, AppError, Browser, Result};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[cfg_attr(not(feature = "cef"), path = "trust/view.rs")]
#[cfg_attr(feature = "cef", path = "../cef/trust.rs")]
mod engine;
#[cfg(not(feature = "cef"))]
pub(super) use engine::watch;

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

#[tauri::command(async)]
pub fn browser_site(app: AppHandle, id: String) -> Result<Kept> {
    let cookies = engine::cookies(&view(&app, &id)?)?;
    Ok(Kept { cookies })
}

/// Forgets everything the site keeps on this computer, and loads its page again.
#[tauri::command(async)]
pub fn browser_clear_site(app: AppHandle, id: String) -> Result<()> {
    let w = view(&app, &id)?;
    engine::forget_cookies(&w)?;
    let what = json!({ "origin": origin(w.url()?.as_str()), "storageTypes": "all" });
    let end = Instant::now() + Duration::from_secs(10);
    native::call_cdp(&w, "Storage.clearDataForOrigin", &what, end, 1024)?;
    w.reload()?;
    Ok(())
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
