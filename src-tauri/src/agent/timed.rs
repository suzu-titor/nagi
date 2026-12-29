//! Builds that start at a time the person chose. Each is written by the person, and starts
//! like one sent by hand: in a trusted project, with the same limit of builds at once and the
//! same questions. They only start while Nagi is open. A time that passed while it was closed
//! is offered once and never made up for by itself.
use super::{
    delegate, installed, limits, place,
    protocol::Provider,
    queue,
    runs::Core,
    schedule::{Agents, Choices, Permission, UsualPlace},
    threads::{self, Origin, ThreadDraft},
    StoreRef,
};
use crate::{
    commits::WorkPlace,
    error::{AppError, Result},
    files::require_trusted,
    store::{new_id, now_ms, Store},
    t3,
};
use chrono::{DateTime, Datelike, Days, Local, NaiveTime, TimeDelta, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const TICK: Duration = Duration::from_secs(10);
/// Later than this, as after the computer slept, a time counts as missed.
const LATE: i64 = 10 * 60 * 1000;
const MINUTE: i64 = 60 * 1000;
const LEAST_MINUTES: i64 = 5;
const MOST_MINUTES: i64 = 60 * 24 * 90;
const MAX_TASKS: i64 = 100;
const MAX_TITLE: usize = 120;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum When {
    Once {
        at: i64,
    },
    /// At a time of day as "09:30", on these weekdays. 0 is Sunday.
    Days {
        time: String,
        days: Vec<u32>,
    },
    Every {
        minutes: i64,
    },
}

impl When {
    fn check(&self) -> Result<()> {
        let fine = match self {
            Self::Once { .. } => true,
            Self::Days { time, days } => {
                clock(time).is_some() && !days.is_empty() && days.iter().all(|d| *d < 7)
            }
            Self::Every { minutes } => (LEAST_MINUTES..=MOST_MINUTES).contains(minutes),
        };
        let wrong = match self {
            Self::Every { .. } => "Choose a gap of at least 5 minutes and at most 90 days.",
            _ => "Choose a time and at least one day.",
        };
        fine.then_some(()).ok_or(AppError::Invalid(wrong.into()))
    }

    /// The first time after `after`. `from` is the last one, whose beat a gap keeps to.
    pub(super) fn next<Z: TimeZone>(&self, from: i64, after: i64, zone: &Z) -> Option<i64> {
        match self {
            Self::Once { at } => (*at > after).then_some(*at),
            Self::Every { minutes } => {
                let gap = minutes * MINUTE;
                let passed = (after - from).max(0) / gap;
                Some(from + (passed + 1) * gap)
            }
            Self::Days { time, days } => {
                let time = clock(time)?;
                let today = DateTime::from_timestamp_millis(after)?
                    .with_timezone(zone)
                    .date_naive();
                (0..=7).find_map(|ahead| {
                    let day = today.checked_add_days(Days::new(ahead))?;
                    if !days.contains(&day.weekday().num_days_from_sunday()) {
                        return None;
                    }
                    let at = on_the_clock(zone, day.and_time(time))?;
                    (at > after).then_some(at)
                })
            }
        }
    }
}

fn clock(time: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(time, "%H:%M").ok()
}

/// An hour that the clocks skip in spring starts when they have moved on.
fn on_the_clock<Z: TimeZone>(zone: &Z, at: chrono::NaiveDateTime) -> Option<i64> {
    (0..=4).find_map(|quarters| {
        let at = at + TimeDelta::minutes(quarters * 30);
        let found = zone.from_local_datetime(&at).earliest()?;
        Some(found.timestamp_millis())
    })
}

/// What the person writes down about a task.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// None makes a new one.
    pub id: Option<String>,
    pub workspace_id: String,
    pub title: String,
    pub text: String,
    pub provider: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    #[serde(default)]
    /// None leaves it to the assistant's own set-up.
    pub fast: Option<bool>,
    pub permission: Option<Permission>,
    pub place: Option<WorkPlace>,
    pub when: When,
    /// Goes on in one conversation instead of making a new one each time.
    pub same_thread: bool,
}

