//! Starts runs and sees each one through to its end.
use super::{
    acp, ask, delegate, grok, place,
    process::{self, Next, Ran},
    protocol::{self, AskCheck, Item, Parsed, Provider},
    quiet, reading,
    review::{remove_copy, Decision},
    schedule::{Agents, End, Lane, Permission, Reservation},
    sending,
    threads::{self, ContextAttachment, NoteTarget},
    StoreRef, MAX_PROMPT,
};
use crate::{
    error::{AppError, Result},
    files::require_trusted,
    git::{self, Sandbox},
    store::{new_id, now_ms, Store},
};
use rusqlite::params;
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant},
};

const TOO_MUCH_SAID: &str = "This wrote more than Nagi can keep, so Nagi stopped it.";
const COPY_GONE: &str = "The copy this worked in was removed, so there is nothing to review.";
const MAX_CONTEXT: usize = 32 * 1024 * 1024;
const MAX_EARLIER: usize = 1_000;

#[derive(Clone)]
pub(crate) struct Core {
    pub store: StoreRef,
    pub agents: Agents,
}

/// What is sent, and what the person sees of it later.
#[derive(Clone)]
pub(crate) struct Message {
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Codex alone can be told. None leaves it to its own set-up.
    pub fast: Option<bool>,
    pub text: String,
    pub prompt: String,
    pub context: Vec<ContextAttachment>,
    pub current: Option<String>,
    pub waiting: Option<(String, i64)>,
    pub earlier: Vec<String>,
}

/// The conversation a run belongs to.
#[derive(Clone)]
pub(crate) struct Place {
    pub workspace_id: String,
    pub thread_id: String,
    pub parent_thread_id: Option<String>,
    /// The lead's run, when a lead handed the work over.
    pub parent_run_id: Option<String>,
    /// Makes a helper's conversation together with its first run.
    pub new_title: Option<String>,
}

/// A commit to start a copy from, instead of the project as it is at that moment.
#[derive(Clone)]
pub(crate) struct Base {
    pub commit: String,
    pub left_out: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct BuildRequest {
    pub place: Place,
    pub message: Message,
    pub provider: Provider,
    pub continue_run_id: Option<String>,
    pub base: Option<Base>,
    pub helpers: bool,
    /// How many of its helpers may work at once, if fewer than usual.
    pub helpers_at_once: Option<usize>,
    /// Without one it follows its lead, or the settings.
    pub permission: Option<Permission>,
    pub program: PathBuf,
    pub own_exe: PathBuf,
    pub project_root: PathBuf,
}

pub(crate) struct AskRequest {
    pub place: Place,
    pub message: Message,
    pub provider: Provider,
    pub target: Option<NoteTarget>,
    pub program: PathBuf,
}

fn check_message(message: &Message, provider: Provider, empty: &str) -> Result<()> {
    if message.prompt.trim().is_empty() {
        return Err(AppError::Invalid(empty.into()));
    }
    if message.prompt.len() > MAX_PROMPT || message.text.len() > MAX_PROMPT {
        return Err(AppError::Invalid(
            "That is too much to send. Remove some context.".into(),
        ));
    }
    let model = message.model.as_deref();
    ask::validate_model(provider, model)?;
    ask::validate_effort(provider, model, message.effort.as_deref())
}

/// What is saved is what is sent, so this comes before saving.
fn settle_wording(message: &mut Message, provider: Provider) {
    if matches!(provider, Provider::Grok | Provider::Gemini | Provider::Kimi) {
        message.prompt = grok::harmless(&message.prompt);
        message.current = message.current.as_deref().map(grok::harmless);
    }
}

struct NewRow<'a> {
    id: &'a str,
    mode: &'static str,
    provider: Provider,
    /// A place is free, so it does not have to wait.
    now: bool,
    place: &'a Place,
    message: &'a Message,
    target: Option<&'a NoteTarget>,
    permission: Option<Permission>,
    /// The undecided changes this carries on with.
    work: Option<&'a crate::commits::WorkPlace>,
    continues: Option<&'a Decision<'a>>,
}

