//! Which runs are live, which wait for a free place, and the one numbered line
//! of events about each of them.
//!
//! Two rules hold everywhere. What a person must be able to rely on later is
//! saved before it is acted on or told. And an event gets its number, changes
//! the live run and is handed to the one sender under the same lock, so a
//! freshly loaded run and the events after it always fit together.
//!
//! Lock order: a review decision, then the database, then the scheduler.
#[path = "choices.rs"]
pub mod choices;
use super::{
    approval::{Answer, Question, MAX_SAID},
    process::Tree,
    protocol::{self, Item},
};
use crate::{
    error::{AppError, Result},
    git::Sandbox,
    preview::Previews,
    store::{new_id, now_ms, Store},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    sync::{mpsc, Arc, Condvar, Mutex, MutexGuard},
    time::Duration,
};

/// More than anyone reads, and little enough to save and show.
const MAX_TRANSCRIPT: usize = 4 * 1024 * 1024;
const MAX_ITEMS: usize = 20_000;
const MAX_TOOL_NAME: usize = 200;
/// How long an agent that was told to stop may take before it is stopped.
const LAST_WORDS: Duration = Duration::from_millis(1500);
/// Far more than an agent asks at once, and few enough to look through.
const MAX_QUESTIONS: usize = 50;

/// What the interface is told.
pub enum Out {
    Event(Value),
    Changed {
        workspace_id: String,
        thread_id: String,
    },
}
/// Does a run's work, from making its copy to its end.
pub type Starter = Box<dyn FnOnce() + Send>;

/// Counted separately, so a lead that waits for helpers can never block them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Build = 0,
    Helper = 1,
    Ask = 2,
}

/// Questions change nothing and are quick, so their number is not a setting.
const ASKS_AT_ONCE: usize = 3;
const MOST_BUILDS: u64 = 4;
/// The most that a limit for helpers can be. Without one there is none.
const MOST_HELPERS: u64 = 50;

/// What a build does without asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    /// Nothing: changes to files and commands wait for the person.
    All,
    /// Changes to files in its copy. Commands wait.
    Edits,
    /// Everything.
    Auto,
}

impl Permission {
    /// Only the exact word lets everything through.
    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "all" => Some(Self::All),
            "edits" => Some(Self::Edits),
            "auto" => Some(Self::Auto),
            _ => None,
        }
    }
    pub const fn id(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Edits => "edits",
            Self::Auto => "auto",
        }
    }
}

/// Where the builds of a new conversation work when nobody chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsualPlace {
    Project,
    Worktree,
    Copy,
}

/// What the person has set for all agents.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Choices {
    pub builds: usize,
    /// The most there is means no limit.
    pub helpers: usize,
    /// For builds that have no choice of their own.
    pub permission: Permission,
    pub place: UsualPlace,
    /// Builds may use a page of their own.
    pub pages: bool,
    /// Conversations without activity for this long are settled. 0 is never.
    pub settle_after_days: i64,
}

