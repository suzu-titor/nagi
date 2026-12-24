//! Concurrency pools, per-thread reservation, queuing, cancellation, and
//! approval tracking across simultaneous runs.
use crate::{
    agent::{
        approval,
        protocol::{self, Item},
        state_event,
    },
    error::{AppError, Result},
    git::Sandbox,
    store::{new_id, now_ms, Store},
    terminal::kill_tree,
};
use rusqlite::params;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    sync::{mpsc, Arc, Condvar, Mutex, MutexGuard},
};

pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;
pub type ThreadChangedEmit = Arc<dyn Fn(&str, &str) + Send + Sync>;
pub type PendingStart = Box<dyn FnOnce() + Send>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Build = 0,
    Helper = 1,
    Ask = 2,
}

impl Lane {
    pub const fn limit(self) -> usize {
        match self {
            Self::Build => 2,
            Self::Helper => 2,
            Self::Ask => 3,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveState {
    Queued,
    Running,
    Waiting,
}

impl LiveState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Waiting => "waiting",
        }
    }
}

#[derive(Debug, Clone)]
pub struct LiveSnapshot {
    pub state: &'static str,
    pub transcript: Vec<Item>,
    pub seq: u64,
}

pub struct LiveRun {
    pub id: String,
    pub thread_id: String,
    pub workspace_id: String,
    pub parent_run_id: Option<String>,
    pub parent_thread_id: Option<String>,
    pub lane: Lane,
    pub state: LiveState,
    pub pid: Option<u32>,
    pub cancelled: bool,
    pub questions: HashMap<String, mpsc::Sender<bool>>,
    pub transcript: Vec<Item>,
    pub seq: u64,
    pub helper_count: usize,
    pub continued_from: Option<String>,
    pub sandbox: Option<Sandbox>,
    pub emit: Emit,
    pub on_thread_changed: ThreadChangedEmit,
}

#[derive(Default)]
struct Scheduler {
    runs: HashMap<String, LiveRun>,
    queues: [VecDeque<String>; 3],
    active: [usize; 3],
    pending: HashMap<String, PendingStart>,
}

struct AgentsInner {
    sched: Mutex<Scheduler>,
    cvar: Condvar,
    accept_lock: Mutex<()>,
}

#[derive(Clone)]
pub struct Agents(Arc<AgentsInner>);

impl Default for Agents {
    fn default() -> Self {
        Self(Arc::new(AgentsInner {
            sched: Mutex::new(Scheduler::default()),
            cvar: Condvar::new(),
            accept_lock: Mutex::new(()),
        }))
    }
}

pub struct ReserveArgs {
    pub run_id: String,
    pub thread_id: String,
    pub workspace_id: String,
    pub parent_run_id: Option<String>,
    pub parent_thread_id: Option<String>,
    pub lane: Lane,
    pub continued_from: Option<String>,
    pub sandbox: Option<Sandbox>,
    pub emit: Emit,
    pub on_thread_changed: ThreadChangedEmit,
}

struct CancelledQueued {
    run_id: String,
    thread_id: String,
    workspace_id: String,
    parent_thread_id: Option<String>,
    continued_from: Option<String>,
    emit: Emit,
    on_thread_changed: ThreadChangedEmit,
}

struct ExpiredApproval {
    run_id: String,
    thread_id: String,
    request_id: String,
    emit: Emit,
}