/// Saves a run, with everything that belongs to it, in one transaction.
fn save_new(store: &Store, row: &NewRow) -> Result<()> {
    let (place, message) = (row.place, row.message);
    let context = serde_json::to_string(&message.context)?;
    if context.len() > MAX_CONTEXT || message.earlier.len() > MAX_EARLIER {
        return Err(AppError::Invalid(
            "That is too much to send. Remove some context.".into(),
        ));
    }
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    if let Some(title) = &place.new_title {
        threads::insert_helper(&tx, place, title, &message.text)?;
    }
    let thread = threads::find(&tx, &place.thread_id)?;
    if thread.workspace_id != place.workspace_id {
        return Err(AppError::Invalid(
            "This conversation was just moved to another project. Try again.".into(),
        ));
    }
    let messages: i64 = tx.query_row(
        "SELECT count(*) FROM agent_runs WHERE thread_id = ?1",
        [&place.thread_id],
        |r| r.get(0),
    )?;
    if messages >= threads::MAX_RUNS_PER_THREAD {
        return Err(AppError::Invalid(format!(
            "This conversation has {messages} messages, which is as long as one can get. \
             Start a new conversation to go on."
        )));
    }
    for id in &message.earlier {
        let ours: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_runs WHERE id = ?1 AND thread_id = ?2)",
            [id, &place.thread_id],
            |r| r.get(0),
        )?;
        if !ours {
            return Err(AppError::Invalid(
                "An earlier message is not part of this conversation. Open it again, then retry."
                    .into(),
            ));
        }
    }
    if let Some((id, version)) = &message.waiting {
        super::queue::claim(&tx, &thread.id, id, *version)?;
    }
    let title_seed = if !message.text.trim().is_empty() {
        message.text.as_str()
    } else {
        message
            .context
            .iter()
            .find_map(|c| match c {
                ContextAttachment::Image { title, .. }
                | ContextAttachment::Upload { title, .. } => Some(title.as_str()),
                _ => None,
            })
            .unwrap_or("")
    };
    threads::touch(&tx, &thread, title_seed)?;
    if let Some(decision) = row.continues {
        decision.settle(&tx, "continued", &[])?;
    }
    tx.execute(
        "INSERT INTO agent_runs
         (id, thread_id, workspace_id, mode, provider, model, text, prompt, context, earlier,
          target, state, parent_run_id, continued_from, queued_at, effort, permission, fast)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        params![
            row.id,
            place.thread_id,
            place.workspace_id,
            row.mode,
            row.provider.id(),
            message.model,
            message.text,
            message.prompt,
            context,
            serde_json::to_string(&message.earlier)?,
            row.target.map(serde_json::to_string).transpose()?,
            if row.now { "running" } else { "queued" },
            place.parent_run_id,
            row.continues.map(|d| &d.open.run_id),
            now_ms(),
            message.effort,
            row.permission.map(Permission::id),
            message.fast,
        ],
    )?;
    if let Some(work) = row.work {
        place::save(&tx, &thread, row.id, work)?;
    }
    tx.commit()?;
    Ok(())
}

/// Saved before the process starts. If Nagi is cut off in between, the run
/// counts as started, because it may have been.
fn save_start(store: &Store, id: &str, copy: Option<&Sandbox>, branch: Option<&str>) -> Result<()> {
    let conn = store.conn();
    match copy {
        Some(copy) => conn.execute(
            "UPDATE agent_runs SET state = 'running', started_at = ?2, review = 'open',
             sandbox = ?3, base = ?4, left_out = ?5, branch = ?6 WHERE id = ?1",
            params![
                id,
                now_ms(),
                copy.root.to_string_lossy(),
                copy.base,
                serde_json::to_string(&copy.left_out)?,
                branch
            ],
        )?,
        None => conn.execute(
            "UPDATE agent_runs SET state = 'running', started_at = ?2 WHERE id = ?1",
            params![id, now_ms()],
        )?,
    };
    Ok(())
}