impl Choices {
    /// Reads the saved settings. What is missing or damaged has its usual value.
    pub fn from(settings: &Value) -> Self {
        let ai = &settings["ai"];
        let count = |key: &str, usual: u64, most: u64| {
            ai[key].as_u64().unwrap_or(usual).clamp(1, most) as usize
        };
        Self {
            builds: count("builds", 2, MOST_BUILDS),
            helpers: match ai["helpersAtOnce"].as_u64() {
                None | Some(0) => usize::MAX,
                Some(_) => count("helpersAtOnce", 1, MOST_HELPERS),
            },
            permission: ai["approvals"]
                .as_str()
                .and_then(Permission::from_id)
                .unwrap_or(Permission::Edits),
            place: match ai["place"].as_str() {
                Some("worktree") => UsualPlace::Worktree,
                Some("copy") => UsualPlace::Copy,
                _ => UsualPlace::Project,
            },
            pages: ai["ownPage"].as_bool().unwrap_or(true),
            settle_after_days: ai["settleAfterDays"].as_i64().unwrap_or(0).clamp(0, 365),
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

/// A run as it is right now, and the last event that is part of it.
pub struct LiveView {
    pub state: &'static str,
    pub transcript: Vec<Item>,
    pub seq: u64,
}

/// Who a new run belongs to.
#[derive(Clone)]
pub struct Reservation {
    pub run_id: String,
    pub thread_id: String,
    pub workspace_id: String,
    pub parent_run_id: Option<String>,
    pub parent_thread_id: Option<String>,
    pub lane: Lane,
    /// How many helpers of the same lead may work at once, if it set fewer.
    pub at_once: Option<usize>,
    /// Without one the settings say what it may do.
    pub permission: Option<Permission>,
}

pub struct LiveRun {
    pub about: Reservation,
    state: LiveState,
    /// Stopped by the person, or because its lead was.
    cancelled: bool,
    /// Its end is being written down. Nothing else may happen to it.
    ending: bool,
    /// Starts it. Set once its row is saved, and taken by whoever starts or ends it.
    starter: Option<Starter>,
    process: Option<Arc<Tree>>,
    steer: Option<super::session::Steering>,
    /// The way to answer each open question. None while an answer is being saved.
    questions: HashMap<String, Option<mpsc::Sender<Answer>>>,
    choice: Option<choices::Pending>,
    transcript: Vec<Item>,
    size: usize,
    seq: u64,
    helpers_started: usize,
    sandbox: Option<Sandbox>,
}

impl LiveRun {
    fn open(&self) -> bool {
        !self.cancelled && !self.ending
    }
}

struct Scheduler {
    runs: HashMap<String, LiveRun>,
    queues: [VecDeque<String>; 3],
    active: [usize; 3],
    choices: Choices,
    /// Nagi is closing. Nothing starts and nothing more is saved.
    closing: bool,
    out: mpsc::Sender<Out>,
}

impl Scheduler {
    /// Numbers an event and hands it out. The caller has changed the run to match.
    fn tell(&mut self, run_id: &str, mut event: Value) {
        let Some(live) = self.runs.get_mut(run_id) else {
            return;
        };
        live.seq += 1;
        event["runId"] = json!(run_id);
        event["threadId"] = json!(live.about.thread_id);
        event["at"] = json!(now_ms());
        event["seq"] = json!(live.seq);
        let _ = self.out.send(Out::Event(event));
    }

    fn tell_state(&mut self, run_id: &str, state: LiveState) {
        self.tell(
            run_id,
            json!({ "kind": "state", "state": state.as_str(), "message": null }),
        );
    }

    fn tell_answer(&mut self, run_id: &str, request_id: &str, answer: &str, said: Option<&str>) {
        self.tell(
            run_id,
            json!({ "kind": "answered", "requestId": request_id, "answer": answer, "said": said }),
        );
    }

    /// The conversation that shows this run as a helper has news.
    fn tell_lead(&self, about: &Reservation) {
        if let Some(thread_id) = &about.parent_thread_id {
            let _ = self.out.send(Out::Changed {
                workspace_id: about.workspace_id.clone(),
                thread_id: thread_id.clone(),
            });
        }
    }

    fn tell_both(&self, about: &Reservation) {
        let _ = self.out.send(Out::Changed {
            workspace_id: about.workspace_id.clone(),
            thread_id: about.thread_id.clone(),
        });
        self.tell_lead(about);
    }

    /// Whether a run may start now, next to those that already work.
    fn has_place(&self, about: &Reservation) -> bool {
        let limit = match about.lane {
            Lane::Build => self.choices.builds,
            Lane::Helper => self.choices.helpers,
            Lane::Ask => ASKS_AT_ONCE,
        };
        let busy = || {
            self.runs.values().filter(|r| {
                r.state != LiveState::Queued && r.about.parent_run_id == about.parent_run_id
            })
        };
        self.active[about.lane as usize] < limit
            && about.at_once.is_none_or(|most| busy().count() < most)
    }

    /// Gives free places to the runs that have waited longest.
    fn promote(&mut self, lane: Lane) -> Vec<Starter> {
        let mut starters = Vec::new();
        while !self.closing {
            let next = self.queues[lane as usize]
                .iter()
                .position(|id| self.runs.get(id).is_none_or(|r| self.has_place(&r.about)));
            let Some(id) = next.and_then(|at| self.queues[lane as usize].remove(at)) else {
                break;
            };
            let Some(live) = self.runs.get_mut(&id) else {
                continue;
            };
            live.state = LiveState::Running;
            self.active[lane as usize] += 1;
            // Without one its row is still being saved, and `launch` starts it.
            if let Some(starter) = live.starter.take() {
                self.tell_state(&id, LiveState::Running);
                starters.push(starter);
            }
        }
        starters
    }

    fn remove(&mut self, run_id: &str) -> Option<LiveRun> {
        let live = self.runs.remove(run_id)?;
        let lane = live.about.lane as usize;
        if live.state == LiveState::Queued {
            self.queues[lane].retain(|id| id != run_id);
        } else {
            self.active[lane] -= 1;
        }
        Some(live)
    }
}

struct Inner {
    pool: super::session::Pool,
    sched: Mutex<Scheduler>,
    /// Signalled whenever a run leaves or is stopped.
    moved: Condvar,
    deciding: Mutex<()>,
    previews: Previews,
}

#[derive(Clone)]
pub struct Agents(Arc<Inner>);

/// How a run ended.
pub struct End {
    pub state: &'static str,
    pub message: Option<String>,
    pub review: &'static str,
    /// False if its process never ran. Changes it was to carry on with go back.
    pub ran: bool,
}

/// Why a run stops being live.
pub struct Sealed {
    pub cancelled: bool,
    pub closing: bool,
}

fn start_all(starters: Vec<Starter>) {
    for starter in starters {
        std::thread::spawn(starter);
    }
}

/// A full disk or a busy database often clears up within a moment.
fn patiently<T>(mut save: impl FnMut() -> Result<T>) -> Result<T> {
    let mut last = save();
    for wait in [100, 400, 1000] {
        if last.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(wait));
        last = save();
    }
    last
}

fn save_end(
    store: &Store,
    run_id: &str,
    transcript: &str,
    seq: u64,
    asks: bool,
    end: &End,
) -> Result<()> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    tx.execute(
        "UPDATE approvals SET answer = 'expired', answered_at = ?2
         WHERE run_id = ?1 AND answer IS NULL",
        params![run_id, now],
    )?;
    tx.execute(
        "UPDATE agent_runs
         SET state = ?2, message = ?3, review = ?4, transcript = ?5, seq = ?6, ended_at = ?7,
             asks = ?8,choices=NULL
         WHERE id = ?1",
        params![
            run_id,
            end.state,
            end.message,
            end.review,
            transcript,
            seq as i64,
            now,
            asks
        ],
    )?;
    tx.execute("UPDATE threads SET queue_held=CASE WHEN send_after=?1 THEN 0 WHEN ?2!='done' AND EXISTS(SELECT 1 FROM waiting_messages WHERE thread_id=threads.id) THEN 1 ELSE queue_held END,send_after=NULL WHERE id=(SELECT thread_id FROM agent_runs WHERE id=?1)",params![run_id,end.state])?;
    if !end.ran {
        tx.execute(
            "UPDATE agent_runs SET sandbox = '', base = '', started_at = NULL WHERE id = ?1",
            [run_id],
        )?;
        tx.execute(
            "UPDATE agent_runs SET review = 'open'
             WHERE review = 'continued'
               AND id = (SELECT continued_from FROM agent_runs WHERE id = ?1)",
            [run_id],
        )?;
    }
    if end.state == "failed" || asks {
        tx.execute(
            "UPDATE threads SET snoozed_until = NULL, woke_at = ?2, updated_at = max(updated_at, ?2)
             WHERE snoozed_until IS NOT NULL
               AND (id = (SELECT thread_id FROM agent_runs WHERE id = ?1)
                 OR id = (SELECT parent_thread_id FROM threads
                          WHERE id = (SELECT thread_id FROM agent_runs WHERE id = ?1)))",
            params![run_id, now],
        )?;
    }
    tx.commit()?;
    Ok(())
}

impl Agents {
    pub(super) fn pool(&self) -> &super::session::Pool {
        &self.0.pool
    }
    /// Before a folder of this project goes away.
    pub fn free_folders(&self, workspace: &str) {
        self.pool().free(workspace);
    }
    pub(super) fn listen(&self, id: &str, to: Option<super::session::Steering>) {
        if let Some(live) = self.lock().runs.get_mut(id) {
            live.steer = to;
        }
    }
    pub(super) fn steering(&self, id: &str) -> Option<super::session::Steering> {
        self.lock()
            .runs
            .get(id)
            .filter(|l| l.open())
            .and_then(|l| l.steer.clone())
    }
    /// `sink` is called from one thread, with one thing at a time and in order.
    pub fn new(previews: Previews, sink: impl Fn(Out) + Send + 'static) -> Self {
        let (out, waiting) = mpsc::channel();
        std::thread::spawn(move || waiting.into_iter().for_each(sink));
        Self(Arc::new(Inner {
            pool: Default::default(),
            sched: Mutex::new(Scheduler {
                runs: HashMap::new(),
                queues: Default::default(),
                active: [0; 3],
                choices: Choices::from(&Value::Null),
                closing: false,
                out,
            }),
            moved: Condvar::new(),
            deciding: Mutex::new(()),
            previews,
        }))
    }