impl Agents {
    fn lock(&self) -> MutexGuard<'_, Scheduler> {
        self.0.sched.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn accept_guard(&self) -> MutexGuard<'_, ()> {
        self.0.accept_lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Reserves the thread and either claims a running slot or enters the queue.
    /// Returns `Ok(true)` if a running slot was claimed immediately, or `Ok(false)` if queued.
    pub fn reserve(&self, args: ReserveArgs, max_helpers: usize) -> Result<bool> {
        let mut s = self.lock();
        if s.runs.values().any(|r| r.thread_id == args.thread_id) {
            return Err(AppError::Invalid(
                "This conversation already has an active run.".into(),
            ));
        }
        if let Some(parent_id) = args.parent_run_id.as_deref() {
            let Some(lead) = s.runs.get_mut(parent_id) else {
                return Err(AppError::Invalid("The lead run has already finished.".into()));
            };
            if lead.cancelled {
                return Err(AppError::Invalid("The lead run was cancelled.".into()));
            }
            if lead.helper_count >= max_helpers {
                return Err(AppError::Invalid(format!(
                    "You can start at most {max_helpers} helpers in one run."
                )));
            }
            lead.helper_count += 1;
        }
        let idx = args.lane as usize;
        let start_now = s.active[idx] < args.lane.limit();
        let state = if start_now {
            s.active[idx] += 1;
            LiveState::Running
        } else {
            s.queues[idx].push_back(args.run_id.clone());
            LiveState::Queued
        };
        s.runs.insert(
            args.run_id.clone(),
            LiveRun {
                id: args.run_id,
                thread_id: args.thread_id,
                workspace_id: args.workspace_id,
                parent_run_id: args.parent_run_id,
                parent_thread_id: args.parent_thread_id,
                lane: args.lane,
                state,
                pid: None,
                cancelled: false,
                questions: HashMap::new(),
                transcript: Vec::new(),
                seq: 0,
                helper_count: 0,
                continued_from: args.continued_from,
                sandbox: args.sandbox,
                emit: args.emit,
                on_thread_changed: args.on_thread_changed,
            },
        );
        Ok(start_now)
    }

    /// Registers the starter closure for a queued run. Returns `false` if the run
    /// was already cancelled before registration.
    pub fn set_pending(&self, run_id: &str, starter: PendingStart) -> bool {
        let mut run_now = None;
        let present = {
            let mut s = self.lock();
            if let Some(live) = s.runs.get(run_id) {
                match live.state {
                    LiveState::Queued => {
                        s.pending.insert(run_id.into(), starter);
                    }
                    LiveState::Running | LiveState::Waiting => {
                        // Promoted in the brief window between reserve and set_pending.
                        run_now = Some(starter);
                    }
                }
                true
            } else {
                false
            }
        };
        if let Some(starter) = run_now {
            std::thread::spawn(starter);
        }
        present
    }

    /// Releases a reservation when setup fails before the worker thread starts.
    pub fn abort_reservation(&self, run_id: &str) {
        let next = {
            let mut s = self.lock();
            let Some(live) = s.runs.remove(run_id) else {
                return;
            };
            if let Some(parent_id) = live.parent_run_id.as_deref() {
                if let Some(lead) = s.runs.get_mut(parent_id) {
                    lead.helper_count = lead.helper_count.saturating_sub(1);
                }
            }
            let idx = live.lane as usize;
            if live.state == LiveState::Queued {
                s.queues[idx].retain(|id| id != run_id);
                s.pending.remove(run_id);
                self.0.cvar.notify_all();
                None
            } else {
                s.active[idx] = s.active[idx].saturating_sub(1);
                let promoted = Self::promote_locked(&mut s, live.lane);
                self.0.cvar.notify_all();
                promoted
            }
        };
        if let Some(starter) = next {
            std::thread::spawn(starter);
        }
    }

    fn promote_locked(s: &mut Scheduler, lane: Lane) -> Option<PendingStart> {
        let idx = lane as usize;
        while s.active[idx] < lane.limit() {
            let next_id = s.queues[idx].pop_front()?;
            if let Some(next_live) = s.runs.get_mut(&next_id) {
                next_live.state = LiveState::Running;
                s.active[idx] += 1;
                return s.pending.remove(&next_id);
            }
        }
        None
    }

    /// Completes a running/waiting run, frees its lane slot, wakes waiters, and
    /// spawns the next queued run in that lane if one is waiting.
    pub fn complete_run(&self, run_id: &str) {
        let next = {
            let mut s = self.lock();
            let Some(live) = s.runs.remove(run_id) else {
                return;
            };
            let idx = live.lane as usize;
            if live.state != LiveState::Queued {
                s.active[idx] = s.active[idx].saturating_sub(1);
            }
            let promoted = Self::promote_locked(&mut s, live.lane);
            self.0.cvar.notify_all();
            promoted
        };
        if let Some(starter) = next {
            std::thread::spawn(starter);
        }
    }

