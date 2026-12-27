//! What the new tab page needs from the machine: small saved lists, the person's own
//! background picture, the weather, two Windows settings and recently closed tabs.
//! Only the interface can call any of it.
mod files;
mod http;
mod weather;

pub use files::*;
pub(crate) use files::{read, write};
pub use weather::*;

use crate::{error::Result, store::Store};
use rusqlite::params;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

/// Where this feature keeps its files, inside Nagi's data folder.
pub struct NewTabData {
    pub(crate) folder: PathBuf,
    /// Reading and writing the weather cache is one step.
    pub(crate) weather: std::sync::Mutex<()>,
}

impl NewTabData {
    pub fn new(data: &Path) -> Self {
        Self {
            folder: data.join("newtab"),
            weather: Default::default(),
        }
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocaleInfo {
    /// The day a week starts on, 0 for Sunday.
    pub first_day: u8,
    pub hour12: bool,
}

/// Windows counts the first day from Monday, and calls a 24 hour clock "1".
#[cfg(windows)]
fn locale_from(first_day: Option<u8>, time: Option<u8>) -> LocaleInfo {
    LocaleInfo {
        first_day: first_day.filter(|d| *d < 7).map_or(1, |d| (d + 1) % 7),
        hour12: time == Some(0),
    }
}

#[cfg(windows)]
fn windows_number(kind: u32) -> Option<u8> {
    use windows::{core::PCWSTR, Win32::Globalization::GetLocaleInfoEx};
    let mut text = [0u16; 8];
    // A null name is the person's own settings, with their overrides.
    let length = unsafe { GetLocaleInfoEx(PCWSTR::null(), kind, Some(&mut text)) };
    let digits = usize::try_from(length).ok()?.checked_sub(1)?;
    String::from_utf16_lossy(text.get(..digits)?).parse().ok()
}

#[tauri::command]
pub fn newtab_locale() -> LocaleInfo {
    #[cfg(windows)]
    {
        use windows::Win32::Globalization::{LOCALE_IFIRSTDAYOFWEEK, LOCALE_ITIME};
        locale_from(
            windows_number(LOCALE_IFIRSTDAYOFWEEK),
            windows_number(LOCALE_ITIME),
        )
    }
    #[cfg(not(windows))]
    {
        unix_locale()
    }
}

/// Reads the first day of the week and the clock from `locale`, when that program is there.
#[cfg(not(windows))]
fn unix_locale() -> LocaleInfo {
    let said = std::process::Command::new("locale")
        .args(["-k", "LC_TIME"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let value = |key: &str| {
        said.lines().find_map(|line| {
            line.strip_prefix(key)
                .map(|rest| rest.trim_start_matches('=').trim_matches('"'))
        })
    };
    // locale counts Sunday as 1. Nagi counts Sunday as 0.
    let first = value("first_weekday").and_then(|s| s.parse::<u8>().ok());
    let hour12 = value("t_fmt").is_some_and(|fmt| fmt.contains("%I") || fmt.contains("%r"));
    LocaleInfo {
        first_day: first.filter(|d| (1..=7).contains(d)).map_or(1, |d| d - 1),
        hour12,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedTab {
    pub id: String,
    pub url: String,
    pub title: String,
    pub closed_at: i64,
}

const CLOSED_SHOWN: i64 = 12;

fn closed(store: &Store, workspace_id: &str) -> Result<Vec<ClosedTab>> {
    let c = store.conn();
    let mut q = c.prepare(
        "SELECT id,url,title,closed_at FROM tabs WHERE workspace_id=?1 AND closed_at IS NOT NULL \
         AND preview=0 AND url LIKE 'http%' ORDER BY closed_at DESC LIMIT ?2",
    )?;
    let rows = q.query_map(params![workspace_id, CLOSED_SHOWN], |r| {
        Ok(ClosedTab {
            id: r.get(0)?,
            url: r.get(1)?,
            title: r.get(2)?,
            closed_at: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Pages closed in this project, newest first. `tab_reopen` brings one back.
#[tauri::command(async)]
pub fn newtab_closed(store: State<'_, Store>, workspace_id: String) -> Result<Vec<ClosedTab>> {
    closed(&store, &workspace_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn reads_the_week_and_clock_as_windows_writes_them() {
        assert_eq!(
            locale_from(Some(0), Some(1)),
            LocaleInfo {
                first_day: 1,
                hour12: false
            }
        );
        assert_eq!(
            locale_from(Some(6), Some(0)),
            LocaleInfo {
                first_day: 0,
                hour12: true
            }
        );
        assert_eq!(
            locale_from(Some(5), None),
            LocaleInfo {
                first_day: 6,
                hour12: false
            }
        );
        assert_eq!(locale_from(None, None).first_day, 1);
        assert_eq!(locale_from(Some(9), None).first_day, 1);
    }

    #[test]
    fn lists_closed_pages_newest_first_without_blank_tabs() {
        let store = Store::in_memory().unwrap();
        let c = store.conn();
        c.execute("INSERT INTO workspaces VALUES('w','Tides',NULL,0,1,1)", [])
            .unwrap();
        for (id, url, closed_at) in [
            ("open", "https://open.example.org/", None),
            ("old", "https://old.example.org/", Some(5)),
            ("blank", "nagi:newtab", Some(7)),
            ("new", "https://new.example.org/", Some(9)),
        ] {
            c.execute(
                "INSERT INTO tabs(id,workspace_id,url,position,last_active_at,closed_at) VALUES(?1,'w',?2,0,1,?3)",
                params![id, url, closed_at],
            )
            .unwrap();
        }
        drop(c);
        let ids: Vec<_> = closed(&store, "w")
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, ["new", "old"]);
        assert!(closed(&store, "other").unwrap().is_empty());
    }
}