    fn lock(&self) -> MutexGuard<'_, Scheduler> {
        self.0.sched.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Follows the saved settings from here on. More room is used at once.
    pub fn follow(&self, settings: &Value) {
        let starters = {
            let mut s = self.lock();
            s.choices = Choices::from(settings);
            let mut starters = s.promote(Lane::Build);
            starters.extend(s.promote(Lane::Helper));
            starters
        };
        start_all(starters);
    }

    pub fn choices(&self) -> Choices {
        self.lock().choices
    }

    /// Held by whoever decides what becomes of undecided changes.
    pub fn deciding(&self) -> MutexGuard<'_, ()> {
        self.0.deciding.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn previews(&self) -> &Previews {
        &self.0.previews
    }

    /// Tells the interface to load a conversation again.
    pub fn changed(&self, workspace_id: &str, thread_id: &str) {
        let _ = self.lock().out.send(Out::Changed {
            workspace_id: workspace_id.into(),
            thread_id: thread_id.into(),
        });
    }

    /// Takes the thread for one run, and a free place or the end of the line.
    /// True if it may start now. Its row must be saved before `launch`.
    pub fn reserve(&self, about: Reservation, max_helpers: usize) -> Result<bool> {
        let mut s = self.lock();
        if s.closing {
            return Err(AppError::Unavailable("Nagi is closing.".into()));
        }
        if s.runs
            .values()
            .any(|r| r.about.thread_id == about.thread_id)
        {
            return Err(AppError::Invalid(
                "This conversation is still working on something. Wait for it, or stop it first."
                    .into(),
            ));
        }
        if let Some(lead) = about.parent_run_id.as_deref() {
            let lead = s
                .runs
                .get_mut(lead)
                .filter(|l| l.open())
                .ok_or_else(|| AppError::Invalid("The lead run is stopping.".into()))?;
            if lead.helpers_started >= max_helpers {
                return Err(AppError::Invalid(format!(
                    "You can start at most {max_helpers} helpers in one run."
                )));
            }
            lead.helpers_started += 1;
        }
        let lane = about.lane;
        let now = s.has_place(&about);
        if now {
            s.active[lane as usize] += 1;
        } else {
            s.queues[lane as usize].push_back(about.run_id.clone());
        }
        s.runs.insert(
            about.run_id.clone(),
            LiveRun {
                about,
                state: if now {
                    LiveState::Running
                } else {
                    LiveState::Queued
                },
                cancelled: false,
                ending: false,
                starter: None,
                process: None,
                steer: None,
                questions: HashMap::new(),
                choice: None,
                transcript: Vec::new(),
                size: 0,
                seq: 0,
                helpers_started: 0,
                sandbox: None,
            },
        );
        Ok(now)
    }

