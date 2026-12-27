//! The same task given to several models. Each works in a worktree of its own, so that they
//! never meet, and the person looks at what came of it and goes on with one of them.
use super::{
    protocol::Item,
    rail::{self, Mark},
    threads::{self, Thread, DEFAULT_TITLE},
    Agents,
};
use crate::{
    checkpoint,
    commits::{self, FileChange, WorkPlace},
    error::{AppError, Result},
    files::{project_root, require_trusted},
    git,
    store::Store,
    terminal::Terminals,
    worktree,
};
use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;
use tauri::State;

/// More would only stand in line, and nobody compares so many.
const MOST: usize = 4;

/// What one of them made of the task.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    pub thread: Thread,
    /// Its newest message.
    pub run_id: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub state: Option<String>,
    pub message: Option<String>,
    /// The last thing it said.
    pub said: Option<String>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub files: Vec<FileChange>,
    /// Everything since it began, whichever message it was for.
    pub diff: String,
    pub cut: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chosen {
    /// Why a folder of the others is still there, in words.
    pub stayed: Vec<String>,
}

/// Those that still stand beside each other, in the order they were made.
fn of_job(conn: &Connection, job: &str) -> Result<Vec<Thread>> {
    let mut query = conn.prepare(
        "SELECT * FROM threads WHERE job = ?1 AND archived_at IS NULL ORDER BY created_at, rowid",
    )?;
    let found = query.query_map([job], threads::thread_from_row)?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

/// Makes the conversations for the other models and ties them to this one.
pub(super) fn begin(store: &Store, thread_id: &str, more: usize) -> Result<Vec<Thread>> {
    let first = threads::get_thread(store, thread_id)?;
    require_trusted(store, &first.workspace_id)?;
    git::verify_repo(&project_root(store, &first.workspace_id)?)?;
    let own_folder = matches!(first.place, Some(WorkPlace::Worktree { .. }));
    let origin = first.origin.filter(|o| *o == threads::Origin::Build);
    let alone = first.parent_thread_id.is_none() && first.side_of.is_none() && first.job.is_none();
    let (Some(origin), true, true) = (origin, own_folder, alone) else {
        return Err(AppError::Invalid(
            "Only a new conversation that works in a worktree can be given to several models."
                .into(),
        ));
    };
    if !(1..MOST).contains(&more) {
        return Err(AppError::Invalid(format!(
            "Choose between 2 and {MOST} models."
        )));
    }
    let base = match first.place {
        Some(WorkPlace::Worktree { base, .. }) => base,
        _ => None,
    };
    let place = serde_json::to_string(&WorkPlace::Worktree {
        branch: None,
        base,
        path: None,
    })?;
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    for _ in 0..more {
        let made = threads::insert_thread(&tx, &first.workspace_id, origin, DEFAULT_TITLE, None)?;
        tx.execute(
            "UPDATE threads SET job = ?2, place = ?3 WHERE id = ?1",
            [&made.id, &first.id, &place],
        )?;
    }
    tx.execute("UPDATE threads SET job = ?1 WHERE id = ?1", [&first.id])?;
    let all = of_job(&tx, &first.id)?;
    tx.commit()?;
    Ok(all)
}

pub(super) fn results(store: &Store, agents: &Agents, thread_id: &str) -> Result<Vec<JobResult>> {
    let seen: Vec<_> = {
        let conn = store.conn();
        let Some(job) = threads::find(&conn, thread_id)?.job else {
            return Ok(Vec::new());
        };
        let each = of_job(&conn, &job)?.into_iter().map(|thread| {
            let runs = threads::load_runs(&conn, agents, &thread.id)?;
            Ok((thread, runs))
        });
        each.collect::<Result<_>>()?
    };
    let one = |(thread, runs): (Thread, Vec<threads::AgentRun>)| {
        let (files, diff, cut) = changes(store, &thread, &runs);
        let last = runs.last();
        let said = last.and_then(|run| {
            run.transcript.iter().rev().find_map(|item| match item {
                Item::Text { text } => Some(text.clone()),
                _ => None,
            })
        });
        JobResult {
            run_id: last.map(|r| r.id.clone()),
            provider: last.map(|r| r.provider.clone()),
            model: last.and_then(|r| r.model.clone()),
            state: last.map(|r| r.state.clone()),
            message: last.and_then(|r| r.message.clone()),
            said,
            started_at: runs.first().and_then(|r| r.started_at),
            ended_at: last.and_then(|r| r.ended_at),
            files,
            diff,
            cut,
            thread,
        }
    };
    Ok(seen.into_iter().map(one).collect())
}

/// From before its first message to how its folder is now. Nothing where it has not begun.
fn changes(
    store: &Store,
    thread: &Thread,
    runs: &[threads::AgentRun],
) -> (Vec<FileChange>, String, bool) {
    let has_folder = matches!(
        thread.place,
        Some(WorkPlace::Worktree { path: Some(_), .. })
    );
    let kept = |r: &&threads::AgentRun| r.build.as_ref().is_some_and(|b| b["checkpoint"] == true);
    let first = runs.iter().find(kept).filter(|_| has_folder);
    first
        .and_then(|run| {
            let folder = commits::work_of(store, &thread.id).ok()?.folder;
            checkpoint::compare(&folder, &run.id, None, &["--find-renames"], git::shown).ok()
        })
        .map(commits::read_diff)
        .unwrap_or_default()
}

/// Goes on with this one. With `tidy` the others are archived and their folders put away,
/// each with its work safe on its branch.
pub(super) fn choose(
    store: &Store,
    agents: &Agents,
    thread_id: &str,
    tidy: bool,
    free: impl Fn(&Thread),
) -> Result<(Vec<Thread>, Chosen)> {
    let all = {
        let mut conn = store.conn();
        let one = threads::find(&conn, thread_id)?;
        let Some(job) = one.job else {
            return Err(AppError::Invalid(
                "This conversation has no others beside it any more.".into(),
            ));
        };
        let all = of_job(&conn, &job)?;
        // Before anything changes, so that it is either done or not begun.
        for other in all.iter().filter(|t| tidy && t.id != thread_id) {
            threads::require_quiet(&conn, agents, &other.id)?;
            threads::require_quiet_beside(&conn, agents, &other.id)?;
        }
        let tx = conn.transaction()?;
        tx.execute("UPDATE threads SET job = NULL WHERE job = ?1", [&job])?;
        tx.commit()?;
        all
    };
    let mut stayed = Vec::new();
    for other in all.iter().filter(|t| tidy && t.id != thread_id) {
        if let Err(e) = rail::mark(store, agents, &other.id, Mark::Archive) {
            stayed.push(e.to_string());
            continue;
        }
        let Some(WorkPlace::Worktree {
            path: Some(path), ..
        }) = &other.place
        else {
            continue;
        };
        free(other);
        if let Err(e) = worktree::put_away(store, &other.workspace_id, Path::new(path), &other.id) {
            stayed.push(e.to_string());
        }
    }
    Ok((all, Chosen { stayed }))
}

/// `more` is how many models work beside the one of this conversation.
#[tauri::command(async)]
pub fn job_begin(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    more: usize,
) -> Result<Vec<Thread>> {
    let all = begin(&store, &thread_id, more)?;
    for thread in &all {
        agents.changed(&thread.workspace_id, &thread.id);
    }
    Ok(all)
}

#[tauri::command(async)]
pub fn job_results(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
) -> Result<Vec<JobResult>> {
    results(&store, &agents, &thread_id)
}

#[tauri::command(async)]
pub fn job_choose(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    terminals: State<'_, Terminals>,
    thread_id: String,
    tidy: bool,
) -> Result<Chosen> {
    // Windows keeps a folder as long as a program stands in it.
    let free = |thread: &Thread| {
        for open in terminals.list(&thread.workspace_id, Some(&thread.id)) {
            terminals.close(&open.id);
        }
        agents.free_folders(&thread.workspace_id);
    };
    let (all, chosen) = choose(&store, &agents, &thread_id, tidy, free)?;
    for thread in &all {
        agents.changed(&thread.workspace_id, &thread.id);
    }
    Ok(chosen)
}