/// How it went the last time.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Last {
    pub at: i64,
    /// A state of a run, or "queued" while its message waits, or "gone".
    pub state: String,
    pub message: Option<String>,
    /// None once the conversation was deleted.
    pub thread_id: Option<String>,
    #[serde(skip)]
    run_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    #[serde(flatten)]
    pub plan: Plan,
    pub paused: bool,
    pub next_at: Option<i64>,
    pub missed_at: Option<i64>,
    pub waits_until: Option<i64>,
    pub last: Option<Last>,
}

fn gone() -> AppError {
    AppError::NotFound("That task no longer exists.".into())
}

fn from_row(r: &Row) -> rusqlite::Result<Task> {
    let read = |raw: Option<String>| raw.and_then(|v| serde_json::from_str(&v).ok());
    let last_at: Option<i64> = r.get("last_at")?;
    let problem: Option<String> = r.get("problem")?;
    let state: Option<String> = r.get("run_state")?;
    let said: Option<String> = r.get("run_message")?;
    let thread_id = r.get("thread_id")?;
    let run_id = r.get("run_id")?;
    Ok(Task {
        plan: Plan {
            id: r.get("id")?,
            workspace_id: r.get("workspace_id")?,
            title: r.get("title")?,
            text: r.get("text")?,
            provider: r.get("provider")?,
            model: r.get("model")?,
            effort: r.get("effort")?,
            fast: r.get("fast")?,
            permission: r
                .get::<_, Option<String>>("permission")?
                .and_then(|id| Permission::from_id(&id)),
            place: r
                .get::<_, Option<String>>("place")?
                .and_then(|v| serde_json::from_str(&v).ok()),
            // One that can't be read never comes round.
            when: read(r.get("times")?).unwrap_or(When::Once { at: 0 }),
            same_thread: r.get("same_thread")?,
        },
        paused: r.get("paused")?,
        next_at: r.get("next_at")?,
        missed_at: r.get("missed_at")?,
        waits_until: r.get("waits_until")?,
        last: last_at.map(|at| Last {
            at,
            state: match (&problem, state) {
                (Some(_), _) => "failed".into(),
                (None, Some(state)) => state,
                // The person took the message back, or deleted the conversation.
                (None, None) => "gone".into(),
            },
            message: problem.or(said),
            thread_id,
            run_id,
        }),
    })
}

/// A task with the run it last started: the first one with its words since then.
const TASKS: &str = "SELECT t.*, r.id AS run_id, r.message AS run_message, coalesce(r.state, (
      SELECT 'queued' FROM waiting_messages WHERE thread_id = t.thread_id AND text = t.last_text
        LIMIT 1)) AS run_state
    FROM scheduled_tasks t LEFT JOIN agent_runs r ON r.id = (
      SELECT id FROM agent_runs WHERE thread_id = t.thread_id AND queued_at >= t.last_at
        AND text = t.last_text ORDER BY queued_at, rowid LIMIT 1)";