    /// The run's row is saved. Tells what it is doing, and starts it now or when
    /// its turn comes. A run that was stopped meanwhile ends through `starter`.
    pub fn launch(&self, run_id: &str, starter: Starter) {
        let mut now = None;
        {
            let mut s = self.lock();
            let Some(live) = s.runs.get_mut(run_id) else {
                return;
            };
            let (state, about) = (live.state, live.about.clone());
            if live.cancelled {
                now = Some(starter);
            } else {
                if state == LiveState::Queued {
                    live.starter = Some(starter);
                } else {
                    now = Some(starter);
                }
                s.tell_state(run_id, state);
            }
            s.tell_both(&about);
        }
        start_all(now.into_iter().collect());
    }

    /// Gives up a reservation whose row could not be saved. Nobody heard of it.
    pub fn abort(&self, run_id: &str) {
        let starters = {
            let mut s = self.lock();
            let Some(live) = s.remove(run_id) else {
                return;
            };
            if let Some(lead) = live
                .about
                .parent_run_id
                .as_ref()
                .and_then(|id| s.runs.get_mut(id))
            {
                lead.helpers_started -= 1;
            }
            self.0.moved.notify_all();
            s.promote(live.about.lane)
        };
        start_all(starters);
    }

    /// True once a run must not start or go on.
    pub fn stopping(&self, run_id: &str) -> bool {
        let s = self.lock();
        s.closing || s.runs.get(run_id).is_none_or(|l| !l.open())
    }

    pub fn set_sandbox(&self, run_id: &str, sandbox: Sandbox) {
        if let Some(live) = self.lock().runs.get_mut(run_id) {
            live.sandbox = Some(sandbox);
        }
    }

    /// The copy a run is working in. None once it is ending.
    pub fn sandbox_of(&self, run_id: &str) -> Option<Sandbox> {
        let s = self.lock();
        let live = s.runs.get(run_id).filter(|l| l.open())?;
        live.sandbox.clone()
    }

    /// Remembers how to stop a run. False if it was stopped in the meantime.
    pub fn attach(&self, run_id: &str, process: Arc<Tree>) -> bool {
        let mut s = self.lock();
        let closing = s.closing;
        match s.runs.get_mut(run_id) {
            Some(live) => {
                live.process = Some(process);
                live.open() && !closing
            }
            None => false,
        }
    }

    /// The agents' processes, at work and at rest, by project.
    pub(crate) fn roots(&self) -> Vec<(String, crate::servers::Root)> {
        let mut trees = self.pool().trees();
        let s = self.lock();
        let live = s.runs.values().filter_map(|l| {
            let tree = l.process.clone()?;
            Some((l.about.workspace_id.clone(), tree))
        });
        trees.extend(live);
        let root = |(id, tree)| (id, crate::servers::Root::Tree(tree));
        trees.into_iter().map(root).collect()
    }

