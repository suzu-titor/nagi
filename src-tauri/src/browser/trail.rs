//! The pages a tab has been to, and the browser's own print and save dialogs.

use super::{
    failed,
    native::{self, call_cdp},
    view, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// Some addresses hold a whole picture.
const MOST: usize = 8 * 1024 * 1024;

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

fn read(said: &Value) -> Option<Trail> {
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
    let end = Instant::now() + Duration::from_secs(2);
    let method = "Page.getNavigationHistory";
    let said = call_cdp(&view(&app, &id)?, method, &json!({}), end, MOST)?;
    read(&said).ok_or_else(failed)
}

#[tauri::command(async)]
pub fn browser_go_to(app: AppHandle, id: String, entry: i64) -> Result<()> {
    let w = view(&app, &id)?;
    let end = Instant::now() + Duration::from_secs(2);
    let method = "Page.navigateToHistoryEntry";
    // It answers late where the page it leaves holds on. The way is taken all the same.
    let _ = call_cdp(&w, method, &json!({ "entryId": entry }), end, 1024);
    Ok(())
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
    native::tool(&view(&app, &id)?, tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_way_a_tab_has_come_is_read_whole_or_not_at_all() {
        let page = |id: i64, url: &str| json!({ "id": id, "url": url, "title": "T" });
        let said = json!({ "currentIndex": 1, "entries": [page(4, "a:"), page(9, "b:")] });
        let trail = read(&said).unwrap();
        assert_eq!((trail.at, trail.pages[1].entry), (1, 9));
        for broken in [
            json!({ "currentIndex": 2, "entries": [page(4, "a:")] }),
            json!({ "currentIndex": -1, "entries": [page(4, "a:")] }),
            json!({ "currentIndex": 0, "entries": [{ "url": "a:" }] }),
            json!({}),
        ] {
            assert_eq!(read(&broken), None);
        }
    }
}
