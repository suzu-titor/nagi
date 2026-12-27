//! What a page's address keeps here, on Chromium. Its certificate is asked about in `page.rs`.
use super::Result;
use crate::browser::{failed, native::call_cdp};
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};
use tauri::Webview;

fn soon() -> Instant {
    Instant::now() + Duration::from_secs(3)
}

/// The cookies the page in this tab is sent.
fn sent(w: &Webview) -> Result<Vec<Value>> {
    let what = json!({ "urls": [w.url()?.as_str()] });
    let mut said = call_cdp(w, "Network.getCookies", &what, soon(), 4 * 1024 * 1024)?;
    match said["cookies"].take() {
        Value::Array(all) => Ok(all),
        _ => Err(failed()),
    }
}

pub(super) fn cookies(w: &Webview) -> Result<u32> {
    Ok(sent(w)?.len() as u32)
}

pub(super) fn forget_cookies(w: &Webview) -> Result<()> {
    for cookie in sent(w)? {
        let mut which = Map::new();
        for part in ["name", "domain", "path", "partitionKey"] {
            if let Some(value) = cookie.get(part) {
                which.insert(part.into(), value.clone());
            }
        }
        call_cdp(w, "Network.deleteCookies", &which.into(), soon(), 1024)?;
    }
    Ok(())
}