    /// Adds what the agent said or did. False if it has said too much.
    pub(super) fn event(&self, run: &str, event: Value) {
        self.lock().tell(run, event)
    }
    pub fn push(&self, run_id: &str, item: Item) -> bool {
        let mut s = self.lock();
        let Some(live) = s.runs.get_mut(run_id).filter(|l| l.open()) else {
            return true;
        };
        let size = match &item {
            Item::Text { text } => text.len(),
            Item::Build(v) => {
                let size = v.to_string().len();
                let old=live.transcript.iter().position(|t|matches!(t,Item::Build(p) if (v["kind"]=="step" && p["kind"]=="step" && p["id"]==v["id"]) || (v["kind"]=="tasks" && p["kind"]=="tasks")));
                let before = old.map_or(0, |i| json!(live.transcript[i]).to_string().len());
                let total = live.size.saturating_sub(before) + size;
                if total > MAX_TRANSCRIPT || (old.is_none() && live.transcript.len() >= MAX_ITEMS) {
                    return false;
                }
                live.size = total;
                let event = json!({"kind":"item","item":v});
                if let Some(i) = old {
                    live.transcript[i] = item
                } else {
                    live.transcript.push(item)
                }
                s.tell(run_id, event);
                return true;
            }
            Item::Tool { name, detail } => name.len() + detail.len(),
        };
        if live.size + size > MAX_TRANSCRIPT || live.transcript.len() >= MAX_ITEMS {
            return false;
        }
        live.size += size;
        let event = json!(item);
        protocol::push(&mut live.transcript, item);
        s.tell(run_id, event);
        true
    }

    /// Keeps most of a reply if Nagi is cut off. Returns how large it is by now.
    pub fn save_transcript(&self, store: &Store, run_id: &str) -> usize {
        let Some((text, size)) = self
            .lock()
            .runs
            .get(run_id)
            .map(|l| (json!(l.transcript).to_string(), l.size))
        else {
            return 0;
        };
        let _ = store.conn().execute(
            "UPDATE agent_runs SET transcript = ?2 WHERE id = ?1",
            params![run_id, text],
        );
        size
    }

    /// True if any live run matches.
    pub fn any(&self, test: impl Fn(&str, &Reservation) -> bool) -> bool {
        self.lock().runs.iter().any(|(id, l)| test(id, &l.about))
    }

    pub fn is_active(&self, run_id: &str) -> bool {
        self.lock().runs.contains_key(run_id)
    }

    pub fn state_of(&self, run_id: &str) -> Option<&'static str> {
        self.lock().runs.get(run_id).map(|l| l.state.as_str())
    }

    pub fn view(&self, run_id: &str) -> Option<LiveView> {
        self.lock().runs.get(run_id).map(|l| LiveView {
            state: l.state.as_str(),
            transcript: l.transcript.clone(),
            seq: l.seq,
        })
    }

    /// For each conversation: whether something in it waits for the person, and
    /// how many of its helpers are busy.
    pub fn activity(&self) -> HashMap<String, (bool, usize)> {
        let mut out: HashMap<String, (bool, usize)> = HashMap::new();
        for live in self.lock().runs.values() {
            let parent = live.about.parent_thread_id.as_ref();
            let (asks, helpers) = out
                .entry(parent.unwrap_or(&live.about.thread_id).clone())
                .or_default();
            *asks |= !live.questions.is_empty() || live.choice.is_some();
            *helpers += usize::from(parent.is_some());
        }
        out
    }

    /// Blocks until none of these runs is live. False if the lead stopped first.
    pub fn wait_for(&self, lead: &str, runs: &[String]) -> bool {
        let gone = |s: &Scheduler| s.closing || s.runs.get(lead).is_none_or(|l| !l.open());
        let s = self
            .0
            .moved
            .wait_while(self.lock(), |s| {
                !gone(s) && runs.iter().any(|id| s.runs.contains_key(id))
            })
            .unwrap_or_else(|e| e.into_inner());
        !gone(&s)
    }

    /* Stopping ----------------------------------------------------------- */

    /// Stops a run and the helpers it started, also if it has already ended.
    pub fn cancel(&self, store: &Store, run_id: &str) {
        self.stop(store, |id, about| {
            id == run_id || about.parent_run_id.as_deref() == Some(run_id)
        });
    }

    pub fn cancel_helpers(&self, store: &Store, lead: &str) {
        self.stop(store, |_, about| {
            about.parent_run_id.as_deref() == Some(lead)
        });
    }

    /// Stops everything that runs a project's code. Questions run none.
    pub fn stop_project(&self, store: &Store, workspace_id: &str) {
        self.pool().clear(Some(workspace_id));
        self.stop(store, |_, about| {
            about.workspace_id == workspace_id && about.lane != Lane::Ask
        });
        self.previews().stop(workspace_id);
    }

