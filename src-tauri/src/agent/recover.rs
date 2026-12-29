//! Puts things in order after Nagi closed, however it closed, and when a
//! project leaves Nagi. Never starts anything.
use super::{review::remove_copy, schedule::Agents};
use crate::{
    error::{AppError, Result},
    files::project_root,
    git::{self, Sandbox},
    store::{now_ms, Store},
};
use rusqlite::{params, OptionalExtension};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

const NEVER_STARTED: &str = "Nagi closed before this started. Nothing was done.";
const CUT_OFF: &str = "Nagi closed while this was running.";
/// How long a copy that no conversation knows is kept. It may hold work whose
/// record was lost with a damaged database.
const UNKNOWN_KEPT: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Marks the runs that were cut off, closes their questions, and removes
/// temporary conversations and copies that nothing refers to.
pub fn recover(store: &Store) -> Result<()> {
    mark(store)?;
    let runs = store.1.join("runs");
    let mut leftovers = Vec::new();
    for entry in std::fs::read_dir(&runs).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            leftovers.extend(leftover(store, path)?);
        } else {
            let _ = std::fs::remove_file(path);
        }
    }
    let asked = store.1.join("ask");
    // Removing a large copy takes a while, and nothing waits for it.
    std::thread::spawn(move || {
        let _ = std::fs::remove_dir_all(asked);
        for (path, project) in leftovers {
            if std::fs::remove_dir_all(&path).is_ok() {
                if let Some(project) = project {
                    git::unregister(&Sandbox::at(&project, path, String::new()));
                }
            }
        }
    });
    Ok(())
}

fn mark(store: &Store) -> Result<()> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    tx.execute("UPDATE threads SET queue_held=1,send_after=NULL WHERE id IN (SELECT thread_id FROM waiting_messages)",[])?;
    let now = now_ms();
    tx.execute(
        "UPDATE agent_runs SET choices=NULL WHERE choices IS NOT NULL",
        [],
    )?;
    tx.execute(
        "UPDATE approvals SET answer = 'expired', answered_at = ?1 WHERE answer IS NULL",
        [now],
    )?;
    // A run that never started gives back the changes it was to carry on with.
    tx.execute(
        "UPDATE agent_runs SET review = 'open'
         WHERE review = 'continued' AND id IN (
           SELECT continued_from FROM agent_runs
           WHERE state IN ('queued', 'running', 'waiting') AND started_at IS NULL
         )",
        [],
    )?;
    tx.execute(
        "UPDATE agent_runs
         SET state = CASE WHEN cancel_requested_at IS NULL THEN 'interrupted' ELSE 'cancelled' END,
             message = CASE
               WHEN cancel_requested_at IS NOT NULL THEN NULL
               WHEN started_at IS NULL THEN ?2
               ELSE ?3
             END,
             review = CASE WHEN started_at IS NULL THEN 'none' ELSE review END,
             ended_at = COALESCE(ended_at, ?1)
         WHERE state IN ('queued', 'running', 'waiting')",
        params![now, NEVER_STARTED, CUT_OFF],
    )?;
    // One that handed on a research or a build stays: that work still leads back to it.
    tx.execute(
        "DELETE FROM threads WHERE temporary = 1
           AND id NOT IN (SELECT thread_id FROM handoffs WHERE thread_id IS NOT NULL)
           AND id NOT IN (SELECT from_thread_id FROM handoffs WHERE from_thread_id IS NOT NULL)",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

/// A copy to remove, with the project it came from. Copies are told apart by
/// name, because a run id is unique however the data folder is spelled.
fn leftover(store: &Store, path: PathBuf) -> Result<Option<(PathBuf, Option<PathBuf>)>> {
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
        return Ok(None);
    };
    let conn = store.conn();
    let open: HashSet<String> = conn
        .prepare("SELECT sandbox FROM agent_runs WHERE review = 'open' AND sandbox != ''")?
        .query_map([], |r| r.get::<_, String>(0))?
        .filter_map(|r| Some(Path::new(&r.ok()?).file_name()?.to_string_lossy().into()))
        .collect();
    if open.contains(&name) {
        return Ok(None);
    }
    let known: Option<Option<String>> = conn
        .query_row(
            "SELECT w.path FROM agent_runs r JOIN workspaces w ON w.id = r.workspace_id
             WHERE r.id = ?1",
            [&name],
            |r| r.get(0),
        )
        .optional()?;
    match known {
        Some(project) => Ok(Some((path, project.map(PathBuf::from)))),
        None => {
            let old = std::fs::metadata(&path)
                .and_then(|m| m.modified())
                .is_ok_and(|at| {
                    SystemTime::now()
                        .duration_since(at)
                        .is_ok_and(|age| age > UNKNOWN_KEPT)
                });
            Ok(old.then_some((path, None)))
        }
    }
}

pub fn require_idle(agents: &Agents, workspace_id: &str) -> Result<()> {
    if agents.any(|_, about| about.workspace_id == workspace_id) {
        return Err(AppError::Invalid(
            "An agent is still working in this project. Stop it first.".into(),
        ));
    }
    Ok(())
}

/// Removes the working copies of a project that is leaving Nagi's list.
pub fn forget(store: &Store, agents: &Agents, workspace_id: &str) -> Result<()> {
    let _deciding = agents.deciding();
    require_idle(agents, workspace_id)?;
    agents.previews().stop(workspace_id);
    super::rail::remove_logo(store, workspace_id);
    // The project's folder may be gone, so this must not stop it being removed.
    let project = project_root(store, workspace_id).ok();
    let copies: Vec<Sandbox> = {
        let conn = store.conn();
        let mut query = conn.prepare(
            "SELECT sandbox, base FROM agent_runs
             WHERE workspace_id = ?1 AND review = 'open' AND sandbox != ''",
        )?;
        let rows = query.query_map([workspace_id], |r| {
            Ok(Sandbox::at(
                project.as_deref().unwrap_or(Path::new("")),
                r.get::<_, String>(0)?.into(),
                r.get(1)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for copy in &copies {
        remove_copy(store, project.as_deref(), copy);
    }
    Ok(())
}
