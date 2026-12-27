//! Side chats: small conversations beside another one. They only ask and have no tools, so
//! they never disturb what works there. Their messages carry what the other one says so far.
use super::{
    threads::{self, Thread, DEFAULT_TITLE},
    Agents,
};
use crate::{
    error::{AppError, Result},
    store::Store,
};
use rusqlite::Connection;
use tauri::State;

const MOST: usize = 20;

pub(super) fn beside(conn: &Connection, thread_id: &str) -> Result<Vec<Thread>> {
    let mut query = conn
        .prepare("SELECT * FROM threads WHERE side_of = ?1 ORDER BY created_at DESC, rowid DESC")?;
    let found = query.query_map([thread_id], threads::thread_from_row)?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn create(store: &Store, thread_id: &str) -> Result<Thread> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let main = threads::find(&tx, thread_id)?;
    let origin = main
        .origin
        .filter(|_| main.parent_thread_id.is_none() && main.side_of.is_none());
    let Some(origin) = origin else {
        return Err(AppError::Invalid(
            "A side chat needs a conversation of your own to stand beside.".into(),
        ));
    };
    let known = beside(&tx, thread_id)?;
    // One without a message is as good as new.
    for side in &known {
        let used = "SELECT EXISTS(SELECT 1 FROM agent_runs WHERE thread_id = ?1)";
        if !tx.query_row(used, [&side.id], |r| r.get::<_, bool>(0))? {
            return Ok(side.clone());
        }
    }
    if known.len() >= MOST {
        return Err(AppError::Invalid(format!(
            "This conversation has {MOST} side chats. Delete one first."
        )));
    }
    let made = threads::insert_thread(&tx, &main.workspace_id, origin, DEFAULT_TITLE, None)?;
    tx.execute(
        "UPDATE threads SET side_of = ?2 WHERE id = ?1",
        [&made.id, thread_id],
    )?;
    let made = threads::find(&tx, &made.id)?;
    tx.commit()?;
    Ok(made)
}

/// The side chats of a conversation, the newest first.
#[tauri::command(async)]
pub fn side_list(store: State<'_, Store>, thread_id: String) -> Result<Vec<Thread>> {
    beside(&store.conn(), &thread_id)
}

/// A side chat without a message yet: a new one, or one that was never used.
#[tauri::command(async)]
pub fn side_create(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
) -> Result<Thread> {
    let made = create(&store, &thread_id)?;
    agents.changed(&made.workspace_id, &made.id);
    Ok(made)
}