/// Follows a run's output and works out how it went.
pub(super) struct Reading<'a> {
    core: &'a Core,
    id: &'a str,
    provider: Provider,
    /// What the agent itself said about its end. `Some(Some(_))` is a failure.
    finished: Option<Option<String>>,
    /// Why Nagi stopped it.
    problem: Option<String>,
    saved: Instant,
    gap: Duration,
}

const SAVE_GAP: Duration = Duration::from_secs(2);

impl<'a> Reading<'a> {
    pub(super) fn new(core: &'a Core, id: &'a str, provider: Provider) -> Self {
        Self {
            core,
            id,
            provider,
            finished: None,
            problem: None,
            saved: Instant::now(),
            gap: SAVE_GAP,
        }
    }

    fn stop(&mut self, why: impl Into<String>) -> Next {
        self.problem = Some(why.into());
        Next::Kill
    }

    pub(super) fn line(&mut self, line: &str) -> Next {
        self.hear(self.provider.parse(line))
    }

    fn hear(&mut self, said: Vec<Parsed>) -> Next {
        for parsed in said {
            match parsed {
                Parsed::Finished(outcome) => self.finished = Some(outcome),
                Parsed::Item(item) => {
                    if !self.core.agents.push(self.id, item) {
                        return self.stop(TOO_MUCH_SAID);
                    }
                }
            }
        }
        if self.saved.elapsed() > self.gap {
            let (agents, id) = (&self.core.agents, self.id);
            let size = self.core.store.with(|s| agents.save_transcript(s, id));
            // The whole reply is written each time, so a long one is saved less often.
            self.gap = SAVE_GAP * (1 + (size >> 20) as u32);
            self.saved = Instant::now();
        }
        if self.finished.is_some() {
            Next::Last
        } else {
            Next::More
        }
    }

    /// Why it failed, or None if it went well.
    pub(super) fn verdict(self, ran: Ran) -> Option<String> {
        match (self.problem, self.finished) {
            (Some(problem), _) => Some(problem),
            (None, Some(outcome)) => outcome,
            (None, None) if ran.success => None,
            (None, None) if ran.said.trim().is_empty() => {
                Some("The agent stopped unexpectedly.".into())
            }
            (None, None) => Some(protocol::clip(ran.said.trim())),
        }
    }
}

/// Ends a run whose process never ran, and gives back what it was to carry on with.
fn never_ran(core: &Core, id: &str, why: &AppError) {
    let sealed = core.agents.seal(id);
    if sealed.closing {
        return;
    }
    let end = End {
        state: if sealed.cancelled {
            "cancelled"
        } else {
            "failed"
        },
        message: (!sealed.cancelled).then(|| why.to_string()),
        review: "none",
        ran: false,
    };
    core.store.with(|s| core.agents.finish(s, id, end));
}

/* Building ---------------------------------------------------------------- */

fn make_copy(store: &Store, id: &str, req: &BuildRequest) -> Result<Sandbox> {
    let folder = store.1.join("runs");
    std::fs::create_dir_all(&folder)?;
    let at = folder.join(id);
    let root = &req.project_root;
    let made = match &req.base {
        Some(base) => git::create_sandbox_from_commit(root, &at, &base.commit)
            .map(|copy| copy.without(base.left_out.clone())),
        None => git::create_sandbox(root, &at),
    };
    // A full disk can leave half a copy behind.
    made.inspect_err(|_| {
        remove_copy(
            store,
            Some(root),
            &Sandbox::at(root, at.clone(), String::new()),
        )
    })
}

/// The run that handed this work over, whose freedom a helper shares.
fn place_lead(place: &Place) -> Option<&str> {
    place.parent_run_id.as_deref()
}