    pub fn set_sandbox(&self, run_id: &str, sandbox: Sandbox) {
        if let Some(live) = self.lock().runs.get_mut(run_id) {
            live.sandbox = Some(sandbox);
        }
    }

    pub fn set_workspace(&self, run_id: &str, workspace_id: String) {
        if let Some(live) = self.lock().runs.get_mut(run_id) {
            live.workspace_id = workspace_id;
        }
    }

    pub fn sandbox_of(&self, run_id: &str) -> Option<Sandbox> {
        self.lock().runs.get(run_id).and_then(|l| l.sandbox.clone())
    }

    pub fn is_cancelled(&self, run_id: &str) -> bool {
        self.lock()
            .runs
            .get(run_id)
            .is_none_or(|l| l.cancelled)
    }

    pub fn set_pid_or_cancelled(&self, run_id: &str, pid: u32) -> bool {
        match self.lock().runs.get_mut(run_id) {
            Some(live) => {
                live.pid = Some(pid);
                live.cancelled
            }
            None => true,
        }
    }

    pub fn clear_pid(&self, run_id: &str) {
        if let Some(live) = self.lock().runs.get_mut(run_id) {
            live.pid = None;
        }
    }

    pub fn push_item(&self, run_id: &str, item: Item) -> Option<u64> {
        let mut s = self.lock();
        let live = s.runs.get_mut(run_id)?;
        protocol::push(&mut live.transcript, item);
        live.seq += 1;
        Some(live.seq)
    }

    pub fn is_active(&self, run_id: &str) -> bool {
        self.lock().runs.contains_key(run_id)
    }

    pub fn has_active_in_threads(&self, thread_ids: &[String]) -> bool {
        self.lock()
            .runs
            .values()
            .any(|l| thread_ids.contains(&l.thread_id))
    }

    pub fn has_active_in_workspace(&self, workspace_id: &str) -> bool {
        self.lock()
            .runs
            .values()
            .any(|l| l.workspace_id == workspace_id)
    }

    pub fn has_active_helpers(&self, lead_run_id: &str) -> bool {
        self.lock()
            .runs
            .values()
            .any(|l| l.parent_run_id.as_deref() == Some(lead_run_id))
    }

    pub fn live_snapshot(&self) -> HashMap<String, LiveSnapshot> {
        self.lock()
            .runs
            .iter()
            .map(|(id, l)| {
                (
                    id.clone(),
                    LiveSnapshot {
                        state: l.state.as_str(),
                        transcript: l.transcript.clone(),
                        seq: l.seq,
                    },
                )
            })
            .collect()
    }

    /// Blocks until every target helper run has finished (left the active/queued
    /// map) or the lead run is cancelled. Returns `false` if the lead was cancelled.
    pub fn wait_for_helpers(&self, lead_run_id: &str, task_ids: &[String]) -> bool {
        let s = self.lock();
        let s = self
            .0
            .cvar
            .wait_while(s, |sched| {
                let lead_cancelled = sched
                    .runs
                    .get(lead_run_id)
                    .is_none_or(|l| l.cancelled);
                if lead_cancelled {
                    return false;
                }
                task_ids.iter().any(|tid| sched.runs.contains_key(tid))
            })
            .unwrap_or_else(|e| e.into_inner());
        s.runs
            .get(lead_run_id)
            .is_some_and(|l| !l.cancelled)
    }

