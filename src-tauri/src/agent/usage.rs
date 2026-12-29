//! What Nagi's own messages used: how many, how many tokens and how long, by day, model and
//! project. Counted from what is saved about each run, so nothing is kept twice.
use crate::{
    error::Result,
    store::{now_ms, Store},
};
use rusqlite::params;
use serde::Serialize;
use tauri::State;

const DAY: i64 = 24 * 60 * 60 * 1000;
const MOST_DAYS: i64 = 365;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Used {
    /// The day here, as in "2026-12-27".
    pub day: String,
    pub provider: String,
    pub model: Option<String>,
    pub workspace_id: String,
    pub messages: i64,
    /// Read anew and written. What the provider still had in its memory is `cached`.
    pub input: i64,
    pub output: i64,
    pub cached: i64,
    /// Messages whose assistant did not say what they used.
    pub unknown: i64,
    /// From start to end, waiting for the person included.
    pub took: i64,
}

/// A copied conversation has the runs of the first one, and one from another program has runs
/// that Nagi never made. Neither counts.
const USED: &str = "
    WITH own AS (
      SELECT min(r.rowid), r.* FROM agent_runs r JOIN threads t ON t.id = r.thread_id
      WHERE r.started_at >= ?1 AND (t.brought_from IS NULL OR r.started_at > t.created_at)
      GROUP BY r.queued_at, r.started_at, r.prompt)
    SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS day, provider, model,
      workspace_id, count(*) AS messages,
      coalesce(sum(json_extract(tokens, '$.input')), 0) AS input,
      coalesce(sum(json_extract(tokens, '$.output')), 0) AS output,
      coalesce(sum(json_extract(tokens, '$.cached')), 0) AS cached,
      sum(tokens IS NULL) AS unknown,
      coalesce(sum(max(0, ended_at - started_at)), 0) AS took
    FROM own GROUP BY day, provider, model, workspace_id ORDER BY day";

pub fn used(store: &Store, days: i64, now: i64) -> Result<Vec<Used>> {
    let since = now - days.clamp(1, MOST_DAYS) * DAY;
    let db = store.conn();
    let mut query = db.prepare(USED)?;
    let found = query.query_map(params![since], |r| {
        Ok(Used {
            day: r.get("day")?,
            provider: r.get("provider")?,
            model: r.get("model")?,
            workspace_id: r.get("workspace_id")?,
            messages: r.get("messages")?,
            input: r.get("input")?,
            output: r.get("output")?,
            cached: r.get("cached")?,
            unknown: r.get("unknown")?,
            took: r.get("took")?,
        })
    })?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

#[tauri::command(async)]
pub fn usage_counts(store: State<'_, Store>, days: i64) -> Result<Vec<Used>> {
    used(&store, days, now_ms())
}