/// Not every agent can work in Nagi's own copy, or follow every setting there.
fn check_permission(provider: Provider, permission: Permission) -> Result<()> {
    if matches!(provider, Provider::Gemini | Provider::Kimi) {
        return Err(AppError::Unavailable(ask::no_copy(provider)));
    }
    if provider == Provider::Codex && permission == Permission::All {
        return Err(AppError::Unavailable(ask::CODEX_ASKING_REASON.into()));
    }
    Ok(())
}

pub(crate) fn start_build(core: &Core, mut req: BuildRequest) -> Result<String> {
    check_message(&req.message, req.provider, "Write what you want changed.")?;
    if let (true, Some(reason)) = (req.helpers, delegate::no_helpers(req.provider)) {
        return Err(AppError::Invalid(reason.into()));
    }
    let permission = match place_lead(&req.place) {
        Some(lead) => Some(core.agents.permission_of(lead)),
        None => req.permission,
    };
    let usual = || core.agents.choices().permission;
    let work = core.store.with(|s| {
        require_trusted(s, &req.place.workspace_id)?;
        sending::settle_build(s, &mut req.message)?;
        place::resolve(s, &req, core.agents.choices().place)
    })?;
    settle_wording(&mut req.message, req.provider);
    let isolated = matches!(work, crate::commits::WorkPlace::Copy);
    if isolated {
        check_permission(req.provider, permission.unwrap_or_else(usual))?;
    }
    // Held until the earlier run is marked, so nobody else decides meanwhile.
    let decision = match req.continue_run_id.as_deref() {
        Some(earlier) => Some(core.store.with(|s| {
            let decision = Decision::begin(s, &core.agents, earlier)?;
            if decision.open.thread_id != req.place.thread_id {
                return Err(AppError::Invalid(
                    "You can only carry on with changes from the same conversation.".into(),
                ));
            }
            if !decision.open.copy.root.is_dir() {
                return Err(AppError::Unavailable(
                    "The copy with the earlier changes is gone. Discard them, then try again."
                        .into(),
                ));
            }
            Ok(decision)
        })?),
        None => {
            if isolated && req.base.is_none() {
                git::verify_repo(&req.project_root)?;
            }
            None
        }
    };

    let id = new_id();
    let place = &req.place;
    let now = core.agents.reserve(
        Reservation {
            run_id: id.clone(),
            thread_id: place.thread_id.clone(),
            workspace_id: place.workspace_id.clone(),
            parent_run_id: place.parent_run_id.clone(),
            parent_thread_id: place.parent_thread_id.clone(),
            lane: if place.parent_thread_id.is_some() {
                Lane::Helper
            } else {
                Lane::Build
            },
            at_once: place.parent_run_id.as_ref().and(req.helpers_at_once),
            permission,
        },
        delegate::MAX_HELPERS_PER_LEAD,
    )?;
    let prepared = core.store.with(|s| {
        // With a free place the copy is made now, so that a problem with the
        // project shows up before anything is saved.
        let copy = match &decision {
            Some(d) => Some(d.open.copy.clone()),
            None if now && isolated => Some(make_copy(s, &id, &req)?),
            None => None,
        };
        if let Some(d) = &decision {
            core.agents.previews().stop_run(&d.open.run_id);
        }
        let row = NewRow {
            id: &id,
            mode: "build",
            provider: req.provider,
            now,
            place,
            message: &req.message,
            target: None,
            permission,
            work: Some(&work),
            continues: decision.as_ref(),
        };
        if let Err(e) = save_new(s, &row) {
            if let (Some(copy), None) = (&copy, &decision) {
                remove_copy(s, Some(&req.project_root), copy);
            }
            return Err(e);
        }
        Ok(copy)
    });
    let copy = prepared.inspect_err(|_| core.agents.abort(&id))?;
    drop(decision);
    let (mine, run) = (core.clone(), id.clone());
    core.agents.launch(
        &id,
        Box::new(move || {
            let thread = req.place.thread_id.clone();
            run_build(&mine, &run, req, copy);
            super::queue::after(&mine, &thread)
        }),
    );
    Ok(id)
}