    /// Cancels `run_id`, plus any active or queued helpers whose `parent_run_id`
    /// is `run_id` (even if the lead itself has already ended). Race-free with
    /// starting and finishing.
    pub fn cancel(&self, store: Option<&Store>, run_id: &str) {
        let mut pids = Vec::new();
        let mut queued = Vec::new();
        let mut expired = Vec::new();
        {
            let mut s = self.lock();
            let mut targets = Vec::new();
            if s.runs.contains_key(run_id) {
                targets.push(run_id.to_string());
            }
            for (id, live) in &s.runs {
                if live.parent_run_id.as_deref() == Some(run_id) {
                    targets.push(id.clone());
                }
            }
            if targets.is_empty() {
                return;
            }
            for target_id in targets {
                let is_queued = s
                    .runs
                    .get(&target_id)
                    .is_some_and(|l| l.state == LiveState::Queued);
                if is_queued {
                    if let Some(live) = s.runs.remove(&target_id) {
                        s.queues[live.lane as usize].retain(|id| id != &target_id);
                        s.pending.remove(&target_id);
                        queued.push(CancelledQueued {
                            run_id: live.id,
                            thread_id: live.thread_id,
                            workspace_id: live.workspace_id,
                            parent_thread_id: live.parent_thread_id,
                            continued_from: live.continued_from,
                            emit: live.emit,
                            on_thread_changed: live.on_thread_changed,
                        });
                    }
                } else if let Some(live) = s.runs.get_mut(&target_id) {
                    live.cancelled = true;
                    let emit = live.emit.clone();
                    let thread_id = live.thread_id.clone();
                    for (req_id, _tx) in live.questions.drain() {
                        // Dropping `_tx` immediately unblocks the waiting approval with `false`.
                        expired.push(ExpiredApproval {
                            run_id: target_id.clone(),
                            thread_id: thread_id.clone(),
                            request_id: req_id,
                            emit: emit.clone(),
                        });
                    }
                    if let Some(pid) = live.pid {
                        pids.push(pid);
                    }
                }
            }
        }
        let now = now_ms();
        // Update queued rows in SQLite BEFORE waking waiters so `wait_for_helpers`
        // never observes a cancelled helper still labelled `queued`.
        for q in &queued {
            if let Some(store) = store {
                let _ = store.conn().execute(
                    "UPDATE agent_runs SET state = 'cancelled', review = 'none', sandbox = '', base = '', ended_at = ?2 WHERE id = ?1",
                    params![q.run_id, now],
                );
                if let Some(old_id) = q.continued_from.as_deref() {
                    let _ = store.conn().execute(
                        "UPDATE agent_runs SET review = 'open' WHERE id = ?1 AND review = 'continued'",
                        [old_id],
                    );
                }
            }
        }
        for item in &expired {
            if let Some(store) = store {
                let _ = store.conn().execute(
                    "UPDATE approvals SET answer = 'expired', answered_at = ?2 WHERE id = ?1 AND answer IS NULL",
                    params![item.request_id, now],
                );
            }
        }
        // Wake blocked `wait_for_helpers` callers now that DB rows reflect cancellation.
        {
            let _s = self.lock();
            self.0.cvar.notify_all();
        }
        for pid in pids {
            kill_tree(pid);
        }
        for item in expired {
            (item.emit)(answered_event(
                &item.run_id,
                &item.thread_id,
                &item.request_id,
                "expired",
            ));
        }
        for q in queued {
            let mut ev = state_event(&q.run_id, &q.thread_id, "cancelled", None);
            ev["review"] = json!("none");
            (q.emit)(ev);
            (q.on_thread_changed)(&q.workspace_id, &q.thread_id);
            if let Some(pt) = q.parent_thread_id.as_deref() {
                (q.on_thread_changed)(&q.workspace_id, pt);
            }
        }
    }

    pub fn cancel_all(&self) {
        let ids: Vec<_> = self.lock().runs.keys().cloned().collect();
        for id in ids {
            self.cancel(None, &id);
        }
    }

    /// Answers a waiting approval question. Both `run_id` and `request_id` must match.
    pub fn respond(
        &self,
        store: Option<&Store>,
        run_id: &str,
        request_id: &str,
        allow: bool,
    ) -> Result<()> {
        let found = {
            let mut s = self.lock();
            let Some(live) = s.runs.get_mut(run_id) else {
                return Err(AppError::NotFound("That question is no longer open.".into()));
            };
            let Some(tx) = live.questions.remove(request_id) else {
                return Err(AppError::NotFound("That question is no longer open.".into()));
            };
            if live.questions.is_empty() && !live.cancelled {
                live.state = LiveState::Running;
            }
            (tx, live.thread_id.clone(), live.emit.clone())
        };
        let (tx, thread_id, emit) = found;
        let answer = if allow { "allowed" } else { "refused" };
        if let Some(store) = store {
            let _ = store.conn().execute(
                "UPDATE approvals SET answer = ?2, answered_at = ?3 WHERE id = ?1 AND answer IS NULL",
                params![request_id, answer, now_ms()],
            );
        }
        emit(answered_event(run_id, &thread_id, request_id, answer));
        tx.send(allow)
            .map_err(|_| AppError::NotFound("That question is no longer open.".into()))
    }

