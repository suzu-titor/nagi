//! Rewind changes one conversation only. A fork gets its own run ids and
//! neither operation may resume provider history beyond the selected turn.
use super::{
    threads::{self, ContextAttachment, Thread},
    Agents,
};
use crate::{
    checkpoint, commits,
    error::{AppError, Result},
    files::require_trusted,
    store::{now_ms, Store},
};
use rusqlite::params;
use serde::Serialize;
use tauri::{AppHandle, State};

#[derive(Serialize)]
pub struct Returned {
    pub(super) text: String,
    context: Vec<ContextAttachment>,
}

fn owner(store: &Store, id: &str) -> Result<Thread> {
    let db = store.conn();
    let thread: String =
        db.query_row("SELECT thread_id FROM agent_runs WHERE id=?1", [id], |r| {
            r.get(0)
        })?;
    threads::find(&db, &thread)
}

pub(super) fn fork(store: &Store, id: &str) -> Result<Thread> {
    let thread = owner(store, id)?;
    let origin = thread
        .origin
        .ok_or_else(|| AppError::Invalid("File this conversation first.".into()))?;
    threads::copy_through(store, &thread.id, origin, None, Some(id))
}

#[tauri::command(async)]
pub fn thread_fork(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
) -> Result<Thread> {
    let copy = fork(&store, &run_id)?;
    agents.changed(&copy.workspace_id, &copy.id);
    Ok(copy)
}

pub(super) fn rewind(store: &Store, agents: &Agents, id: &str, files: bool) -> Result<Returned> {
    let _lock = agents.deciding();
    let thread = owner(store, id)?;
    let folder = if files {
        require_trusted(store, &thread.workspace_id)?;
        Some(commits::work_of(store, &thread.id)?.folder)
    } else {
        None
    };
    let mut db = store.conn();
    let tx = db.transaction()?;
    let saved = threads::find(&tx, &thread.id)?;
    if thread.workspace_id != saved.workspace_id || saved.place != thread.place {
        return Err(AppError::Invalid(
            "This conversation just moved. Open it again.".into(),
        ));
    }
    threads::require_quiet(&tx, agents, &thread.id)?;
    let (text,context,checkpoint,sandbox,at,row):(String,String,bool,String,i64,i64)=tx.query_row("SELECT text,context,checkpoint,sandbox,queued_at,rowid FROM agent_runs WHERE id=?1 AND thread_id=?2",params![id,thread.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
    let returned = Returned {
        text,
        context: serde_json::from_str(&context)?,
    };
    let tail = "SELECT id FROM agent_runs WHERE thread_id=?1 AND (queued_at,rowid)>=(?2,?3)";
    let args = params![thread.id, at, row];
    if tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM agent_runs WHERE review='open' AND (id IN ({tail}) OR parent_run_id IN ({tail})))"),args,|r|r.get::<_,bool>(0))?{
        return Err(AppError::Invalid("Add or discard the changes waiting for review first.".into()))
    }
    if let Some(path) = folder {
        if !checkpoint
            || !sandbox.is_empty()
            || !matches!(
                thread.place,
                Some(
                    commits::WorkPlace::Project
                        | commits::WorkPlace::Worktree { path: Some(_), .. }
                )
            )
        {
            return Err(AppError::Invalid("There is no checkpoint for this folder. Keep the files to rewind the conversation.".into()));
        }
        checkpoint::restore(&path, id)?;
    }
    agents.pool().forget(&thread.id);
    tx.execute(
        &format!("DELETE FROM threads WHERE parent_thread_id=?1 AND parent_run_id IN ({tail})"),
        args,
    )?;
    tx.execute(
        &format!("DELETE FROM agent_runs WHERE id IN ({tail})"),
        args,
    )?;
    tx.execute(
        "UPDATE agent_runs SET session_id=NULL,session_folder=NULL WHERE thread_id=?1",
        [&thread.id],
    )?;
    tx.execute("UPDATE threads SET updated_at=?2,queue_held=EXISTS(SELECT 1 FROM waiting_messages WHERE thread_id=?1),send_after=NULL WHERE id=?1",params![thread.id,now_ms()])?;
    tx.commit()?;
    drop(db);
    agents.changed(&thread.workspace_id, &thread.id);
    Ok(returned)
}

/// Puts the folder back to before this message, or with `back` to how it was before that. The
/// conversation stays as it is. What later messages changed goes along, for they built on it.
pub(super) fn undo(store: &Store, agents: &Agents, id: &str, back: bool) -> Result<Thread> {
    let _lock = agents.deciding();
    let thread = owner(store, id)?;
    require_trusted(store, &thread.workspace_id)?;
    let folder = commits::work_of(store, &thread.id)?.folder;
    let db = store.conn();
    threads::require_quiet(&db, agents, &thread.id)?;
    let (kept, copy, undone, at, row): (bool, String, bool, i64, i64) = db.query_row(
        "SELECT checkpoint, sandbox, undone, queued_at, rowid FROM agent_runs WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    if !kept || !copy.is_empty() {
        return Err(AppError::Invalid(
            "Nagi has no copy of the files from before this message.".into(),
        ));
    }
    if undone == back {
        if back {
            checkpoint::undo_restore(&folder, id)?;
        } else {
            checkpoint::restore(&folder, id)?;
        }
        db.execute(
            "UPDATE agent_runs SET undone=?4 WHERE thread_id=?1 AND (queued_at,rowid)>=(?2,?3)",
            params![thread.id, at, row, !back],
        )?;
    }
    drop(db);
    agents.changed(&thread.workspace_id, &thread.id);
    Ok(thread)
}

#[tauri::command(async)]
pub fn run_undo(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    back: bool,
) -> Result<()> {
    let thread = undo(&store, &agents, &run_id, back)?;
    if let Ok(work) = commits::work_of(&store, &thread.id) {
        crate::windowing::tell(
            &app,
            "work:changed",
            serde_json::json!({"workspaceId":thread.workspace_id,"path":work.folder}),
        );
    }
    Ok(())
}

#[tauri::command(async)]
pub fn thread_rewind(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    files: bool,
) -> Result<Returned> {
    let thread = owner(&store, &run_id)?;
    let message = rewind(&store, &agents, &run_id, files)?;
    if files {
        if let Ok(work) = commits::work_of(&store, &thread.id) {
            crate::windowing::tell(
                &app,
                "work:changed",
                serde_json::json!({"workspaceId":thread.workspace_id,"path":work.folder}),
            );
        }
    }
    Ok(message)
}