pub(super) fn run_build(core: &Core, id: &str, req: BuildRequest, mut copy: Option<Sandbox>) {
    let ran = ready_build(core, id, &req, &mut copy).and_then(|(guard, work)| {
        let problem = drive_build(core, id, &req, &work, copy.is_some())?;
        guard.finish(core, &req.place.workspace_id, copy.as_ref());
        Ok(problem)
    });
    let problem = match ran {
        Ok(ran) => ran,
        Err(e) => {
            never_ran(core, id, &e);
            if let (Some(copy), None) = (copy, &req.continue_run_id) {
                core.store
                    .with(|s| remove_copy(s, Some(&req.project_root), &copy));
            }
            return;
        }
    };
    let sealed = core.agents.seal(id);
    if sealed.closing {
        return;
    }
    let (gone, empty) = if let Some(copy) = &copy {
        // A helper's changes may still be on their way into this copy.
        let _deciding = core.agents.deciding();
        let gone = !copy.root.is_dir();
        let empty = gone || git::proposal_files(copy).is_ok_and(|f| f.is_empty());
        (gone, empty)
    } else {
        (false, true)
    };
    let (state, message) = match problem {
        _ if sealed.cancelled => ("cancelled", None),
        Some(problem) => ("failed", Some(problem)),
        None if gone => ("failed", Some(COPY_GONE.into())),
        None => ("done", None),
    };
    core.store.with(|s| {
        // Helpers of a lead that is done carry on. Nobody would use the work of
        // those whose lead failed or was stopped.
        if state != "done" {
            core.agents.cancel_helpers(s, id);
        }
        let end = End {
            state,
            message,
            review: if empty { "none" } else { "open" },
            ran: true,
        };
        core.agents.finish(s, id, end);
        if let Some(copy) = copy.filter(|_| empty) {
            remove_copy(s, Some(&req.project_root), &copy);
        }
    });
}

/// Everything a build needs before its process can start. Its turn may come
/// long after it was asked for, so what allowed it then is checked again.
fn ready_build<'a>(
    core: &Core,
    id: &'a str,
    req: &BuildRequest,
    copy: &mut Option<Sandbox>,
) -> Result<(place::Working<'a>, Sandbox)> {
    if core.agents.stopping(id) {
        return Err(AppError::Invalid("This was stopped.".into()));
    }
    core.store.with(|s| {
        require_trusted(s, &req.place.workspace_id)?;
        if copy.is_none()
            && matches!(
                threads::get_thread(s, &req.place.thread_id)?.place,
                Some(crate::commits::WorkPlace::Copy)
            )
        {
            *copy = Some(make_copy(s, id, req)?);
        }
        if copy.is_some() {
            check_permission(req.provider, core.agents.permission_of(id))?;
        }
        let (guard, work) = place::Working::begin(s, &core.agents, req, id, copy.as_ref())?;
        core.agents.set_sandbox(id, work.clone());
        let branch = git::branch_name(&req.project_root);
        save_start(s, id, copy.as_ref(), branch.as_deref())?;
        Ok((guard, work))
    })
}

