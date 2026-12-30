//! Conversations from before this Build, in Nagi's own database: the ones of its earlier Build and
//! the ones brought over from T3 Code. They come in once each, with their words and dates. Nagi's
//! database is only read here, and no agent starts.
use super::{assistants::agent_named, server};
use crate::{error::Result, store::Store};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use tauri::{AppHandle, Manager};

#[derive(Debug, PartialEq)]
struct Older {
    id: String,
    workspace_id: String,
    title: String,
    /// Put aside or archived: it does not stand among the ones being worked on.
    settled: bool,
}

/// Those of trusted projects with a folder. The others wait until theirs is.
fn older(conn: &Connection, carried: &BTreeSet<String>) -> Result<Vec<Older>> {
    let mut query = conn.prepare(
        "SELECT t.id, t.workspace_id, t.title, t.settled_at IS NOT NULL OR t.archived_at IS NOT NULL
         FROM threads t JOIN workspaces w ON w.id = t.workspace_id
         WHERE t.temporary = 0 AND t.parent_thread_id IS NULL
           AND w.trusted = 1 AND w.path IS NOT NULL
           AND (t.origin = 'build' OR (t.origin IS NULL AND EXISTS
                 (SELECT 1 FROM agent_runs r WHERE r.thread_id = t.id AND r.mode = 'build')))
           AND EXISTS (SELECT 1 FROM agent_runs r WHERE r.thread_id = t.id)
         ORDER BY t.updated_at DESC",
    )?;
    let rows = query.query_map([], |r| {
        Ok(Older {
            id: r.get(0)?,
            workspace_id: r.get(1)?,
            title: r.get(2)?,
            settled: r.get(3)?,
        })
    })?;
    let mut all = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    all.retain(|one| !carried.contains(&one.id));
    Ok(all)
}

/// What the agent said in a turn, without the record of what it did on the way.
fn said(transcript: &str) -> String {
    let parts: Vec<Value> = serde_json::from_str(transcript).unwrap_or_default();
    let texts = parts
        .iter()
        .filter(|part| part["kind"] == "text")
        .filter_map(|part| part["text"].as_str())
        .map(str::trim)
        .filter(|text| !text.is_empty());
    texts.collect::<Vec<_>>().join("\n\n")
}

const LEFT: &str = "The changes of this turn were never accepted in Nagi's earlier Build, so they \
    are not in the project.";

/// The conversation as the service takes it, without the project.
fn told(conn: &Connection, one: &Older) -> Result<Value> {
    let mut query = conn.prepare_cached(
        "SELECT provider, model, text, transcript, message, review, queued_at, ended_at
         FROM agent_runs WHERE thread_id = ?1 AND state NOT IN ('queued', 'removed')
         ORDER BY queued_at, rowid",
    )?;
    let mut rows = query.query(params![one.id])?;
    let mut messages = Vec::new();
    let (mut provider, mut model) = (String::new(), None);
    while let Some(row) = rows.next()? {
        let (text, transcript): (String, String) = (row.get(2)?, row.get(3)?);
        let (note, review): (Option<String>, String) = (row.get(4)?, row.get(5)?);
        let asked: i64 = row.get(6)?;
        let ended = row.get::<_, Option<i64>>(7)?.unwrap_or(asked);
        provider = row.get(0)?;
        model = row.get::<_, Option<String>>(1)?;
        if !text.trim().is_empty() {
            messages.push(json!({ "role": "user", "text": text, "at": asked }));
        }
        let mut answer = said(&transcript);
        if answer.is_empty() {
            answer = note.unwrap_or_default();
        }
        if review == "open" {
            answer = [answer.trim(), LEFT].join("\n\n").trim().to_owned();
        }
        if !answer.is_empty() {
            messages.push(json!({ "role": "assistant", "text": answer, "at": ended.max(asked) }));
        }
    }
    Ok(json!({
        "source": one.id, "title": one.title, "provider": agent_named(&provider), "model": model,
        "settled": one.settled, "messages": messages,
    }))
}

