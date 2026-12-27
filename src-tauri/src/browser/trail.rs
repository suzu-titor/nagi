//! The pages a tab has been to, and the browser's own print and save dialogs.

use super::{failed, native, view, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::mpsc, time::Duration};
use tauri::AppHandle;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{w, Interface, HSTRING};

#[derive(Debug, PartialEq, Serialize)]
pub struct Visited {
    /// The browser's own number for it.
    entry: i64,
    title: String,
    url: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Trail {
    /// Where the tab is now in `pages`.
    at: usize,
    pages: Vec<Visited>,
}

fn read(raw: &str) -> Option<Trail> {
    let said: Value = serde_json::from_str(raw).ok()?;
    let text = |page: &Value, key: &str| page[key].as_str().unwrap_or_default().to_owned();
    let pages = said["entries"].as_array()?.iter().map(|page| {
        Some(Visited {
            entry: page["id"].as_i64()?,
            title: text(page, "title"),
            url: text(page, "url"),
        })
    });
    let pages = pages.collect::<Option<Vec<_>>>()?;
    let at = usize::try_from(said["currentIndex"].as_i64()?).ok()?;
    (at < pages.len()).then_some(Trail { at, pages })
}

#[tauri::command(async)]
pub fn browser_trail(app: AppHandle, id: String) -> Result<Trail> {
    let (tx, rx) = mpsc::channel();
    native::with_core(&view(&app, &id)?, move |core| unsafe {
        core.CallDevToolsProtocolMethod(
            w!("Page.getNavigationHistory"),
            w!("{}"),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, raw| {
                let _ = tx.send(status.is_ok().then(|| read(&raw)).flatten());
                Ok(())
            })),
        )
    })?;
    rx.recv_timeout(Duration::from_secs(2))
        .ok()
        .flatten()
        .ok_or_else(failed)
}

#[tauri::command(async)]
pub fn browser_go_to(app: AppHandle, id: String, entry: i64) -> Result<()> {
    native::with_core(&view(&app, &id)?, move |core| unsafe {
        core.CallDevToolsProtocolMethod(
            w!("Page.navigateToHistoryEntry"),
            &HSTRING::from(json!({ "entryId": entry }).to_string()),
            None,
        )
    })
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Print,
    Save,
    Inspect,
}

/// Opens one of the browser's own windows about a page.
#[tauri::command(async)]
pub fn browser_tool(app: AppHandle, id: String, tool: Tool) -> Result<()> {
    native::with_core(&view(&app, &id)?, move |core| unsafe {
        match tool {
            Tool::Print => core
                .cast::<ICoreWebView2_16>()?
                .ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER),
            Tool::Save => core.cast::<ICoreWebView2_25>()?.ShowSaveAsUI(
                &ShowSaveAsUICompletedHandler::create(Box::new(|_, _| Ok(()))),
            ),
            Tool::Inspect => core.OpenDevToolsWindow(),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_way_a_tab_has_come_is_read_whole_or_not_at_all() {
        let page = |id: i64, url: &str| json!({ "id": id, "url": url, "title": "T" });
        let said = json!({ "currentIndex": 1, "entries": [page(4, "a:"), page(9, "b:")] });
        let trail = read(&said.to_string()).unwrap();
        assert_eq!((trail.at, trail.pages[1].entry), (1, 9));
        for broken in [
            json!({ "currentIndex": 2, "entries": [page(4, "a:")] }),
            json!({ "currentIndex": -1, "entries": [page(4, "a:")] }),
            json!({ "currentIndex": 0, "entries": [{ "url": "a:" }] }),
            json!({}),
        ] {
            assert_eq!(read(&broken.to_string()), None);
        }
    }
}
