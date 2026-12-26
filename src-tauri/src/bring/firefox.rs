//! Firefox, and the browsers made from it.
use super::{copied, Mark, Result, Visit, MOST_VISITS};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

const FILE: &str = "places.sqlite";

/// The profiles that `profiles.ini` names, the last used of them first.
pub fn profiles(base: &Path) -> Vec<(String, String, PathBuf)> {
    let ini = fs::read_to_string(base.join("profiles.ini")).unwrap_or_default();
    let mut all = Vec::new();
    for part in ini
        .split("\n[")
        .filter(|p| p.trim_start_matches('[').starts_with("Profile"))
    {
        let get = |key: &str| {
            part.lines()
                .find_map(|l| l.trim().strip_prefix(key)?.strip_prefix('='))
                .map(str::to_owned)
        };
        let Some(path) = get("Path") else { continue };
        let folder = match get("IsRelative").as_deref() {
            Some("0") => PathBuf::from(&path),
            _ => base.join(path.replace('/', "\\")),
        };
        if folder.join(FILE).is_file() {
            all.push((path.clone(), get("Name").unwrap_or(path), folder));
        }
    }
    all.sort_by_key(|(.., folder)| {
        let used = fs::metadata(folder.join(FILE))
            .and_then(|m| m.modified())
            .ok();
        std::cmp::Reverse(used)
    });
    all
}

/// Its own roots are no folders of the person's. What hangs under none of them, such as the
/// lists it makes of tags, is left out.
const ROOTS: [&str; 4] = [
    "menu________",
    "toolbar_____",
    "unfiled_____",
    "mobile______",
];

pub fn marks(profile: &Path) -> Result<Vec<Mark>> {
    let copy = copied(&profile.join(FILE))?;
    let mut ask = copy
        .conn
        .prepare("SELECT id, parent, title, guid FROM moz_bookmarks WHERE type = 2")?;
    let folders: HashMap<i64, (i64, String, String)> = ask
        .query_map([], |r| {
            let title: Option<String> = r.get(2)?;
            Ok((r.get(0)?, (r.get(1)?, title.unwrap_or_default(), r.get(3)?)))
        })?
        .flatten()
        .collect();
    let path = |mut at: i64| {
        let mut names = Vec::new();
        for _ in 0..64 {
            let (parent, title, guid) = folders.get(&at)?;
            if ROOTS.contains(&guid.as_str()) {
                names.reverse();
                return Some(names);
            }
            names.push(title.clone());
            at = *parent;
        }
        None
    };
    let mut ask = copy.conn.prepare(
        "SELECT b.parent, p.url, COALESCE(b.title, p.title, ''), COALESCE(b.dateAdded, 0)
         FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk
         WHERE b.type = 1 AND p.url LIKE 'http%' ORDER BY b.parent, b.position",
    )?;
    let rows = ask.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, i64>(3)?,
        ))
    })?;
    Ok(rows
        .flatten()
        .filter_map(|(parent, url, title, made)| {
            Some(Mark {
                folder: path(parent)?,
                url,
                title,
                made_at: made / 1000,
            })
        })
        .collect())
}

pub fn visits(profile: &Path, since: i64) -> Result<Vec<Visit>> {
    let copy = copied(&profile.join(FILE))?;
    let mut ask = copy.conn.prepare(
        "SELECT url, title, last_visit_date, visit_count FROM moz_places
         WHERE hidden = 0 AND visit_count > 0 AND last_visit_date > ? AND url LIKE 'http%'
         ORDER BY last_visit_date DESC LIMIT ?",
    )?;
    let rows = ask.query_map((since * 1000, MOST_VISITS as i64), |r| {
        Ok(Visit {
            url: r.get(0)?,
            title: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            at: r.get::<_, i64>(2)? / 1000,
            times: r.get(3)?,
        })
    })?;
    Ok(rows.flatten().collect())
}
