//! Filter lists: a small MIT list that ships with Nagi, and fuller lists fetched
//! at run time from their official addresses. uBlock's are its published copies, where the
//! parts that its sources only point to are already in place. GPL lists are never stored in the
//! repository or the program.
use super::{
    engine::{looks_like_list, List, ListInfo},
    helpers, http,
};
use crate::{
    error::{AppError, Result},
    store::now_ms,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};

/// Same cap as a download: cached lists, custom rules and engine files.
pub const LIMIT: usize = super::http::LIMIT;

/// How long a fetched list is kept before Nagi asks again.
pub const UPDATE_AFTER_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Copy)]
pub struct CatalogEntry {
    pub id: &'static str,
    pub title: &'static str,
    pub url: &'static str,
    pub licence: &'static str,
}

/// Official addresses. Nothing about the person or their pages is added.
pub const CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        id: "easylist",
        title: "EasyList",
        url: "https://easylist.to/easylist/easylist.txt",
        licence: "GPL-3.0 OR CC-BY-SA-3.0",
    },
    CatalogEntry {
        id: "easyprivacy",
        title: "EasyPrivacy",
        url: "https://easylist.to/easylist/easyprivacy.txt",
        licence: "GPL-3.0 OR CC-BY-SA-3.0",
    },
    CatalogEntry {
        id: "ublock-filters",
        title: "uBlock filters",
        url: "https://ublockorigin.github.io/uAssets/filters/filters.min.txt",
        licence: "GPL-3.0",
    },
    CatalogEntry {
        id: "ublock-privacy",
        title: "uBlock filters – Privacy",
        url: "https://ublockorigin.github.io/uAssets/filters/privacy.min.txt",
        licence: "GPL-3.0",
    },
    CatalogEntry {
        id: "ublock-badware",
        title: "uBlock filters – Badware risks",
        url: "https://ublockorigin.github.io/uAssets/filters/badware.min.txt",
        licence: "GPL-3.0",
    },
    CatalogEntry {
        id: "ublock-unbreak",
        title: "uBlock filters – Unbreak",
        url: "https://ublockorigin.github.io/uAssets/filters/unbreak.min.txt",
        licence: "GPL-3.0",
    },
    CatalogEntry {
        id: "ublock-quick-fixes",
        title: "uBlock filters – Quick fixes",
        url: "https://ublockorigin.github.io/uAssets/filters/quick-fixes.min.txt",
        licence: "GPL-3.0",
    },
    CatalogEntry {
        id: "peter-lowe",
        title: "Peter Lowe's ad and tracking server list",
        url: "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext",
        licence: "McRae GPL (fetched, not shipped)",
    },
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct SavedMeta {
    fetched_at: i64,
    bytes: usize,
    /// Where it came from. A list that has moved is fetched again.
    #[serde(default)]
    url: String,
}

pub fn shield_dir(data: &Path) -> PathBuf {
    data.join("shield")
}

pub fn lists_dir(data: &Path) -> PathBuf {
    shield_dir(data).join("lists")
}

pub fn engine_path(data: &Path) -> PathBuf {
    shield_dir(data).join("engine-2.bin")
}

pub fn custom_path(data: &Path) -> PathBuf {
    shield_dir(data).join("custom.txt")
}

fn meta_path(data: &Path, id: &str) -> PathBuf {
    lists_dir(data).join(format!("{id}.json"))
}

fn text_path(data: &Path, id: &str) -> PathBuf {
    lists_dir(data).join(format!("{id}.txt"))
}

pub fn offline() -> bool {
    std::env::var_os("NAGI_SHIELD_OFFLINE").is_some()
}

