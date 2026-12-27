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

/// Lists for sites in one language, fetched only when that language is on the person's list
/// in Windows. They are the ones Adblock Plus gives out for each language.
const REGIONAL: &[(&[&str], CatalogEntry)] = &[
    (
        &["de"],
        CatalogEntry {
            id: "region-germany",
            title: "EasyList Germany",
            url: "https://easylist-downloads.adblockplus.org/easylistgermany.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["fr"],
        CatalogEntry {
            id: "region-france",
            title: "Liste FR",
            url: "https://easylist-downloads.adblockplus.org/liste_fr.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["es"],
        CatalogEntry {
            id: "region-spanish",
            title: "EasyList Spanish",
            url: "https://easylist-downloads.adblockplus.org/easylistspanish.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["it"],
        CatalogEntry {
            id: "region-italy",
            title: "EasyList Italy",
            url: "https://easylist-downloads.adblockplus.org/easylistitaly.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["nl"],
        CatalogEntry {
            id: "region-dutch",
            title: "EasyList Dutch",
            url: "https://easylist-downloads.adblockplus.org/easylistdutch.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["zh"],
        CatalogEntry {
            id: "region-china",
            title: "EasyList China",
            url: "https://easylist-downloads.adblockplus.org/easylistchina.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["pl"],
        CatalogEntry {
            id: "region-polish",
            title: "EasyList Polish",
            url: "https://easylist-downloads.adblockplus.org/easylistpolish.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["pt"],
        CatalogEntry {
            id: "region-portuguese",
            title: "EasyList Portuguese",
            url: "https://easylist-downloads.adblockplus.org/easylistportuguese.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["ru", "uk", "be", "kk", "uz"],
        CatalogEntry {
            id: "region-russian",
            title: "RU AdList",
            url: "https://easylist-downloads.adblockplus.org/ruadlist.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["ko"],
        CatalogEntry {
            id: "region-korean",
            title: "KoreanList",
            url: "https://easylist-downloads.adblockplus.org/koreanlist.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["ar"],
        CatalogEntry {
            id: "region-arabic",
            title: "Liste AR",
            url: "https://easylist-downloads.adblockplus.org/liste_ar.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["he"],
        CatalogEntry {
            id: "region-hebrew",
            title: "EasyList Hebrew",
            url: "https://easylist-downloads.adblockplus.org/israellist.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["bg"],
        CatalogEntry {
            id: "region-bulgarian",
            title: "Bulgarian list",
            url: "https://easylist-downloads.adblockplus.org/bulgarian_list.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["cs", "sk"],
        CatalogEntry {
            id: "region-czech",
            title: "EasyList Czech and Slovak",
            url: "https://easylist-downloads.adblockplus.org/easylistczechslovak.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["lt"],
        CatalogEntry {
            id: "region-lithuanian",
            title: "EasyList Lithuania",
            url: "https://easylist-downloads.adblockplus.org/easylistlithuania.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["lv"],
        CatalogEntry {
            id: "region-latvian",
            title: "Latvian List",
            url: "https://easylist-downloads.adblockplus.org/latvianlist.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &[
            "hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "ur", "ne", "si", "as", "or",
        ],
        CatalogEntry {
            id: "region-indian",
            title: "IndianList",
            url: "https://easylist-downloads.adblockplus.org/indianlist.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["id", "ms"],
        CatalogEntry {
            id: "region-indonesian",
            title: "ABPindo",
            url: "https://easylist-downloads.adblockplus.org/abpindo.txt",
            licence: "Open licence, named in the list",
        },
    ),
    (
        &["vi"],
        CatalogEntry {
            id: "region-vietnamese",
            title: "ABPVN List",
            url: "https://easylist-downloads.adblockplus.org/abpvn.txt",
            licence: "Open licence, named in the list",
        },
    ),
];

/// The lists for these languages: everybody's first, then one for each language that has one.
pub fn catalog_for(languages: &[String]) -> Vec<CatalogEntry> {
    let spoken = |codes: &[&str]| {
        languages.iter().any(|tag| {
            let code = tag.split(['-', '_']).next().unwrap_or_default();
            codes.iter().any(|c| c.eq_ignore_ascii_case(code))
        })
    };
    CATALOG
        .iter()
        .copied()
        .chain(
            REGIONAL
                .iter()
                .filter(|(codes, _)| spoken(codes))
                .map(|(_, entry)| *entry),
        )
        .collect()
}

fn catalog() -> Vec<CatalogEntry> {
    catalog_for(&languages())
}

/// The languages somebody reads, as they told Windows: also the ones it is not shown in.
#[cfg(windows)]
fn languages() -> Vec<String> {
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_MULTI_SZ};
    use windows_core::w;
    let mut text = [0u16; 2048];
    let mut size = size_of_val(&text) as u32;
    let got = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Control Panel\\International\\User Profile"),
            w!("Languages"),
            RRF_RT_REG_MULTI_SZ,
            None,
            Some(text.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if got.is_err() {
        return Vec::new();
    }
    String::from_utf16_lossy(&text[..size as usize / 2])
        .split('\0')
        .filter(|name| !name.is_empty())
        .map(String::from)
        .collect()
}

#[cfg(not(windows))]
fn languages() -> Vec<String> {
    ["LANGUAGE", "LC_ALL", "LANG"]
        .iter()
        .filter_map(|name| std::env::var(name).ok())
        .flat_map(|value| value.split(':').map(String::from).collect::<Vec<_>>())
        .collect()
}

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
    for entry in catalog() {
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
            entry,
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
    for entry in catalog() {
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
    for entry in catalog() {
        if !wanted() {
            break;
        }
        if !force && !stale(data, entry.id, entry.url) && text_path(data, entry.id).exists() {
            continue;
        }
        // A copy from somewhere else says nothing about how long this one should be.
        let previous = read_capped(&text_path(data, entry.id))
            .filter(|_| saved_from(data, entry.id).as_deref() == Some(entry.url));
        match http::get_url(entry.url).and_then(|mut bytes| {
            // These end without a line break. That they are whole is known from the length
            // their server gives, which `http` has compared.
            if entry.id.starts_with("region-") && bytes.last() != Some(&b'\n') {
                bytes.push(b'\n');
            }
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