    fn stop(&self, store: &Store, wanted: impl Fn(&str, &Reservation) -> bool) {
        // From here on none of them starts a helper, asks or adds to its reply.
        let ids: Vec<String> = self
            .lock()
            .runs
            .iter_mut()
            .filter(|(id, l)| l.open() && wanted(id, &l.about))
            .map(|(id, l)| {
                l.cancelled = true;
                id.clone()
            })
            .collect();
        if ids.is_empty() {
            return;
        }
        // Stopping matters more than remembering it, so a failure changes nothing.
        let _ = save_stop(store, &ids);
        let (mut processes, mut starters) = (Vec::new(), Vec::new());
        let mut told = false;
        {
            let mut s = self.lock();
            for id in &ids {
                let Some(live) = s.runs.get_mut(id).filter(|l| !l.ending) else {
                    continue;
                };
                processes.extend(live.process.clone());
                // One that can be told to stop writes down where it got to.
                if let Some(steer) = live.steer.take() {
                    told |= steer
                        .stop
                        .is_some_and(|word| steer.input.send(word).is_ok());
                }
                starters.extend(live.starter.take());
                // Letting go of the way to answer is a refusal.
                live.choice = None;
                let open: Vec<_> = live.questions.drain().map(|(id, _)| id).collect();
                let about = live.about.clone();
                for request in &open {
                    s.tell_answer(id, request, "expired", None);
                }
                if !open.is_empty() {
                    s.tell_lead(&about);
                }
            }
            self.0.moved.notify_all();
        }
        if told {
            let s = self.lock();
            let _ = self.0.moved.wait_timeout_while(s, LAST_WORDS, |s| {
                ids.iter()
                    .any(|id| s.runs.get(id).is_some_and(|l| !l.ending))
            });
        }
        std::thread::scope(|scope| {
            for process in &processes {
                scope.spawn(|| process.kill());
            }
        });
        // These never got a place. Their own starter tidies up and ends them.
        starters.into_iter().for_each(|end| end());
    }

    /// Nagi is closing: ends every process and starts nothing. The rows stay as
    /// they are, and the next start says what became of them.
    pub fn close(&self, store: &Store) {
        self.pool().clear(None);
        let (runs, processes): (Vec<_>, Vec<_>) = {
            let mut s = self.lock();
            s.closing = true;
            self.0.moved.notify_all();
            s.runs
                .iter_mut()
                .map(|(id, l)| {
                    l.choice = None;
                    l.questions.values_mut().for_each(|q| *q = None);
                    (id.clone(), l.process.clone())
                })
                .unzip()
        };
        std::thread::scope(|scope| {
            for process in processes.iter().flatten() {
                scope.spawn(|| process.kill());
            }
        });
        for id in runs {
            self.save_transcript(store, &id);
        }
    }

    /* Ending -------------------------------------------------------------- */

    /// The run's work is over. Nothing can happen to it now but its end.
    pub fn seal(&self, run_id: &str) -> Sealed {
        let mut s = self.lock();
        let closing = s.closing;
        let cancelled = s.runs.get_mut(run_id).is_none_or(|live| {
            live.ending = true;
            live.choice = None;
            live.process = None;
            live.questions.values_mut().for_each(|q| *q = None);
            live.cancelled
        });
        self.0.moved.notify_all();
        Sealed { cancelled, closing }
    }

    /// Saves how a sealed run ended, then sends its last event and passes its
    /// place on. This is the only way a run ends.
    pub fn finish(&self, store: &Store, run_id: &str, mut end: End) {
        let Some((transcript, seq, asks)) = self.lock().runs.get(run_id).map(|l| {
            let last = l.seq + l.questions.len() as u64 + 1;
            let asks = l.about.lane != Lane::Ask
                && end.state == "done"
                && protocol::ends_with_question(&l.transcript);
            (json!(l.transcript).to_string(), last, asks)
        }) else {
            return;
        };
        let saved = patiently(|| save_end(store, run_id, &transcript, seq, asks, &end));
        if let Err(e) = saved {
            end.state = "failed";
            end.message = Some(format!("Nagi could not save how this ended. {e}"));
        }
        let starters = {
            let mut s = self.lock();
            let open: Vec<_> = match s.runs.get_mut(run_id) {
                Some(live) => live.questions.drain().map(|(id, _)| id).collect(),
                None => return,
            };
            for request in open {
                s.tell_answer(run_id, &request, "expired", None);
            }
            s.tell(
                run_id,
                json!({
                    "kind": "state",
                    "state": end.state,
                    "message": end.message,
                    "review": end.review,
                }),
            );
            let Some(live) = s.remove(run_id) else {
                return;
            };
            s.tell_both(&live.about);
            self.0.moved.notify_all();
            s.promote(live.about.lane)
        };
        start_all(starters);
    }

    /* Questions ------------------------------------------------------------ */