/// Brings in what is not there yet. The service knows each by its id, so a start that ended half
/// way leaves no second copy.
pub fn bring(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<server::Server>();
        let _one = state.bringing.lock().unwrap_or_else(|e| e.into_inner());
        let store = app.state::<Store>();
        let waiting = older(&store.conn(), &server::carried(&app)).unwrap_or_default();
        for one in waiting {
            let Some(live) = state.live() else { return };
            let done = server::project_for(&app, &one.workspace_id).and_then(|project| {
                let mut body = told(&store.conn(), &one)?;
                body["projectId"] = json!(project);
                server::post(&live, "/api/nagi/import", &body)
            });
            // One that could not come is tried again at the next start.
            if done.is_ok() {
                server::remember_carried(&app, one.id);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute_batch(
                r#"INSERT INTO workspaces(id, name, path, trusted, created_at, last_opened_at) VALUES
                     ('w', 'Garden', 'C:\garden', 1, 1, 1), ('u', 'Other', 'C:\other', 0, 1, 1);
                   INSERT INTO threads(id, workspace_id, title, origin, settled_at, created_at, updated_at) VALUES
                     ('a', 'w', 'Beds', 'build', NULL, 1, 9), ('b', 'w', 'Old', 'build', 5, 1, 8),
                     ('c', 'w', 'Asked', 'browse', NULL, 1, 7), ('d', 'u', 'Untrusted', 'build', NULL, 1, 6),
                     ('e', 'w', 'Empty', 'build', NULL, 1, 5);
                   INSERT INTO agent_runs(id, thread_id, workspace_id, mode, provider, model, text, prompt,
                       state, message, transcript, review, queued_at, ended_at) VALUES
                     ('1', 'a', 'w', 'build', 'codex', NULL, 'Make beds', 'secret prompt', 'done', NULL,
                      '[{"kind":"text","text":"On it."},{"kind":"tool","text":"ls"},{"kind":"text","text":"Done."}]',
                      'open', 10, 20),
                     ('2', 'a', 'w', 'build', 'claude', 'haiku', 'And water', 'p', 'failed', 'It stopped.',
                      'not json', 'none', 30, NULL),
                     ('3', 'b', 'w', 'ask', 'claude', NULL, 'x', 'x', 'done', NULL, '[]', 'none', 1, 1),
                     ('4', 'c', 'w', 'ask', 'claude', NULL, 'x', 'x', 'done', NULL, '[]', 'none', 1, 1),
                     ('5', 'd', 'u', 'build', 'claude', NULL, 'x', 'x', 'done', NULL, '[]', 'none', 1, 1);"#,
            )
            .unwrap();
        store
    }

    #[test]
    fn finds_what_was_built_in_trusted_projects_once() {
        let store = store();
        let ids = |carried: &[&str]| -> Vec<(String, bool)> {
            let carried = carried.iter().map(|id| id.to_string()).collect();
            let found = older(&store.conn(), &carried).unwrap();
            found.into_iter().map(|one| (one.id, one.settled)).collect()
        };
        assert_eq!(ids(&[]), [("a".into(), false), ("b".into(), true)]);
        assert_eq!(ids(&["a"]), [("b".into(), true)]);
    }

    #[test]
    fn tells_the_words_and_says_what_was_never_accepted() {
        let store = store();
        let conn = store.conn();
        let one = older(&conn, &BTreeSet::new()).unwrap().remove(0);
        let told = told(&conn, &one).unwrap();
        assert_eq!(told["provider"], "claudeAgent");
        assert_eq!(told["model"], "haiku");
        let messages = told["messages"].as_array().unwrap();
        let texts: Vec<_> = messages
            .iter()
            .map(|m| m["text"].as_str().unwrap())
            .collect();
        assert_eq!(texts[0], "Make beds");
        assert_eq!(texts[1], format!("On it.\n\nDone.\n\n{LEFT}"));
        assert_eq!(texts[2..], ["And water", "It stopped."]);
        assert_eq!(messages[3]["at"], 30);
        assert!(!told.to_string().contains("secret prompt"));
    }
}