    /// Records a new approval question, emits events, and blocks until answered or cancelled.
    pub fn ask(
        &self,
        store: Option<&Store>,
        run_id: &str,
        thread_id: &str,
        q: approval::Question,
        emit: &Emit,
    ) -> bool {
        let request_id = new_id();
        let asked_at = now_ms();
        let detail = protocol::describe(&q.name, &q.input);
        let name = q.name;
        let (tx, rx) = mpsc::channel();
        {
            let mut s = self.lock();
            match s.runs.get_mut(run_id) {
                Some(live) if !live.cancelled => {
                    live.state = LiveState::Waiting;
                    live.questions.insert(request_id.clone(), tx);
                }
                _ => return false,
            }
        }
        if let Some(store) = store {
            let _ = store.conn().execute(
                "INSERT INTO approvals (id, run_id, name, detail, asked_at, answer, answered_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL)",
                params![request_id, run_id, name, detail, asked_at],
            );
            // Re-check after saving: if the run was cancelled meanwhile, expire the
            // row right away and do not emit an out-of-order `approval` or `waiting`.
            let still_open = self.lock().runs.get(run_id).is_some_and(|l| {
                !l.cancelled && l.questions.contains_key(&request_id)
            });
            if !still_open {
                let _ = store.conn().execute(
                    "UPDATE approvals SET answer = 'expired', answered_at = ?2 WHERE id = ?1 AND answer IS NULL",
                    params![request_id, now_ms()],
                );
                return false;
            }
        }
        emit(json!({
            "runId": run_id,
            "threadId": thread_id,
            "at": asked_at,
            "kind": "approval",
            "requestId": request_id,
            "name": name,
            "detail": detail,
        }));
        emit(state_event(run_id, thread_id, "waiting", None));
        let allow = rx.recv().unwrap_or(false);
        let resumed = self
            .lock()
            .runs
            .get(run_id)
            .is_some_and(|l| l.questions.is_empty() && !l.cancelled);
        if resumed {
            emit(state_event(run_id, thread_id, "running", None));
        }
        allow
    }

    /// Marks any unanswered approvals for `run_id` as `'expired'` and emits `answered`.
    pub fn expire_open_approvals(
        &self,
        store: &Store,
        run_id: &str,
        thread_id: &str,
        emit: &Emit,
    ) {
        let mut req_ids: Vec<String> = Vec::new();
        {
            if let Some(live) = self.lock().runs.get_mut(run_id) {
                for (req_id, _tx) in live.questions.drain() {
                    req_ids.push(req_id);
                }
            }
        }
        let now = now_ms();
        let db_open: Vec<String> = {
            let conn = store.conn();
            let mut q = match conn
                .prepare("SELECT id FROM approvals WHERE run_id = ?1 AND answer IS NULL")
            {
                Ok(q) => q,
                Err(_) => return,
            };
            let list: Vec<String> = q
                .query_map([run_id], |r| r.get::<_, String>(0))
                .ok()
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
                .unwrap_or_default();
            let _ = conn.execute(
                "UPDATE approvals SET answer = 'expired', answered_at = ?2 WHERE run_id = ?1 AND answer IS NULL",
                params![run_id, now],
            );
            list
        };
        for id in db_open {
            if !req_ids.contains(&id) {
                req_ids.push(id);
            }
        }
        for req_id in req_ids {
            emit(answered_event(run_id, thread_id, &req_id, "expired"));
        }
    }
}

pub fn answered_event(run_id: &str, thread_id: &str, request_id: &str, answer: &str) -> Value {
    json!({
        "runId": run_id,
        "threadId": thread_id,
        "at": now_ms(),
        "kind": "answered",
        "requestId": request_id,
        "answer": answer,
    })
}
