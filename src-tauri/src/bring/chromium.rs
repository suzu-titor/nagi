//! Chrome, and the many browsers made from it.
use super::{copied, Mark, Result, Visit, MOST_VISITS};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Chrome counts microseconds from 1601.
const BEFORE_1970_MS: i64 = 11_644_473_600_000;
fn ms(chrome: i64) -> i64 {
    (chrome / 1000 - BEFORE_1970_MS).max(0)
}

fn json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Folder name, the person's name for it, and where it is.
pub fn profiles(base: &Path, alone: bool) -> Vec<(String, String, PathBuf)> {
    let is_one = |p: &Path| p.join("Bookmarks").is_file() || p.join("History").is_file();
    let state = json(&base.join("Local State")).unwrap_or_default();
    let mut all: Vec<_> = fs::read_dir(base)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| is_one(&e.path()))
        .filter_map(|e| e.file_name().into_string().ok().map(|n| (n, e.path())))
        .filter(|(name, _)| name != "System Profile" && name != "Guest Profile")
        .map(|(name, path)| {
            let known = state["profile"]["info_cache"][&name]["name"].as_str();
            let shown = known.unwrap_or(&name).to_owned();
            (name, shown, path)
        })
        .collect();
    if alone && is_one(base) {
        all.push((".".into(), "Default".into(), base.to_owned()));
    }
    all.sort_by_key(|(name, ..)| (name != "Default", name.clone()));
    all
}

fn walk(node: &Value, folder: &mut Vec<String>, into: &mut Vec<Mark>) {
    let text = |key: &str| node[key].as_str().unwrap_or_default().to_owned();
    if node["type"] == "url" {
        into.push(Mark {
            folder: folder.clone(),
            url: text("url"),
            title: text("name"),
            made_at: ms(text("date_added").parse().unwrap_or(0)),
        });
        return;
    }
    folder.push(text("name"));
    children(node, folder, into);
    folder.pop();
}
fn children(node: &Value, folder: &mut Vec<String>, into: &mut Vec<Mark>) {
    if folder.len() > super::MAX_DEPTH {
        return;
    }
    for child in node["children"].as_array().into_iter().flatten() {
        walk(child, folder, into);
    }
}

/// The bar and the other roots are no folders of the person's, so they give no name.
pub fn marks(profile: &Path) -> Result<Vec<Mark>> {
    let mut all = Vec::new();
    // Signed in, Chrome keeps those of the account in a file of their own.
    for file in ["Bookmarks", "AccountBookmarks"] {
        let Some(saved) = json(&profile.join(file)) else {
            continue;
        };
        for root in ["bookmark_bar", "other", "synced"] {
            children(&saved["roots"][root], &mut Vec::new(), &mut all);
        }
    }
    all.retain(|m| m.url.starts_with("http"));
    Ok(all)
}

pub fn visits(profile: &Path, since: i64) -> Result<Vec<Visit>> {
    let file = profile.join("History");
    if !file.is_file() {
        return Ok(Vec::new());
    }
    let copy = copied(&file)?;
    let mut ask = copy.conn.prepare(
        "SELECT url, title, last_visit_time, visit_count FROM urls
         WHERE hidden = 0 AND last_visit_time > ? AND url LIKE 'http%'
         ORDER BY last_visit_time DESC LIMIT ?",
    )?;
    let from = (since + BEFORE_1970_MS) * 1000;
    let rows = ask.query_map((from, MOST_VISITS as i64), |r| {
        Ok(Visit {
            url: r.get(0)?,
            title: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            at: ms(r.get(2)?),
            times: r.get(3)?,
        })
    })?;
    // A row that is not what it should be is left out, not the whole history.
    Ok(rows.flatten().collect())
}