fn read_capped(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > LIMIT as u64 {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// Writes `*.tmp`, syncs, then replaces the destination.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));
    {
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

/// Reads cached lists that still look like filter lists. Damaged files are skipped.
pub fn load_cached(data: &Path) -> Vec<(CatalogEntry, String, SavedMetaPublic)> {
    let mut out = Vec::new();
    for entry in CATALOG {
        let Some(text) = read_capped(&text_path(data, entry.id)) else {
            continue;
        };
        if !looks_like_list(&text) {
            continue;
        }
        let meta = read_capped(&meta_path(data, entry.id))
            .and_then(|s| serde_json::from_str::<SavedMeta>(&s).ok())
            .unwrap_or(SavedMeta {
                fetched_at: 0,
                bytes: text.len(),
                url: String::new(),
            });
        out.push((
            *entry,
            text,
            SavedMetaPublic {
                fetched_at: meta.fetched_at,
            },
        ));
    }
    out
}

#[derive(Debug, Clone)]
pub struct SavedMetaPublic {
    pub fetched_at: i64,
}

pub fn load_custom(data: &Path) -> String {
    read_capped(&custom_path(data)).unwrap_or_default()
}

pub fn save_custom(data: &Path, text: &str) -> Result<()> {
    if text.len() > LIMIT {
        return Err(AppError::Invalid(
            "Those rules are larger than 8 MiB.".into(),
        ));
    }
    fs::create_dir_all(shield_dir(data))?;
    write_atomic(&custom_path(data), text.as_bytes())
}

pub fn info(data: &Path) -> Vec<ListInfo> {
    let mut rows = vec![ListInfo {
        id: "nagi-basic".into(),
        title: "Nagi basic protection".into(),
        source: "Ships with Nagi".into(),
        licence: "MIT".into(),
        fetched_at: None,
        bytes: super::engine::builtin_text().len(),
        shipped: true,
    }];
    let cached = load_cached(data);
    for entry in CATALOG {
        let found = cached.iter().find(|(e, _, _)| e.id == entry.id);
        rows.push(ListInfo {
            id: entry.id.into(),
            title: entry.title.into(),
            source: entry.url.into(),
            licence: entry.licence.into(),
            fetched_at: found.map(|(_, _, m)| m.fetched_at),
            bytes: found.map(|(_, t, _)| t.len()).unwrap_or(0),
            shipped: false,
        });
    }
    let kept = fs::metadata(helpers::path(data)).ok();
    rows.push(ListInfo {
        id: "ublock-helpers".into(),
        title: format!("uBlock Origin’s helper scripts {}", helpers::VERSION),
        source: helpers::URL.into(),
        licence: "GPL-3.0".into(),
        fetched_at: kept
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|d| i64::try_from(d.as_millis()).ok()),
        bytes: kept.map_or(0, |m| usize::try_from(m.len()).unwrap_or(0)),
        shipped: false,
    });
    rows
}

fn saved_from(data: &Path, id: &str) -> Option<String> {
    let raw = read_capped(&meta_path(data, id))?;
    Some(serde_json::from_str::<SavedMeta>(&raw).ok()?.url)
}

fn stale(data: &Path, id: &str, url: &str) -> bool {
    let Some(raw) = read_capped(&meta_path(data, id)) else {
        return true;
    };
    let Ok(meta) = serde_json::from_str::<SavedMeta>(&raw) else {
        return true;
    };
    meta.url != url || now_ms().saturating_sub(meta.fetched_at) > UPDATE_AFTER_MS
}

/// Writes a fetched list only if it looks whole. A cut-off or HTML page is refused.
pub fn accept_download(bytes: &[u8]) -> Result<String> {
    accept_download_against(bytes, None)
}

pub fn accept_download_against(bytes: &[u8], previous: Option<&str>) -> Result<String> {
    if bytes.len() > LIMIT {
        return Err(AppError::Invalid(
            "The filter list was damaged or incomplete.".into(),
        ));
    }
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|_| AppError::Invalid("The filter list was not text.".into()))?;
    if !looks_like_list(&text) || !text.ends_with('\n') {
        return Err(AppError::Invalid(
            "The filter list was damaged or incomplete.".into(),
        ));
    }
    if let Some(prev) = previous {
        if prev.len() > 1024 && text.len() * 2 < prev.len() {
            return Err(AppError::Invalid(
                "The filter list was damaged or incomplete.".into(),
            ));
        }
    }
    Ok(text)
}

pub fn store_list(data: &Path, id: &str, url: &str, text: &str) -> Result<()> {
    fs::create_dir_all(lists_dir(data))?;
    write_atomic(&text_path(data, id), text.as_bytes())?;
    let meta = SavedMeta {
        fetched_at: now_ms(),
        bytes: text.len(),
        url: url.to_owned(),
    };
    write_atomic(
        &meta_path(data, id),
        &serde_json::to_vec(&meta).unwrap_or_default(),
    )?;
    Ok(())
}

/// Fetches lists that are missing or a day old. A failure leaves the previous copy.
/// `wanted` is asked before each list, so that turning blocking off ends the asking.
pub fn update(data: &Path, force: bool, wanted: impl Fn() -> bool) -> Result<usize> {
    if offline() {
        return Ok(0);
    }
    let mut fetched = 0usize;
    let mut last_error = None;
    for entry in CATALOG {
        if !wanted() {
            break;
        }
        if !force && !stale(data, entry.id, entry.url) && text_path(data, entry.id).exists() {
            continue;
        }
        // A copy from somewhere else says nothing about how long this one should be.
        let previous = read_capped(&text_path(data, entry.id))
            .filter(|_| saved_from(data, entry.id).as_deref() == Some(entry.url));
        match http::get_url(entry.url).and_then(|bytes| {
            if previous.is_some() {
                accept_download_against(&bytes, previous.as_deref())
            } else {
                accept_download(&bytes)
            }
        }) {
            Ok(text) => {
                store_list(data, entry.id, entry.url, &text)?;
                fetched += 1;
            }
            Err(e) => last_error = Some(e),
        }
    }
    if wanted() {
        match helpers::fetch(data) {
            Ok(true) => fetched += 1,
            Ok(false) => {}
            Err(e) => last_error = Some(e),
        }
    }
    if fetched == 0 {
        if let Some(e) = last_error {
            return Err(e);
        }
    }
    Ok(fetched)
}

pub fn texts_for_engine(data: &Path) -> Vec<List> {
    let mut lists: Vec<List> = load_cached(data)
        .into_iter()
        .map(|(entry, text, _)| List {
            text,
            trusted: entry.id.starts_with("ublock-"),
        })
        .collect();
    let custom = load_custom(data);
    if looks_like_list(&custom) {
        lists.push(custom.into());
    }
    lists
}
