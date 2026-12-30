//! Messages waiting behind a turn. Promotion and saving the corresponding run
//! share a transaction, so a crash cannot submit the same message twice.
use super::{
    installed, place_of,
    runs::{self, AskRequest, BuildRequest, Core, Message},
    session,
    threads::{self, ThreadDraft},
    Agents, ContextAttachment, StoreRef,
};
use crate::{
    error::{AppError, Result},
    files::{project_root, require_trusted},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub(super) id: String,
    thread_id: String,
    pub(super) text: String,
    context: Vec<ContextAttachment>,
    mode: String,
    queued_at: i64,
    #[serde(skip)]
    version: i64,
    #[serde(skip)]
    options: ThreadDraft,
}
#[derive(Serialize)]
pub struct Queue {
    pub(super) held: bool,
    pub(super) messages: Vec<Waiting>,
}

fn missing() -> AppError {
    AppError::Invalid("This message is no longer waiting.".into())
}
pub(super) fn list(db: &Connection, thread: &str) -> Result<Queue> {
    let held = db.query_row(
        "SELECT queue_held FROM threads WHERE id=?1",
        [thread],
        |r| r.get(0),
    )?;
    let mut q=db.prepare("SELECT id,text,context,mode,queued_at,version,options FROM waiting_messages WHERE thread_id=?1 ORDER BY priority DESC,rowid")?;
    let mut rows = q.query([thread])?;
    let mut messages = Vec::new();
    while let Some(r) = rows.next()? {
        messages.push(Waiting {
            id: r.get(0)?,
            thread_id: thread.into(),
            text: r.get(1)?,
            context: serde_json::from_str(&r.get::<_, String>(2)?)?,
            mode: r.get(3)?,
            queued_at: r.get(4)?,
            version: r.get(5)?,
            options: serde_json::from_str(&r.get::<_, String>(6)?)?,
        });
    }
    Ok(Queue { held, messages })
}