/// Runs the agent. Returns why it failed, if it did, or an error if it never started.
fn drive_build(
    core: &Core,
    id: &str,
    req: &BuildRequest,
    copy: &Sandbox,
    isolated: bool,
) -> Result<Option<String>> {
    let mut command = quiet(&req.program);
    let permission = core.agents.settle_permission(id);
    core.store.with(|s| {
        s.conn().execute(
            "UPDATE agent_runs SET permission = ?2 WHERE id = ?1",
            params![id, permission.id()],
        )
    })?;
    let (model, effort) = (req.message.model.as_deref(), req.message.effort.as_deref());
    match req.provider {
        Provider::Gemini | Provider::Kimi => {
            return acp::run(core, id, req, &copy.root, permission)
        }
        Provider::Grok if !isolated => return acp::run(core, id, req, &copy.root, permission),
        Provider::Grok => {
            command.args(grok::build_args(model, effort));
            let rules = delegate::build_rules(req.provider, false, permission);
            return drive_grok(core, id, command, copy, req, rules);
        }
        Provider::Claude => {
            return super::session::claude(core, id, req, &copy.root, isolated, permission)
        }
        Provider::Codex if !isolated => {
            return super::codex::run(core, id, req, &copy.root, permission)
        }
        Provider::Codex => {
            let kept = core.store.with(|s| {
                let mut kept = sending::added_before(s, &req.message.earlier);
                kept.extend(sending::added(s, &req.message.context)?);
                Ok::<_, AppError>(kept)
            })?;
            command.args(super::codex_args(&req.message, &sending::pictures(&kept)));
        }
    }
    let mut reading = Reading::new(core, id, req.provider);
    let input = process::all_at_once(req.message.prompt.clone());
    let ran = drive(core, id, command, &copy.root, input, |line| {
        reading.line(line)
    });
    Ok(reading.verdict(ran?))
}

/// Grok asks in the middle of its own conversation with Nagi, so it needs no
/// bridge. Each question waits for the person on a thread of its own.
fn drive_grok(
    core: &Core,
    id: &str,
    command: Command,
    copy: &Sandbox,
    req: &BuildRequest,
    rules: String,
) -> Result<Option<String>> {
    let (say, input) = std::sync::mpsc::channel();
    let mut talk = grok::Talk::start(say, &copy.root, rules, req.message.prompt.clone());
    let mut reading = Reading::new(core, id, req.provider);
    let ran = drive(core, id, command, &copy.root, input, |line| {
        match talk.line(line) {
            grok::Heard::Said(said) => match reading.hear(said) {
                // It stays for another message, which never comes.
                Next::Last => Next::Kill,
                next => next,
            },
            grok::Heard::Stop(why) => reading.stop(why),
            grok::Heard::Asks(asked) => {
                let (core, id) = (core.clone(), id.to_string());
                std::thread::spawn(move || {
                    let answer = core.store.with(|s| core.agents.ask(s, &id, asked.question));
                    asked.reply.send(answer);
                });
                Next::More
            }
        }
    })?;
    Ok(reading.verdict(ran))
}

fn drive(
    core: &Core,
    id: &str,
    command: Command,
    folder: &std::path::Path,
    input: std::sync::mpsc::Receiver<String>,
    on_line: impl FnMut(&str) -> Next,
) -> Result<Ran> {
    let started = |tree| core.agents.attach(id, tree);
    process::run(command, folder, input, started, on_line)
}

/* Asking ------------------------------------------------------------------ */

pub(crate) fn start_ask(core: &Core, mut req: AskRequest) -> Result<String> {
    if req.provider == Provider::Gemini {
        return Err(AppError::Unavailable(ask::GEMINI_READING_REASON.into()));
    }
    check_message(&req.message, req.provider, "Write a question first.")?;
    if let Some(target) = &req.target {
        threads::validate_note_target(target)?;
        core.store.with(|s| {
            let hidden = crate::notes::unseen::unseen(&s.conn(), &target.note_id)?;
            match hidden {
                true => Err(crate::notes::unseen::refusal("That page")),
                false => Ok(()),
            }
        })?;
    }
    core.store.with(|s| sending::check_ask(s, &req.message))?;
    settle_wording(&mut req.message, req.provider);
    let id = new_id();
    let place = &req.place;
    let now = core.agents.reserve(
        Reservation {
            run_id: id.clone(),
            thread_id: place.thread_id.clone(),
            workspace_id: place.workspace_id.clone(),
            parent_run_id: None,
            parent_thread_id: place.parent_thread_id.clone(),
            lane: Lane::Ask,
            at_once: None,
            permission: None,
        },
        delegate::MAX_HELPERS_PER_LEAD,
    )?;
    let row = NewRow {
        id: &id,
        mode: "ask",
        provider: req.provider,
        now,
        place,
        message: &req.message,
        target: req.target.as_ref(),
        permission: None,
        work: None,
        continues: None,
    };
    core.store
        .with(|s| save_new(s, &row))
        .inspect_err(|_| core.agents.abort(&id))?;
    let (mine, run) = (core.clone(), id.clone());
    core.agents.launch(
        &id,
        Box::new(move || {
            run_ask(&mine, &run, &req);
            super::queue::after(&mine, &req.place.thread_id)
        }),
    );
    Ok(id)
}