    /// Asks the person and blocks until they answer. Anything else is a refusal,
    /// also what is too long to be shown in full.
    pub fn ask(&self, store: &Store, run_id: &str, mut question: Question) -> Answer {
        const NO: Answer = Answer::Refuse(None);
        if self.stopping(run_id) {
            return NO;
        }
        let copy = self.sandbox_of(run_id);
        match self.permission_of(run_id) {
            Permission::Auto => return Answer::Allow,
            Permission::Edits if copy.as_ref().is_some_and(|c| edits_in(c, &question)) => {
                return Answer::Allow
            }
            _ => {}
        }
        if let Some(copy) = copy {
            protocol::from_copy(&mut question.input, &copy.root);
        }
        let request = new_id();
        let name: String = question.name.chars().take(MAX_TOOL_NAME).collect();
        let name = protocol::visible(&name);
        let Some(detail) = protocol::in_full(&question.name, &question.input) else {
            return NO;
        };
        let now = now_ms();
        let saved = store.conn().execute(
            "INSERT INTO approvals (id, run_id, name, detail, asked_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![request, run_id, name, detail, now],
        );
        if saved.is_err() {
            return NO;
        }
        // A waiting approval wakes a snoozed conversation immediately.
        let _ = store.conn().execute(
            "UPDATE threads SET snoozed_until = NULL, woke_at = ?2, updated_at = max(updated_at, ?2)
             WHERE snoozed_until IS NOT NULL
               AND (id = (SELECT thread_id FROM agent_runs WHERE id = ?1)
                 OR id = (SELECT parent_thread_id FROM threads
                          WHERE id = (SELECT thread_id FROM agent_runs WHERE id = ?1)))",
            params![run_id, now],
        );
        let (tell, answer) = mpsc::channel();
        if !self.open_question(run_id, &request, tell, &name, &detail) {
            expire(store, &request);
            return NO;
        }
        // It may have been let go on alone between the first look and the question.
        if self.permission_of(run_id) == Permission::Auto {
            let _ = self.respond(store, run_id, &request, Answer::Allow);
        }
        answer.recv().unwrap_or(NO)
    }

    /// What a run may do without asking, right now.
    pub fn permission_of(&self, run_id: &str) -> Permission {
        let s = self.lock();
        s.runs
            .get(run_id)
            .and_then(|l| l.about.permission)
            .unwrap_or(s.choices.permission)
    }

    /// Whether builds are offered a page of their own.
    pub fn offers_pages(&self) -> bool {
        self.lock().choices.pages
    }

    /// The settings may change while a build works, and it goes on as it began.
    pub fn settle_permission(&self, run_id: &str) -> Permission {
        let mut s = self.lock();
        let usual = s.choices.permission;
        match s.runs.get_mut(run_id) {
            Some(live) => *live.about.permission.get_or_insert(usual),
            None => usual,
        }
    }

    /// Changes what a build at work may do without asking, for its lead and all of its helpers.
    /// What already waits is allowed when nothing has to wait any more.
    pub fn set_permission(&self, store: &Store, run_id: &str, to: Permission) -> Result<()> {
        let (family, waiting) = {
            let mut s = self.lock();
            let about = s.runs.get(run_id).filter(|l| l.open()).map(|l| &l.about);
            let Some(about) = about.filter(|a| a.lane != Lane::Ask) else {
                return Err(AppError::NotFound(
                    "This build is not working any more.".into(),
                ));
            };
            let lead = about.parent_run_id.clone().unwrap_or(run_id.to_string());
            let mut family = Vec::new();
            let mut waiting = Vec::new();
            for (id, live) in &mut s.runs {
                if *id != lead && live.about.parent_run_id.as_ref() != Some(&lead) {
                    continue;
                }
                live.about.permission = Some(to);
                waiting.extend(live.questions.keys().map(|q| (id.clone(), q.clone())));
                family.push(id.clone());
            }
            for id in &family {
                s.tell(id, json!({ "kind": "permission", "permission": to }));
            }
            (family, waiting)
        };
        for id in family {
            store.conn().execute(
                "UPDATE agent_runs SET permission = ?2 WHERE id = ?1",
                params![id, to.id()],
            )?;
        }
        if to == Permission::Auto {
            for (run, question) in waiting {
                // One that was answered in the meantime needs nothing.
                let _ = self.respond(store, &run, &question, Answer::Allow);
            }
        }
        Ok(())
    }

    fn open_question(
        &self,
        run_id: &str,
        request: &str,
        tell: mpsc::Sender<Answer>,
        name: &str,
        detail: &str,
    ) -> bool {
        let mut s = self.lock();
        if s.closing {
            return false;
        }
        let Some(live) = s
            .runs
            .get_mut(run_id)
            .filter(|l| l.open() && l.questions.len() < MAX_QUESTIONS)
        else {
            return false;
        };
        live.questions.insert(request.into(), Some(tell));
        let before = std::mem::replace(&mut live.state, LiveState::Waiting);
        let about = live.about.clone();
        s.tell(
            run_id,
            json!({ "kind": "approval", "requestId": request, "name": name, "detail": detail }),
        );
        if before != LiveState::Waiting {
            s.tell_state(run_id, LiveState::Waiting);
        }
        s.tell_lead(&about);
        true
    }