pub(super) fn add(
    store: &Store,
    thread: &str,
    text: &str,
    context: &[ContextAttachment],
    mode: &str,
) -> Result<()> {
    session::prompt(text, context)?;
    crate::notes::unseen::check_context(store, context)?;
    let db = store.conn();
    let info = threads::find(&db, thread)?;
    if !matches!(mode, "build" | "ask")
        || info.origin != Some(threads::Origin::Build)
        || info.temporary
    {
        return Err(AppError::Invalid(
            "Queue messages in a Build conversation.".into(),
        ));
    }
    let draft: String = db.query_row("SELECT draft FROM threads WHERE id=?1", [thread], |r| {
        r.get(0)
    })?;
    let mut options = threads::parse_draft(&draft, mode);
    if options.mode != mode || options.provider.is_none() {
        if let Some((provider,model,effort,fast))=db.query_row("SELECT provider,model,effort,fast FROM agent_runs WHERE thread_id=?1 AND mode=?2 ORDER BY queued_at DESC,rowid DESC LIMIT 1",[thread,mode],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?{
            options.provider=Some(provider);
            options.model=model;
            options.effort=effort;
            options.fast=fast;
        }else{
            let key=if mode=="build"{"buildProvider"}else{"askProvider"};
            let settings:String=db.query_row("SELECT value FROM settings WHERE key='preferences'",[],|r|r.get(0)).optional()?.unwrap_or_default();
            let settings:serde_json::Value=serde_json::from_str(&settings).unwrap_or_default();
            options.provider=settings["ai"][key].as_str().map(Into::into);
            options.model=None;
            options.effort=None;
            options.fast=None;
        }
    }
    if options.provider.is_none() {
        return Err(AppError::Invalid(
            "Choose an agent for this message first.".into(),
        ));
    }
    put(&db, thread, text, context, mode, options)
}

/// Adds a message with everything that was chosen for it.
pub(super) fn put(
    db: &Connection,
    thread: &str,
    text: &str,
    context: &[ContextAttachment],
    mode: &str,
    mut options: ThreadDraft,
) -> Result<()> {
    options.text.clear();
    options.attachments.clear();
    if db.execute("INSERT INTO waiting_messages(id,thread_id,text,context,mode,queued_at,options)
        SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE (SELECT count(*) FROM waiting_messages WHERE thread_id=?2)<100",
        params![new_id(),thread,text,serde_json::to_string(context)?,mode,now_ms(),serde_json::to_string(&options)?])?==0{
        return Err(AppError::Invalid("Send or remove a waiting message first.".into()))
    }
    Ok(())
}

pub(super) fn claim(db: &Connection, thread: &str, id: &str, version: i64) -> Result<()> {
    if db.execute("DELETE FROM waiting_messages WHERE id=?1 AND thread_id=?2 AND version=?3 AND
        (SELECT queue_held FROM threads WHERE id=?2)=0 AND id=(SELECT id FROM waiting_messages WHERE thread_id=?2 ORDER BY priority DESC,rowid LIMIT 1)",
        params![id,thread,version])?!=1{return Err(missing())}
    Ok(())
}

pub(super) fn tell(app: &AppHandle, thread: &str) {
    crate::windowing::tell(app, "queue:changed", json!({"threadId":thread}));
}

fn send(core: &Core, store: &Store, thread: &str) -> Result<()> {
    let (item, earlier, open): (_, Vec<String>, _) = {
        let db = store.conn();
        let waiting = list(&db, thread)?;
        if waiting.held {
            return Ok(());
        }
        let Some(item) = waiting.messages.into_iter().next() else {
            return Ok(());
        };
        let mut q=db.prepare("SELECT id,review FROM agent_runs WHERE thread_id=?1 AND mode=?2 ORDER BY queued_at DESC,rowid DESC LIMIT 1000")?;
        let prev = q
            .query_map([thread, &item.mode], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let open = prev
            .iter()
            .find(|(_, review)| review == "open")
            .map(|(id, _)| id.clone());
        let earlier = prev
            .into_iter()
            .rev()
            .map(|(id, _)| id)
            .filter(|id| !item.options.left.contains(id))
            .collect();
        (item, earlier, open)
    };
    let options = item.options;
    let (provider, program) = installed(options.provider.as_deref().ok_or_else(missing)?)?;
    let place = place_of(threads::get_thread(store, thread)?);
    let prompt = super::sending::with_earlier(store, &item.text, &item.context, &earlier)?;
    let message = Message {
        model: options.model,
        effort: options.effort,
        fast: options.fast,
        prompt,
        current: None,
        text: item.text,
        context: item.context,
        earlier,
        waiting: Some((item.id, item.version)),
    };
    if item.mode == "ask" {
        runs::start_ask(
            core,
            AskRequest {
                place,
                message,
                provider,
                target: None,
                program,
            },
        )?;
    } else {
        require_trusted(store, &place.workspace_id)?;
        let project_root = project_root(store, &place.workspace_id)?;
        runs::start_build(
            core,
            BuildRequest {
                helpers: options.helpers
                    && place.parent_thread_id.is_none()
                    && super::delegate::no_helpers(provider).is_none(),
                helpers_at_once: options.helpers_at_once.filter(|n| *n > 0),
                permission: options.permission,
                place,
                message,
                provider,
                continue_run_id: open,
                base: None,
                program,
                own_exe: std::env::current_exe()?,
                project_root,
            },
        )?;
    }
    Ok(())
}

pub(super) fn pump(core: &Core, thread: &str) -> Result<()> {
    if core.agents.any(|_, r| r.thread_id == thread) {
        return Ok(());
    }
    core.store.with(|s| {
        let sent = send(core, s, thread);
        if sent.is_err() && !core.agents.any(|_, r| r.thread_id == thread) {
            s.conn()
                .execute("UPDATE threads SET queue_held=1 WHERE id=?1", [thread])?;
        }
        sent
    })
}

pub(super) fn after(core: &Core, thread: &str) {
    match &core.store {
        #[cfg(test)]
        StoreRef::Direct(_) => (),
        StoreRef::App(app) => {
            let _ = pump(core, thread);
            tell(app, thread);
            let (core, thread) = (core.clone(), thread.to_string());
            std::thread::spawn(move || {
                core.store
                    .with(|s| super::quick::name_after_first(s, &core.agents, &thread))
            });
        }
    }
}

fn refresh(app: AppHandle, thread: String) -> Result<Queue> {
    let core = Core {
        store: StoreRef::App(app.clone()),
        agents: app.state::<Agents>().inner().clone(),
    };
    let sent = pump(&core, &thread);
    tell(&app, &thread);
    sent?;
    let queue = list(&app.state::<Store>().conn(), &thread)?;
    Ok(queue)
}

#[tauri::command(async)]
pub fn queue_list(store: State<'_, Store>, thread_id: String) -> Result<Queue> {
    list(&store.conn(), &thread_id)
}
#[tauri::command(async)]
pub fn queue_add(
    app: AppHandle,
    store: State<'_, Store>,
    thread_id: String,
    text: String,
    context: Vec<ContextAttachment>,
    mode: String,
) -> Result<Queue> {
    add(&store, &thread_id, &text, &context, &mode)?;
    refresh(app, thread_id)
}
#[tauri::command(async)]
pub fn queue_hold(
    app: AppHandle,
    store: State<'_, Store>,
    thread_id: String,
    held: bool,
) -> Result<Queue> {
    store.conn().execute(
        "UPDATE threads SET queue_held=?2 WHERE id=?1",
        params![thread_id, held],
    )?;
    refresh(app, thread_id)
}
#[tauri::command(async)]
pub fn queue_remove(app: AppHandle, store: State<'_, Store>, id: String) -> Result<Queue> {
    let thread = store
        .conn()
        .query_row(
            "DELETE FROM waiting_messages WHERE id=?1 RETURNING thread_id",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(missing)?;
    refresh(app, thread)
}
#[tauri::command(async)]
pub fn queue_edit(
    app: AppHandle,
    store: State<'_, Store>,
    id: String,
    text: String,
    context: Vec<ContextAttachment>,
) -> Result<Queue> {
    session::prompt(&text, &context)?;
    crate::notes::unseen::check_context(&store, &context)?;
    let thread=store.conn().query_row("UPDATE waiting_messages SET text=?2,context=?3,version=version+1 WHERE id=?1 RETURNING thread_id",params![id,text,serde_json::to_string(&context)?],|r|r.get(0)).optional()?.ok_or_else(missing)?;
    refresh(app, thread)
}
#[tauri::command(async)]
pub fn queue_send_now(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    id: String,
) -> Result<Queue> {
    let (thread, active) = {
        let mut db = store.conn();
        let tx = db.transaction()?;
        let thread:String=tx.query_row("UPDATE waiting_messages SET priority=(SELECT coalesce(max(priority),0)+1 FROM waiting_messages) WHERE id=?1 RETURNING thread_id",[id],|r|r.get(0)).optional()?.ok_or_else(missing)?;
        let active:Option<String>=tx.query_row("SELECT id FROM agent_runs WHERE thread_id=?1 AND state IN ('queued','running','waiting')",[&thread],|r|r.get(0)).optional()?;
        tx.execute(
            "UPDATE threads SET queue_held=0,send_after=?2 WHERE id=?1",
            params![thread, active],
        )?;
        tx.commit()?;
        (thread, active)
    };
    if let Some(id) = active {
        agents.cancel(&store, &id);
    }
    refresh(app, thread)
}