fn run_ask(core: &Core, id: &str, req: &AskRequest) {
    // Always a fresh empty folder, never the project.
    let folder = core.store.with(|s| s.1.join("ask").join(id));
    let ran = drive_ask(core, id, req, &folder);
    let _ = std::fs::remove_dir_all(&folder);
    let problem = match ran {
        Ok(problem) => problem,
        Err(e) => return never_ran(core, id, &e),
    };
    let sealed = core.agents.seal(id);
    if sealed.closing {
        return;
    }
    let (state, message) = match problem {
        _ if sealed.cancelled => ("cancelled", None),
        Some(problem) => ("failed", Some(problem)),
        None => ("done", None),
    };
    let end = End {
        state,
        message,
        review: "none",
        ran: true,
    };
    core.store.with(|s| core.agents.finish(s, id, end));
}

/// Asks with every tool turned off, and stops the agent unless it confirms that
/// before it says anything.
fn drive_ask(
    core: &Core,
    id: &str,
    req: &AskRequest,
    folder: &std::path::Path,
) -> Result<Option<String>> {
    if core.agents.stopping(id) {
        return Err(AppError::Invalid("This was stopped.".into()));
    }
    std::fs::create_dir_all(folder)?;
    core.store.with(|s| save_start(s, id, None, None))?;
    let (model, effort) = (req.message.model.as_deref(), req.message.effort.as_deref());
    let mut reading = Reading::new(core, id, req.provider);
    if reading::speaks(req.provider) {
        let question = reading::Question {
            provider: req.provider,
            program: &req.program,
            folder,
            rules: ask::ASK_RULES,
            words: &req.message.prompt,
            model,
            effort,
        };
        let started = |tree| core.agents.attach(id, tree);
        let hear = |words: &str| {
            let text = words.into();
            let item = Parsed::Item(Item::Text { text });
            !matches!(reading.hear(vec![item]), Next::Kill)
        };
        let replied = reading::reply(&question, started, hear);
        return Ok(reading.problem.or(replied.err().map(|e| e.to_string())));
    }
    let mut command = quiet(&req.program);
    command.args(match req.provider {
        Provider::Grok => grok::ask_args(model, effort),
        _ => ask::claude_ask_args(model, effort),
    });
    let not_off = || ask::tools_not_off(req.provider);
    let mut confirmed = false;
    let on_line = |line: &str| match protocol::check_ask(req.provider, line) {
        AskCheck::InitClean => {
            confirmed = true;
            Next::More
        }
        AskCheck::UnsafeTools => reading.stop(not_off()),
        AskCheck::Other => {
            let unexpected = req.provider.parse(line).iter().any(|p| match p {
                Parsed::Item(Item::Text { .. }) => !confirmed,
                Parsed::Item(Item::Tool { .. } | Item::Build(_)) => true,
                Parsed::Finished(_) => false,
            });
            if unexpected {
                reading.stop(not_off())
            } else {
                reading.line(line)
            }
        }
    };
    let ran = drive(
        core,
        id,
        command,
        folder,
        process::all_at_once(req.message.prompt.clone()),
        on_line,
    )?;
    let verdict = reading.verdict(ran);
    Ok(match verdict {
        None if !confirmed => Some(not_off()),
        other => other,
    })
}