pub fn list(store: &Store) -> Result<Vec<Task>> {
    let db = store.conn();
    let mut query = db.prepare(&format!("{TASKS} ORDER BY t.created_at, t.rowid"))?;
    let found = query.query_map([], from_row)?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

fn find(db: &Connection, id: &str) -> Result<Task> {
    let query = format!("{TASKS} WHERE t.id = ?1");
    db.query_row(&query, [id], from_row)
        .optional()?
        .ok_or_else(gone)
}

fn get(store: &Store, id: &str) -> Result<Task> {
    find(&store.conn(), id)
}

pub fn save(store: &Store, plan: &Plan, now: i64) -> Result<String> {
    let title: String = plan.title.trim().chars().take(MAX_TITLE).collect();
    let title = match title.as_str() {
        "" => threads::auto_title(&plan.text),
        _ => Some(title),
    };
    let Some(title) = title.filter(|_| !plan.text.trim().is_empty()) else {
        return Err(AppError::Invalid("Write what should be done.".into()));
    };
    let provider = Provider::from_id(&plan.provider)
        .ok_or_else(|| AppError::Invalid("Choose who builds.".into()))?;
    super::ask::validate_model(provider, plan.model.as_deref())?;
    super::ask::validate_effort(provider, plan.model.as_deref(), plan.effort.as_deref())?;
    plan.when.check()?;
    require_trusted(store, &plan.workspace_id)?;
    // Only a folder that will be made. An existing one could be gone by then.
    let place = plan.place.clone().map(|place| match place {
        WorkPlace::Worktree { base, .. } => WorkPlace::Worktree {
            branch: None,
            base,
            path: None,
        },
        other => other,
    });
    let db = store.conn();
    let before = match &plan.id {
        Some(id) => Some(find(&db, id)?),
        None => None,
    };
    let same_times = before.as_ref().is_some_and(|b| b.plan.when == plan.when);
    let next = match &before {
        Some(b) if same_times => b.next_at,
        _ => plan.when.next(now, now, &Local),
    };
    if next.is_none() && !same_times {
        return Err(AppError::Invalid(
            "That time has passed. Choose a later one.".into(),
        ));
    }
    let id = plan.id.clone().unwrap_or_else(new_id);
    let count: i64 = db.query_row("SELECT count(*) FROM scheduled_tasks", [], |r| r.get(0))?;
    if before.is_none() && count >= MAX_TASKS {
        return Err(AppError::Invalid(
            "Delete a task you no longer need first.".into(),
        ));
    }
    // Another project means another conversation, too.
    db.execute(
        "INSERT INTO scheduled_tasks (id, workspace_id, title, text, provider, model, effort, fast,
           permission, place, times, same_thread, next_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
           thread_id = CASE WHEN workspace_id = excluded.workspace_id THEN thread_id END,
           last_at = CASE WHEN workspace_id = excluded.workspace_id THEN last_at END,
           workspace_id = excluded.workspace_id, title = excluded.title, text = excluded.text,
           provider = excluded.provider, model = excluded.model, effort = excluded.effort,
           fast = excluded.fast, permission = excluded.permission, place = excluded.place,
           times = excluded.times, same_thread = excluded.same_thread,
           next_at = excluded.next_at, waits_until = NULL",
        params![
            id,
            plan.workspace_id,
            title,
            plan.text.trim(),
            provider.id(),
            plan.model,
            plan.effort,
            plan.fast,
            plan.permission.map(Permission::id),
            place.map(|p| serde_json::to_string(&p)).transpose()?,
            serde_json::to_string(&plan.when)?,
            plan.same_thread,
            next,
            now
        ],
    )?;
    Ok(id)
}

pub fn pause(store: &Store, id: &str, paused: bool, now: i64) -> Result<()> {
    let db = store.conn();
    let task = find(&db, id)?;
    // Going on starts from now: what passed during the pause was not wanted.
    let next = match (&task.plan.when, paused) {
        (_, true) => task.next_at,
        (when, false) => when.next(now, now, &Local),
    };
    if next.is_none() && !paused {
        return Err(AppError::Invalid(
            "Its time has passed. Edit it and choose a later one.".into(),
        ));
    }
    db.execute(
        "UPDATE scheduled_tasks SET paused = ?2, next_at = ?3, waits_until = NULL WHERE id = ?1",
        params![id, paused, next],
    )?;
    Ok(())
}

/* Its time ------------------------------------------------------------------ */

/// The tasks to start now. Every one is moved on to its next time first, so nothing can start
/// twice. `starting` is Nagi's own start, when every time before is a missed one.
pub(super) fn due(store: &Store, now: i64, starting: bool) -> Result<Vec<String>> {
    let mut db = store.conn();
    let tx = db.transaction()?;
    let passed: Vec<Task> = tx
        .prepare(&format!(
            "{TASKS} WHERE t.paused = 0 AND coalesce(t.waits_until, t.next_at) <= ?1
             ORDER BY coalesce(t.waits_until, t.next_at)"
        ))?
        .query_map([now], from_row)?
        .collect::<rusqlite::Result<_>>()?;
    let mut ready = Vec::new();
    for task in passed {
        let Some(id) = task.plan.id else { continue };
        let was = task.waits_until.or(task.next_at).unwrap_or(now);
        let missed = starting || now - was > LATE;
        let beat = task.next_at.unwrap_or(now);
        let next = match task.next_at {
            Some(at) if at > now => Some(at),
            _ => task.plan.when.next(beat, now, &Local),
        };
        tx.execute(
            "UPDATE scheduled_tasks SET next_at = ?2, waits_until = NULL,
               missed_at = CASE WHEN ?3 THEN ?4 ELSE missed_at END WHERE id = ?1",
            params![id, next, missed, was],
        )?;
        if !missed {
            ready.push(id);
        }
    }
    tx.commit()?;
    Ok(ready)
}

/// The conversation it works in this time. True if it was made for this.
fn conversation(store: &Store, plan: &Plan, last: Option<&str>) -> Result<(String, bool)> {
    let db = store.conn();
    if let Some(id) = last.filter(|_| plan.same_thread) {
        let usable: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM threads t WHERE id = ?1 AND workspace_id = ?2
               AND origin = 'build'
               AND (SELECT count(*) FROM agent_runs WHERE thread_id = t.id) < ?3)",
            params![id, plan.workspace_id, threads::MAX_RUNS_PER_THREAD],
            |r| r.get(0),
        )?;
        if usable {
            return Ok((id.into(), false));
        }
    }
    drop(db);
    let made = threads::create_thread(store, &plan.workspace_id, Origin::Build)?;
    threads::rename_thread(store, &made.id, &plan.title)?;
    place::record(&store.conn(), &made.id, plan.place.as_ref())?;
    Ok((made.id, true))
}

