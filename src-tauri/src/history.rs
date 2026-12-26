//! Browsing history: main-frame visits, search, suggestions, range deletion, and expiry.
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Row};
use serde::Serialize;
use tauri::State;

const MAX_TITLE: usize = 512;
const MAX_QUERY: usize = 500;
const DEFAULT_LIMIT: usize = 100;
const MAX_LIMIT: usize = 500;
const DEFAULT_SUGGEST_LIMIT: usize = 8;
const MAX_SUGGEST_LIMIT: usize = 50;
const DAY_MS: f64 = 86_400_000.0;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub url: String,
    pub title: String,
    pub visited_at: i64,
    pub visit_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    pub entries: Vec<HistoryEntry>,
    pub total: usize,
    pub has_more: bool,
}

fn read_entry(row: &Row<'_>) -> rusqlite::Result<HistoryEntry> {
    Ok(HistoryEntry {
        id: row.get(0)?,
        url: row.get(1)?,
        title: row.get(2)?,
        visited_at: row.get(3)?,
        visit_count: row.get(4)?,
    })
}

/// Validates an http(s) URL and removes sign-in details before storing.
pub fn clean_history_url(raw: &str) -> Result<String> {
    let mut url = crate::browser::web_url(raw)?;
    crate::notes::drop_secrets(&mut url);
    Ok(url.into())
}

fn trim_title(title: &str) -> String {
    title.trim().chars().take(MAX_TITLE).collect()
}

/// Records one main-frame visit, incrementing visit_count if the URL is already known.
pub fn record_visit(store: &Store, raw_url: &str, title: &str, visited_at: i64) -> Result<()> {
    let url = clean_history_url(raw_url)?;
    let title = trim_title(title);
    store.conn().execute(
        "INSERT INTO history (id, url, title, visited_at, visit_count)
         VALUES (?1, ?2, ?3, ?4, 1)
         ON CONFLICT(url) DO UPDATE SET
           title = CASE WHEN excluded.title != '' THEN excluded.title ELSE history.title END,
           visited_at = MAX(history.visited_at, excluded.visited_at),
           visit_count = history.visit_count + 1",
        params![new_id(), url, title, visited_at],
    )?;
    Ok(())
}

/// Updates the title of an already-recorded URL without incrementing its visit count.
pub fn update_title(store: &Store, raw_url: &str, title: &str) -> Result<()> {
    let title = trim_title(title);
    if title.is_empty() {
        return Ok(());
    }
    let Ok(url) = clean_history_url(raw_url) else {
        return Ok(());
    };
    store.conn().execute(
        "UPDATE history SET title = ?1 WHERE url = ?2 AND title <> ?1",
        params![title, url],
    )?;
    Ok(())
}

/// Removes a visit that was just recorded before SmartScreen replaced the page with a warning.
/// Deletes the row only if that visit was the sole entry; otherwise decrements its visit count.
pub fn undo_visit(store: &Store, raw_url: &str, visited_at: i64) -> Result<()> {
    let Ok(url) = clean_history_url(raw_url) else {
        return Ok(());
    };
    let conn = store.conn();
    let deleted = conn.execute(
        "DELETE FROM history WHERE url = ?1 AND visit_count <= 1 AND visited_at = ?2",
        params![url, visited_at],
    )?;
    if deleted == 0 {
        conn.execute(
            "UPDATE history SET visit_count = visit_count - 1 WHERE url = ?1 AND visit_count > 1",
            params![url],
        )?;
    }
    Ok(())
}

/// Escapes user input into a safe FTS5 unicode61 prefix query.
fn fts_prefix_query(query: &str) -> Option<String> {
    let tokens: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| !tok.is_empty())
        .take(8)
        .map(|tok| format!("\"{}\"*", tok.replace('"', "\"\"")))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

fn like_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('%');
    for ch in s.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