    /// Passes on the person's answer. It is saved before the agent may act on
    /// it, so an allowed action is never on record as unanswered. If it cannot
    /// be saved, the question stays open.
    pub fn respond(&self, store: &Store, run_id: &str, request: &str, given: Answer) -> Result<()> {
        let said = match &given {
            Answer::Refuse(Some(said)) if said.chars().count() > MAX_SAID => {
                return Err(AppError::Invalid(
                    "That is too long to say here. Make it shorter.".into(),
                ))
            }
            Answer::Refuse(said) => said.clone(),
            Answer::Updated(_) => {
                return Err(AppError::Invalid(
                    "Submit answers using the question panel.".into(),
                ))
            }
            Answer::Allow => None,
        };
        let gone = || AppError::NotFound("That question is no longer open.".into());
        let tell = {
            let mut s = self.lock();
            let live = s
                .runs
                .get_mut(run_id)
                .filter(|l| l.open())
                .ok_or_else(gone)?;
            // Taking it means that a second answer finds nothing to answer.
            live.questions
                .get_mut(request)
                .and_then(Option::take)
                .ok_or_else(gone)?
        };
        let answer = match given {
            Answer::Allow | Answer::Updated(_) => "allowed",
            Answer::Refuse(_) => "refused",
        };
        let saved = store.conn().execute(
            "UPDATE approvals SET answer = ?3, answered_at = ?4, said = ?5
             WHERE id = ?1 AND run_id = ?2 AND answer IS NULL",
            params![request, run_id, answer, now_ms(), said],
        );
        let mut s = self.lock();
        let live = s.runs.get_mut(run_id).filter(|l| l.open());
        let (live, changed) = match (live, saved) {
            (Some(live), Ok(changed)) => (live, changed),
            (Some(live), Err(e)) => {
                live.questions.insert(request.into(), Some(tell));
                return Err(e.into());
            }
            (None, _) => {
                // Stopped while the answer was being saved, so it was never used.
                drop(s);
                expire(store, request);
                return Err(gone());
            }
        };
        live.questions.remove(request);
        let quiet = live.questions.is_empty() && live.choice.is_none();
        if quiet {
            live.state = LiveState::Running;
        }
        let about = live.about.clone();
        let answer = if changed == 1 { answer } else { "expired" };
        s.tell_answer(run_id, request, answer, said.as_deref());
        if quiet {
            s.tell_state(run_id, LiveState::Running);
        }
        s.tell_lead(&about);
        drop(s);
        if changed == 1 {
            let _ = tell.send(given);
            Ok(())
        } else {
            Err(gone())
        }
    }
}

/// Whether all it wants is to change a file of its copy, and not one that agents and tools obey.
fn edits_in(copy: &Sandbox, question: &Question) -> bool {
    const EDITS: [&str; 4] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
    const OBEYED: [&str; 8] = [
        ".claude",
        ".codex",
        ".gemini",
        ".agents",
        ".grok",
        ".vscode",
        ".husky",
        ".mcp.json",
    ];
    if !EDITS.contains(&&*question.name) {
        return false;
    }
    let free = |path: &str| {
        let whole = std::path::Path::new(path);
        let inside = whole.strip_prefix(crate::files::plain(&copy.root));
        let obeyed = inside
            .unwrap_or(whole)
            .iter()
            .any(|part| OBEYED.iter().any(|name| part.eq_ignore_ascii_case(name)));
        !obeyed && super::grok::is_inside(&copy.root, path)
    };
    let input = &question.input;
    // One question about several files is only free when each of them is.
    if let Some(changes) = input["changes"].as_array() {
        return !changes.is_empty()
            && changes.iter().all(|c| {
                c["path"].as_str().is_some_and(free) && c["to"].as_str().is_none_or(free)
            });
    }
    ["file_path", "notebook_path"]
        .iter()
        .find_map(|name| input[name].as_str())
        .is_some_and(free)
}

fn save_stop(store: &Store, ids: &[String]) -> Result<()> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    for id in ids {
        tx.execute("UPDATE threads SET queue_held=1 WHERE id=(SELECT thread_id FROM agent_runs WHERE id=?1) AND send_after IS NOT ?1 AND EXISTS(SELECT 1 FROM waiting_messages WHERE thread_id=threads.id)",[id])?;
        tx.execute(
            "UPDATE agent_runs SET cancel_requested_at = ?2 WHERE id = ?1 AND ended_at IS NULL",
            params![id, now],
        )?;
        tx.execute(
            "UPDATE approvals SET answer = 'expired', answered_at = ?2
             WHERE run_id = ?1 AND answer IS NULL",
            params![id, now],
        )?;
    }
    tx.commit()?;
    Ok(())
}

fn expire(store: &Store, request: &str) {
    let _ = store.conn().execute(
        "UPDATE approvals SET answer = 'expired', answered_at = ?2 WHERE id = ?1",
        params![request, now_ms()],
    );
}