fn options(plan: &Plan, provider: Provider, helpers: bool) -> ThreadDraft {
    ThreadDraft {
        provider: Some(provider.id().into()),
        model: plan.model.clone(),
        effort: plan.effort.clone(),
        fast: plan.fast,
        helpers: helpers && delegate::no_helpers(provider).is_none(),
        permission: plan.permission,
        ..ThreadDraft::empty("build")
    }
}

/// How starting it went.
#[derive(Debug, PartialEq)]
pub(super) enum Began {
    Yes,
    /// The provider's limit is used up until then.
    Full(i64),
    /// What it did last still goes on, so this time is left out.
    Busy,
}

/// What nobody chose for this task: first the project's own defaults say it, as they do for a
/// build by hand. After them come the settings, which the build looks up itself.
fn with_project_defaults(store: &Store, plan: &Plan) -> Result<Plan> {
    let found: Option<(Option<String>, Option<String>)> = store
        .conn()
        .query_row(
            "SELECT default_permission, default_place FROM project_looks WHERE workspace_id = ?1",
            [&plan.workspace_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (permission, place) = found.unwrap_or_default();
    let place = place.and_then(|kind| match kind.as_str() {
        "project" => Some(WorkPlace::Project),
        "copy" => Some(WorkPlace::Copy),
        "worktree" => Some(WorkPlace::Worktree {
            branch: None,
            base: None,
            path: None,
        }),
        _ => None,
    });
    Ok(Plan {
        permission: plan
            .permission
            .or_else(|| permission.and_then(|id| Permission::from_id(&id))),
        place: plan.place.clone().or(place),
        ..plan.clone()
    })
}

/// Starts it like a message sent by hand. `ready` says until when the provider is full, and
/// `send` sends what waits in a conversation.
pub(super) fn begin(
    store: &Store,
    task: &Task,
    now: i64,
    ready: impl FnOnce(Provider) -> Result<Option<i64>>,
    send: impl FnOnce(&str) -> Result<()>,
) -> Result<Began> {
    let plan = &with_project_defaults(store, &task.plan)?;
    let last = task.last.as_ref();
    if last.is_some_and(|l| matches!(l.state.as_str(), "queued" | "running" | "waiting")) {
        return Ok(Began::Busy);
    }
    require_trusted(store, &plan.workspace_id)?;
    let provider = Provider::from_id(&plan.provider).ok_or_else(gone)?;
    if let Some(until) = ready(provider)? {
        return Ok(Began::Full(until));
    }
    let settings = crate::workspace::preferences(store)?;
    let helpers = settings["ai"]["helpers"].as_bool().unwrap_or(true);
    let before = last.and_then(|l| l.thread_id.as_deref());
    let (thread, made) = conversation(store, plan, before)?;
    let chosen = options(plan, provider, helpers);
    if made {
        // Who opens it can go on in it with the same choices.
        threads::save_draft(store, &thread, &chosen)?;
    }
    // By itself, because sending needs the database too.
    let put = queue::put(&store.conn(), &thread, &plan.text, &[], "build", chosen);
    if let Err(e) = put.and_then(|()| send(&thread)) {
        // Nothing was said in it, so nobody needs to find it.
        if made {
            store.conn().execute(
                "DELETE FROM threads WHERE id = ?1
                   AND NOT EXISTS (SELECT 1 FROM agent_runs WHERE thread_id = ?1)",
                [&thread],
            )?;
        }
        return Err(e);
    }
    store.conn().execute(
        "UPDATE scheduled_tasks SET thread_id = ?2, last_at = ?3, last_text = ?4, problem = NULL,
           waits_until = NULL, missed_at = NULL WHERE id = ?1",
        params![plan.id, thread, now, plan.text],
    )?;
    Ok(Began::Yes)
}

/// Runs a task and writes down what kept it from starting.
fn run(core: &Core, id: &str) -> Result<Began> {
    let now = now_ms();
    let began = core.store.with(|store| {
        let task = get(store, id)?;
        let ready = |provider: Provider| {
            let (provider, program) = installed(provider.id())?;
            Ok(limits::full_until(store, provider, &program))
        };
        begin(store, &task, now, ready, |thread| queue::pump(core, thread))
    });
    core.store.with(|store| note(store, id, now, &began))?;
    began
}

fn note(store: &Store, id: &str, now: i64, began: &Result<Began>) -> Result<()> {
    let db = store.conn();
    match began {
        Ok(Began::Full(until)) => db.execute(
            "UPDATE scheduled_tasks SET waits_until = ?2, missed_at = NULL WHERE id = ?1",
            params![id, until],
        )?,
        Err(e) => db.execute(
            "UPDATE scheduled_tasks SET problem = ?2, last_at = ?3, missed_at = NULL WHERE id = ?1",
            params![id, e.to_string(), now],
        )?,
        Ok(_) => 0,
    };
    Ok(())
}

/* While Nagi is open --------------------------------------------------------- */

fn core_of(app: &AppHandle) -> Core {
    Core {
        store: StoreRef::App(app.clone()),
        agents: app.state::<Agents>().inner().clone(),
    }
}

fn tell(app: &AppHandle) {
    crate::windowing::tell(app, "tasks:changed", json!(null));
}

/// As `begin`, in the Build that is a service of its own.
fn begin_in_build(app: &AppHandle, task: &Task, id: &str) -> Result<Began> {
    let store = app.state::<Store>();
    let plan = with_project_defaults(&store, &task.plan)?;
    let last = t3::task_thread(app, id).flatten();
    if last
        .as_ref()
        .is_some_and(|l| matches!(l.state, "running" | "waiting"))
    {
        return Ok(Began::Busy);
    }
    require_trusted(&store, &plan.workspace_id)?;
    // Build finds the assistants by itself. Nagi only knows whether this one is used up.
    if let Ok((provider, program)) = installed(&plan.provider) {
        if let Some(until) = limits::full_until(&store, provider, &program) {
            return Ok(Began::Full(until));
        }
    }
    let usual = Choices::from(&crate::workspace::preferences(&store)?);
    let permissions = match plan.permission.unwrap_or(usual.permission) {
        Permission::All => t3::Permissions::Ask,
        Permission::Edits => t3::Permissions::Edits,
        Permission::Auto => t3::Permissions::Full,
    };
    let place = match (&plan.place, usual.place) {
        (Some(WorkPlace::Project), _) | (None, UsualPlace::Project) => t3::Place::Project,
        // A copy of its own is a worktree there.
        _ => t3::Place::Worktree,
    };
    let thread = last
        .filter(|l| plan.same_thread && l.workspace_id.as_ref() == Some(&plan.workspace_id))
        .map(|l| l.id);
    let start = t3::TaskStart {
        workspace_id: plan.workspace_id,
        title: plan.title,
        text: plan.text.clone(),
        provider: plan.provider,
        model: plan.model,
        permissions,
        place,
        thread,
    };
    t3::start_task(app, id, start)?;
    store.conn().execute(
        "UPDATE scheduled_tasks SET thread_id = NULL, last_at = ?2, last_text = ?3,
           problem = NULL, waits_until = NULL, missed_at = NULL WHERE id = ?1",
        params![id, now_ms(), plan.text],
    )?;
    Ok(Began::Yes)
}

fn start(app: &AppHandle, id: &str) -> Result<Began> {
    if t3::is_here(app) {
        let store = app.state::<Store>();
        let task = get(&store, id)?;
        let began = begin_in_build(app, &task, id);
        note(&store, id, now_ms(), &began)?;
        tell(app);
        return began;
    }
    let core = core_of(app);
    let began = run(&core, id);
    let task = get(&app.state::<Store>(), id);
    if let (Ok(Began::Yes), Ok(task)) = (&began, task) {
        if let Some(thread) = task.last.and_then(|l| l.thread_id) {
            queue::tell(app, &thread);
            core.agents.changed(&task.plan.workspace_id, &thread);
        }
    }
    tell(app);
    began
}

/// Watches the clock for as long as Nagi is open.
pub fn follow(app: AppHandle) {
    std::thread::spawn(move || {
        let look = |starting| due(&app.state::<Store>(), now_ms(), starting).unwrap_or_default();
        look(true);
        loop {
            std::thread::sleep(TICK);
            for id in look(false) {
                // What went wrong stands with the task.
                let _ = start(&app, &id);
            }
        }
    });
}

/// How it stands with one that worked in Build. A start that failed has no conversation.
fn as_in_build(app: &AppHandle, task: &mut Task) {
    let (Some(id), Some(last)) = (&task.plan.id, &mut task.last) else {
        return;
    };
    if last.state != "gone" || !t3::is_here(app) {
        return;
    }
    if let Some(Some(thread)) = t3::task_thread(app, id) {
        last.state = thread.state.into();
        last.thread_id = Some(thread.id);
    }
}

#[tauri::command(async)]
pub fn task_list(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
) -> Result<Vec<Task>> {
    let mut tasks = list(&store)?;
    for task in &mut tasks {
        as_in_build(&app, task);
    }
    for last in tasks.iter_mut().filter_map(|t| t.last.as_mut()) {
        // Whether it waits for the person is only known while it is at work.
        let now = last.run_id.as_deref().and_then(|id| agents.state_of(id));
        if let Some(state) = now {
            last.state = state.into();
        }
    }
    Ok(tasks)
}

#[tauri::command(async)]
pub fn task_save(app: AppHandle, store: State<'_, Store>, plan: Plan) -> Result<Task> {
    let id = save(&store, &plan, now_ms())?;
    tell(&app);
    get(&store, &id)
}

#[tauri::command(async)]
pub fn task_pause(
    app: AppHandle,
    store: State<'_, Store>,
    id: String,
    paused: bool,
) -> Result<Task> {
    pause(&store, &id, paused, now_ms())?;
    tell(&app);
    get(&store, &id)
}

/// Starts it now, whatever its time is. Its next time stays.
#[tauri::command(async)]
pub fn task_run(app: AppHandle, store: State<'_, Store>, id: String) -> Result<Task> {
    if start(&app, &id)? == Began::Busy {
        return Err(AppError::Invalid(
            "What it started last is not done yet.".into(),
        ));
    }
    get(&store, &id)
}

/// Lets a missed time go.
#[tauri::command(async)]
pub fn task_skip(app: AppHandle, store: State<'_, Store>, id: String) -> Result<Task> {
    store.conn().execute(
        "UPDATE scheduled_tasks SET missed_at = NULL WHERE id = ?1",
        [&id],
    )?;
    tell(&app);
    get(&store, &id)
}

/// Its conversations stay.
#[tauri::command(async)]
pub fn task_delete(app: AppHandle, store: State<'_, Store>, id: String) -> Result<()> {
    let deleted = store
        .conn()
        .execute("DELETE FROM scheduled_tasks WHERE id = ?1", [&id])?;
    if deleted == 0 {
        return Err(gone());
    }
    tell(&app);
    Ok(())
}