pub fn list(
    store: &Store,
    query: Option<&str>,
    since: Option<i64>,
    until: Option<i64>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<HistoryPage> {
    if let (Some(s), Some(u)) = (since, until) {
        if s > u {
            return Err(AppError::Invalid(
                "Start time must be before end time.".into(),
            ));
        }
    }
    let trimmed = query.map(str::trim).unwrap_or("");
    if trimmed.chars().count() > MAX_QUERY {
        return Err(AppError::Invalid("That search is too long.".into()));
    }
    let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let offset = offset.unwrap_or(0);
    let conn = store.conn();

    if trimmed.is_empty() {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM history
             WHERE (?1 IS NULL OR visited_at >= ?1)
               AND (?2 IS NULL OR visited_at <= ?2)",
            params![since, until],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT id, url, title, visited_at, visit_count FROM history
             WHERE (?1 IS NULL OR visited_at >= ?1)
               AND (?2 IS NULL OR visited_at <= ?2)
             ORDER BY visited_at DESC, id DESC
             LIMIT ?3 OFFSET ?4",
        )?;
        let entries = stmt
            .query_map(
                params![since, until, limit as i64, offset as i64],
                read_entry,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let total = usize::try_from(total).unwrap_or(0);
        let has_more = offset.saturating_add(entries.len()) < total;
        return Ok(HistoryPage {
            entries,
            total,
            has_more,
        });
    }

    if let Some(fts) = fts_prefix_query(trimmed) {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM history_fts f
             JOIN history h ON h.rowid = f.rowid
             WHERE history_fts MATCH ?1
               AND (?2 IS NULL OR h.visited_at >= ?2)
               AND (?3 IS NULL OR h.visited_at <= ?3)",
            params![fts, since, until],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT h.id, h.url, h.title, h.visited_at, h.visit_count
             FROM history_fts f
             JOIN history h ON h.rowid = f.rowid
             WHERE history_fts MATCH ?1
               AND (?2 IS NULL OR h.visited_at >= ?2)
               AND (?3 IS NULL OR h.visited_at <= ?3)
             ORDER BY h.visited_at DESC, h.id DESC
             LIMIT ?4 OFFSET ?5",
        )?;
        let entries = stmt
            .query_map(
                params![fts, since, until, limit as i64, offset as i64],
                read_entry,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let total = usize::try_from(total).unwrap_or(0);
        let has_more = offset.saturating_add(entries.len()) < total;
        return Ok(HistoryPage {
            entries,
            total,
            has_more,
        });
    }

    // Punctuation-only query fallback.
    let pattern = like_escape(trimmed);
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM history
         WHERE (url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\')
           AND (?2 IS NULL OR visited_at >= ?2)
           AND (?3 IS NULL OR visited_at <= ?3)",
        params![pattern, since, until],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, url, title, visited_at, visit_count FROM history
         WHERE (url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\')
           AND (?2 IS NULL OR visited_at >= ?2)
           AND (?3 IS NULL OR visited_at <= ?3)
         ORDER BY visited_at DESC, id DESC
         LIMIT ?4 OFFSET ?5",
    )?;
    let entries = stmt
        .query_map(
            params![pattern, since, until, limit as i64, offset as i64],
            read_entry,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let total = usize::try_from(total).unwrap_or(0);
    let has_more = offset.saturating_add(entries.len()) < total;
    Ok(HistoryPage {
        entries,
        total,
        has_more,
    })
}

fn frecency_score(entry: &HistoryEntry, needle_lower: &str, now: i64) -> f64 {
    let age_days = ((now.saturating_sub(entry.visited_at)) as f64 / DAY_MS).max(0.0);
    let recency = 1.0 / (1.0 + age_days / 7.0);
    let freq = (entry.visit_count.max(1) as f64).ln_1p();
    let mut boost = 1.0;
    if !needle_lower.is_empty() {
        let url_lower = entry.url.to_ascii_lowercase();
        let host = url_lower
            .split_once("://")
            .map(|(_, rest)| rest.split('/').next().unwrap_or(rest))
            .unwrap_or(&url_lower);
        let host_bare = host.strip_prefix("www.").unwrap_or(host);
        if host_bare.starts_with(needle_lower) {
            boost += 3.0;
        } else if entry.title.to_lowercase().starts_with(needle_lower) {
            boost += 2.0;
        }
    }
    (freq + 1.0) * (recency + 0.25) * boost
}

/// Fast (<10 ms at 50,000 rows) frecency-ranked suggestions for address bar and new tab search.
pub fn suggest(store: &Store, query: &str, limit: Option<usize>) -> Result<Vec<HistoryEntry>> {
    let trimmed = query.trim();
    if trimmed.chars().count() > MAX_QUERY {
        return Err(AppError::Invalid("That search is too long.".into()));
    }
    let limit = limit
        .unwrap_or(DEFAULT_SUGGEST_LIMIT)
        .clamp(1, MAX_SUGGEST_LIMIT);
    let conn = store.conn();

    if trimmed.is_empty() {
        let mut stmt = conn.prepare(
            "SELECT id, url, title, visited_at, visit_count FROM history
             ORDER BY visit_count DESC, visited_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map([limit as i64], read_entry)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        return Ok(rows);
    }

    let candidate_cap = (limit * 8).clamp(64, 256) as i64;
    let mut candidates = if let Some(fts) = fts_prefix_query(trimmed) {
        // Capped FTS5 lookup keeps broad prefixes well under 10 ms at 50,000 rows.
        let mut stmt = conn.prepare(
            "SELECT h.id, h.url, h.title, h.visited_at, h.visit_count
             FROM (
               SELECT rowid FROM history_fts WHERE history_fts MATCH ?1 LIMIT ?2
             ) m
             JOIN history h ON h.rowid = m.rowid",
        )?;
        let rows = stmt
            .query_map(params![fts, candidate_cap], read_entry)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    } else {
        let pattern = like_escape(trimmed);
        let mut stmt = conn.prepare(
            "SELECT id, url, title, visited_at, visit_count FROM history
             WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\'
             ORDER BY visited_at DESC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![pattern, candidate_cap], read_entry)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };

    let now = now_ms();
    let needle_lower = trimmed.to_lowercase();
    candidates.sort_by(|a, b| {
        frecency_score(b, &needle_lower, now)
            .total_cmp(&frecency_score(a, &needle_lower, now))
            .then_with(|| b.visited_at.cmp(&a.visited_at))
    });
    candidates.truncate(limit);
    Ok(candidates)
}

/// Closed tabs are kept so they can be reopened, which also makes them a record of pages visited.
/// They go when the history they belong to goes.
fn forget_closed(store: &Store, since: i64, until: i64) -> Result<()> {
    store.conn().execute(
        "DELETE FROM tabs WHERE closed_at >= ?1 AND closed_at <= ?2",
        params![since, until],
    )?;
    Ok(())
}

pub fn delete_one(store: &Store, id: &str) -> Result<()> {
    let conn = store.conn();
    conn.execute(
        "DELETE FROM tabs WHERE closed_at IS NOT NULL \
         AND url = (SELECT url FROM history WHERE id = ?1)",
        [id],
    )?;
    conn.execute("DELETE FROM history WHERE id = ?1", [id])?;
    Ok(())
}

pub fn delete_range(store: &Store, since: i64, until: Option<i64>) -> Result<usize> {
    if let Some(u) = until {
        if since > u {
            return Err(AppError::Invalid(
                "Start time must be before end time.".into(),
            ));
        }
    }
    let deleted = match until {
        Some(u) => store.conn().execute(
            "DELETE FROM history WHERE visited_at >= ?1 AND visited_at <= ?2",
            params![since, u],
        )?,
        None => store
            .conn()
            .execute("DELETE FROM history WHERE visited_at >= ?1", [since])?,
    };
    forget_closed(store, since, until.unwrap_or(i64::MAX))?;
    crate::shield::tally::forget(store, Some(since), until)?;
    Ok(deleted)
}

pub fn clear_all(store: &Store) -> Result<usize> {
    forget_closed(store, i64::MIN, i64::MAX)?;
    crate::shield::tally::forget(store, None, None)?;
    Ok(store.conn().execute("DELETE FROM history", [])?)
}

/// Removes history older than `history_days`. `0` keeps history until manually cleared.
pub fn expire(store: &Store, history_days: u32) -> Result<usize> {
    if history_days == 0 {
        return Ok(0);
    }
    let cutoff = now_ms().saturating_sub(i64::from(history_days) * 86_400_000);
    forget_closed(store, i64::MIN, cutoff)?;
    Ok(store
        .conn()
        .execute("DELETE FROM history WHERE visited_at < ?1", [cutoff])?)
}

#[tauri::command(async)]
pub fn history_list(
    store: State<'_, Store>,
    query: Option<String>,
    since: Option<i64>,
    until: Option<i64>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<HistoryPage> {
    list(&store, query.as_deref(), since, until, limit, offset)
}

#[tauri::command(async)]
pub fn history_suggest(
    store: State<'_, Store>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<HistoryEntry>> {
    suggest(&store, &query, limit)
}

#[tauri::command(async)]
pub fn history_delete(store: State<'_, Store>, id: String) -> Result<()> {
    delete_one(&store, &id)
}

#[tauri::command(async)]
pub fn history_delete_range(
    store: State<'_, Store>,
    shield: State<'_, crate::shield::Shield>,
    since: i64,
    until: Option<i64>,
) -> Result<usize> {
    shield.tally.drop_waiting();
    delete_range(&store, since, until)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn clearing_history_forgets_closed_tabs_and_leaves_open_ones() {
        let store = Store::in_memory().unwrap();
        let day = 86_400_000;
        let now = now_ms();
        store
            .conn()
            .execute("INSERT INTO workspaces VALUES('w','Tides',NULL,0,1,1)", [])
            .unwrap();
        for (id, closed_at) in [
            ("open", None),
            ("ancient", Some(now - 100 * day)),
            ("older", Some(now - 5 * day)),
            ("named", Some(now - 4 * day)),
            ("recent", Some(now - 1_000)),
        ] {
            store
                .conn()
                .execute(
                    "INSERT INTO tabs(id,workspace_id,url,position,last_active_at,closed_at) \
                     VALUES(?1,'w','https://'||?1||'.example.org/',0,1,?2)",
                    params![id, closed_at],
                )
                .unwrap();
        }
        let left = || -> Vec<String> {
            let conn = store.conn();
            let mut rows = conn.prepare("SELECT id FROM tabs ORDER BY id").unwrap();
            let ids = rows.query_map([], |r| r.get(0)).unwrap();
            ids.map(|id| id.unwrap()).collect()
        };
        expire(&store, 90).unwrap();
        assert_eq!(left(), ["named", "older", "open", "recent"]);
        record_visit(&store, "https://named.example.org/", "Named", now).unwrap();
        let visit = list(&store, None, None, None, None, None).unwrap().entries[0]
            .id
            .clone();
        delete_one(&store, &visit).unwrap();
        assert_eq!(left(), ["older", "open", "recent"]);
        delete_range(&store, now - day, None).unwrap();
        assert_eq!(left(), ["older", "open"]);
        clear_all(&store).unwrap();
        assert_eq!(left(), ["open"]);
    }

    #[test]
    fn records_deduplicates_updates_title_and_strips_credentials() {
        let store = Store::in_memory().unwrap();
        record_visit(
            &store,
            "https://alice:secret@example.invalid/docs?page=2",
            "Docs",
            1_000,
        )
        .unwrap();
        record_visit(&store, "https://example.invalid/docs?page=2", "", 2_000).unwrap();
        update_title(&store, "https://example.invalid/docs?page=2", "Docs v2").unwrap();

        let page = list(&store, None, None, None, None, None).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.entries[0].url, "https://example.invalid/docs?page=2");
        assert!(!page.entries[0].url.contains("secret"));
        assert_eq!(page.entries[0].title, "Docs v2");
        assert_eq!(page.entries[0].visited_at, 2_000);
        assert_eq!(page.entries[0].visit_count, 2);

        // Rejects non-http(s) and internal hosts.
        assert!(record_visit(&store, "javascript:alert(1)", "Bad", 3_000).is_err());
        assert!(record_visit(&store, "file:///C:/secret.txt", "Bad", 3_000).is_err());
        assert!(record_visit(&store, "http://tauri.localhost/", "Bad", 3_000).is_err());
    }

    #[test]
    fn sign_in_details_never_reach_the_history() {
        for (visited, kept) in [
            (
                "https://example.invalid/reset?token=s3cret&page=2",
                "https://example.invalid/reset?page=2",
            ),
            (
                "https://example.invalid/back?code=s3cret&state=x",
                "https://example.invalid/back?state=x",
            ),
            (
                "https://example.invalid/app#access_token=s3cret&expires_in=60",
                "https://example.invalid/app",
            ),
            (
                "https://example.invalid/app#/back?id_token=s3cret",
                "https://example.invalid/app",
            ),
            // Nothing secret, so not a letter changes.
            (
                "https://example.invalid/find?q=a%20tide+table&utm_source=x#/part/2",
                "https://example.invalid/find?q=a%20tide+table&utm_source=x#/part/2",
            ),
        ] {
            assert_eq!(clean_history_url(visited).unwrap(), kept);
        }
    }

    #[test]
    fn lists_by_day_range_deletes_one_deletes_range_and_expires() {
        let store = Store::in_memory().unwrap();
        let now = now_ms();
        let day = 86_400_000i64;
        record_visit(&store, "https://a.invalid/", "Oldest", now - 100 * day).unwrap();
        record_visit(&store, "https://b.invalid/", "Last week", now - 7 * day).unwrap();
        record_visit(
            &store,
            "https://c.invalid/",
            "Today morning",
            now - 3_600_000,
        )
        .unwrap();
        record_visit(&store, "https://d.invalid/", "Today now", now - 60_000).unwrap();

        // Filter to today only.
        let today = list(&store, None, Some(now - day), Some(now), None, None).unwrap();
        assert_eq!(today.total, 2);
        assert_eq!(today.entries[0].title, "Today now");
        assert_eq!(today.entries[1].title, "Today morning");

        // Delete one.
        delete_one(&store, &today.entries[0].id).unwrap();
        assert_eq!(list(&store, None, None, None, None, None).unwrap().total, 3);

        // Expire older than 30 days.
        assert_eq!(expire(&store, 0).unwrap(), 0);
        assert_eq!(expire(&store, 30).unwrap(), 1);
        assert_eq!(list(&store, None, None, None, None, None).unwrap().total, 2);

        // Delete a range.
        let removed = delete_range(&store, now - 10 * day, Some(now - 2 * day)).unwrap();
        assert_eq!(removed, 1);
        let remaining = list(&store, None, None, None, None, None).unwrap();
        assert_eq!(remaining.total, 1);
        assert_eq!(remaining.entries[0].url, "https://c.invalid/");
    }

    #[test]
    fn search_and_suggest_escape_fts_syntax() {
        let store = Store::in_memory().unwrap();
        record_visit(
            &store,
            "https://rust-lang.invalid/guide",
            "Rust Guide",
            1000,
        )
        .unwrap();
        for weird in [
            "\"unbalanced",
            "rust AND OR NOT * (guide)",
            "title:rust NEAR(a b)",
            "---+++***",
            "%",
        ] {
            assert!(list(&store, Some(weird), None, None, None, None).is_ok());
            assert!(suggest(&store, weird, Some(8)).is_ok());
        }
    }

    #[test]
    fn suggestions_stay_under_10ms_at_50000_rows() {
        let store = Store::in_memory().unwrap();
        let now = now_ms();
        {
            let mut conn = store.conn();
            let tx = conn.transaction().unwrap();
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO history (id, url, title, visited_at, visit_count)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                    )
                    .unwrap();
                for i in 0..50_000i64 {
                    let url = if i == 42_123 {
                        "https://harbour.invalid/tides/harmonics".to_string()
                    } else {
                        format!("https://site{}.invalid/articles/entry-{}", i % 997, i)
                    };
                    let title = if i == 42_123 {
                        "Harmonic tidal constituents".to_string()
                    } else {
                        format!("Article number {i} on reference topic {}", i % 113)
                    };
                    stmt.execute(params![
                        format!("h{i}"),
                        url,
                        title,
                        now - (50_000 - i) * 1_000,
                        (i % 20) + 1
                    ])
                    .unwrap();
                }
            }
            tx.commit().unwrap();
        }

        // Warm once, then measure specific, prefix, and empty queries.
        let _ = suggest(&store, "harbour", Some(8)).unwrap();

        for (query, expect_first) in [
            ("harbour", Some("https://harbour.invalid/tides/harmonics")),
            ("harm", Some("https://harbour.invalid/tides/harmonics")),
            ("site42", None),
            ("article", None),
            ("", None),
        ] {
            // The best of several, so other work on the computer does not count.
            let mut elapsed = std::time::Duration::MAX;
            let mut results = Vec::new();
            for _ in 0..10 {
                let start = Instant::now();
                results = suggest(&store, query, Some(8)).unwrap();
                elapsed = elapsed.min(start.elapsed());
            }
            assert!(!results.is_empty(), "query {query:?} returned no results");
            if let Some(expected) = expect_first {
                assert_eq!(results[0].url, expected);
            }
            assert!(
                elapsed.as_millis() < crate::store::within_ms(10),
                "suggest({query:?}) at 50,000 rows took {} ms (limit: 10 ms)",
                elapsed.as_millis()
            );
        }
    }

    #[test]
    fn undo_visit_removes_sole_warning_entry_and_keeps_prior_visits() {
        let store = Store::in_memory().unwrap();
        record_visit(&store, "https://bad.invalid/malware", "", 1_000).unwrap();
        undo_visit(&store, "https://bad.invalid/malware", 1_000).unwrap();
        assert_eq!(list(&store, None, None, None, None, None).unwrap().total, 0);

        // If the person had visited the site before, undoing a new visit keeps the earlier entry.
        record_visit(&store, "https://bad.invalid/phish", "Phish", 1_000).unwrap();
        record_visit(&store, "https://bad.invalid/phish", "", 2_000).unwrap();
        undo_visit(&store, "https://bad.invalid/phish", 2_000).unwrap();
        let page = list(&store, None, None, None, None, None).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.entries[0].visit_count, 1);
    }
}
