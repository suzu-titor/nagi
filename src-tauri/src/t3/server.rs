//! Build's server: one process of Nagi's own, on this PC only, started when it is first needed
//! and ended with Nagi. It keeps its data inside Nagi's and is asked with a secret made anew at
//! every start, which no page ever sees.
use super::{
    asks, assistants,
    sync::{self, Here, Pair, Step, There},
    view, Thread, ThreadState,
};
use crate::{
    error::{AppError, Result},
    findings::Findings,
    job,
    store::Store,
    workspace,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

/// The first start on a PC has every file of it checked by Windows, which takes its time.
const START_WITHIN: Duration = Duration::from_secs(120);
/// Longer than the server holds a request for changes.
const HOLD: Duration = Duration::from_secs(40);
/// How long the view's own address is waited for.
const PORT_WITHIN: Duration = Duration::from_secs(3);
/// A service that runs and has said nothing for so long never will.
const SILENT_FOR: Duration = Duration::from_secs(150);
const ANSWER: Duration = Duration::from_secs(30);
/// Starting a conversation may make a worktree first, which copies a whole project.
const LAUNCH: Duration = Duration::from_secs(300);
/// So many ends within so long are not chance.
const MOST_ENDS: usize = 3;
const ENDS_WITHIN: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum State {
    #[default]
    Off,
    Starting,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Status {
    pub state: State,
    pub message: Option<String>,
}

/// How to reach the server that runs now.
#[derive(Clone)]
pub struct Live {
    pub port: u16,
    secret: String,
    /// Signs in the view, and nothing else.
    pub token: String,
}

impl Live {
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

/// What is remembered between starts.
#[derive(Default, Serialize, Deserialize)]
struct Saved {
    /// The view keeps its drafts and layout by address, so the address stays while it is free.
    #[serde(default)]
    port: Option<u16>,
    /// Where it was while that one was taken, so that a second start is at least there again.
    #[serde(default)]
    spare: Option<u16>,
    #[serde(default)]
    pairs: Vec<Pair>,
    #[serde(default)]
    threads: Vec<Thread>,
    /// The version of the service whose database this one's is.
    #[serde(default)]
    prepared: Option<String>,
    /// The conversation each scheduled task of Nagi last worked in, by the task's id.
    #[serde(default)]
    tasks: BTreeMap<String, String>,
    /// Assistants that Nagi has added to Build at some time.
    #[serde(default)]
    assistants: BTreeSet<String>,
    /// Conversations from before this Build that are in it now, by their id in Nagi.
    #[serde(default)]
    carried: BTreeSet<String>,
}

#[derive(Default)]
struct Inner {
    status: Status,
    live: Option<Live>,
    process: Option<u32>,
    ends: Vec<Instant>,
    saved: Saved,
    read: bool,
}

#[derive(Default)]
pub struct Server {
    inner: Mutex<Inner>,
    turned: Condvar,
    pub(super) ending: AtomicBool,
    /// Held by what may change the database, until its process runs or has ended.
    pub(super) database: Mutex<()>,
    searches: asks::Searches,
    /// Held while older conversations come in.
    pub(super) bringing: Mutex<()>,
    /// Held while projects are compared, so that two never act on the same difference.
    matching: Mutex<()>,
}

fn data(app: &AppHandle) -> PathBuf {
    app.state::<Store>().1.join("build")
}

fn failed(message: &str) -> Status {
    Status {
        state: State::Failed,
        message: Some(message.into()),
    }
}

fn silent() -> AppError {
    AppError::Unavailable("Build did not answer. Try again.".into())
}

impl Server {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn status(&self) -> Status {
        self.lock().status.clone()
    }

    pub fn live(&self) -> Option<Live> {
        self.lock().live.clone()
    }

    fn turn(&self, app: &AppHandle, status: Status) {
        self.lock().status = status.clone();
        self.turned.notify_all();
        let _ = app.emit("t3:status", status);
    }
}

fn server(app: &AppHandle) -> tauri::State<'_, Server> {
    app.state::<Server>()
}

/// Reads what the last run left, once.
fn recall(app: &AppHandle) -> MutexGuard<'_, Inner> {
    let state = app.state::<Server>().inner();
    let mut inner = state.lock();
    if !inner.read {
        inner.read = true;
        if let Ok(text) = fs::read_to_string(data(app).join("nagi.json")) {
            inner.saved = serde_json::from_str(&text).unwrap_or_default();
        }
        // Whatever ran then does not run now.
        for thread in &mut inner.saved.threads {
            if !matches!(thread.state, ThreadState::Failed | ThreadState::Done) {
                thread.state = ThreadState::Idle;
            }
        }
    }
    inner
}

fn save(app: &AppHandle, inner: &Inner) {
    let dir = data(app);
    let write = || -> Result<()> {
        fs::create_dir_all(&dir)?;
        let new = dir.join("nagi.json.new");
        fs::write(&new, serde_json::to_vec(&inner.saved)?)?;
        fs::rename(new, dir.join("nagi.json"))?;
        Ok(())
    };
    // Without it the next start compares afresh, which adds nothing twice.
    let _ = write();
}

pub fn threads(app: &AppHandle) -> Vec<Thread> {
    let mut own = searches(app).told();
    let mut all = recall(app).saved.threads.clone();
    for thread in &mut all {
        let waits = own.remove(&thread.id).unwrap_or_default();
        thread.state = asks::state_with(thread.state, !waits.is_empty());
        thread.asks.extend(waits);
    }
    all
}

pub(super) fn thread(app: &AppHandle, id: &str) -> Option<Thread> {
    let inner = recall(app);
    inner.saved.threads.iter().find(|t| t.id == id).cloned()
}

pub(super) fn searches(app: &AppHandle) -> &asks::Searches {
    &app.state::<Server>().inner().searches
}

/// The conversation a scheduled task last worked in, while Build still has it.
pub fn thread_of_task(app: &AppHandle, task: &str) -> Option<Thread> {
    let inner = recall(app);
    let id = inner.saved.tasks.get(task)?;
    inner.saved.threads.iter().find(|t| t.id == *id).cloned()
}

/// Whether a scheduled task has ever worked here.
pub fn knows_task(app: &AppHandle, task: &str) -> bool {
    recall(app).saved.tasks.contains_key(task)
}

pub fn remember_task(app: &AppHandle, task: &str, thread: &str) {
    let mut inner = recall(app);
    inner.saved.tasks.insert(task.into(), thread.into());
    save(app, &inner);
}

/// Comes back once the server answers or has failed. Any number may ask at the same time.
pub fn ensure(app: &AppHandle) -> Status {
    let server = server(app);
    drop(recall(app));
    let mut inner = server.lock();
    if matches!(inner.status.state, State::Off | State::Failed) {
        if server.ending.load(Ordering::Relaxed) {
            return inner.status.clone();
        }
        inner.ends.clear();
        inner.status = Status {
            state: State::Starting,
            message: None,
        };
        let _ = app.emit("t3:status", inner.status.clone());
        let app = app.clone();
        std::thread::spawn(move || keep(&app));
    }
    while inner.status.state == State::Starting {
        inner = server.turned.wait(inner).unwrap_or_else(|e| e.into_inner());
    }
    inner.status.clone()
}

/// As `ensure`, for what needs the server itself.
pub fn reach(app: &AppHandle) -> Result<Live> {
    let status = ensure(app);
    server(app).live().ok_or_else(|| {
        AppError::Unavailable(
            status
                .message
                .unwrap_or_else(|| "Build is not running. Try again.".into()),
        )
    })
}

/// The server and its parts: Nagi's own copy, or the one a developer built.
fn bundle(app: &AppHandle) -> Option<PathBuf> {
    let given = std::env::var_os("NAGI_BUILD_DIR").map(PathBuf::from);
    let beside = app.path().resource_dir().ok().map(|dir| dir.join("t3code"));
    let made = cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("t3code"));
    [given, beside, made]
        .into_iter()
        .flatten()
        .find(|dir| dir.join("node.exe").is_file() && dir.join("dist/bin.mjs").is_file())
        .map(|dir| crate::files::plain(&dir))
}

/// Whether Build is this one. A copy of Nagi made without it, and a person who was told to put
/// a file named `old-build` into Nagi's data, have the earlier one.
pub fn is_here(app: &AppHandle) -> bool {
    std::env::var_os("NAGI_OLD_BUILD").is_none()
        && !app.state::<Store>().1.join("old-build").exists()
        && bundle(app).is_some()
}

fn is_free(port: u16) -> bool {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok()
}

/// The address the view's drafts are under. Whoever has it now, such as a service that is just
/// ending, gets a moment to leave.
fn usual_port(last: Option<u16>, spare: Option<u16>) -> Result<u16> {
    if let Some(port) = last {
        let end = Instant::now() + PORT_WITHIN;
        while !is_free(port) && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    if let Some(port) = [last, spare]
        .into_iter()
        .flatten()
        .find(|port| is_free(*port))
    {
        return Ok(port);
    }
    let any = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    Ok(any.local_addr()?.port())
}

fn secret() -> String {
    let part = || uuid::Uuid::new_v4().simple().to_string();
    part() + &part()
}

/// Settings of another T3 Code, or of the program that started Nagi, that would change this one.
fn foreign(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    let starts = ["T3CODE_", "T3_", "VITE_", "ELECTRON_", "NAGI_", "OTEL_"];
    starts.iter().any(|start| name.starts_with(start))
        || matches!(&*name, "NODE_OPTIONS" | "NODE_ENV" | "NODE_PATH")
}

/// Node with one of the service's own files, for the data that Nagi keeps for it.
fn node(bundle: &Path, home: &Path) -> Command {
    let mut command = crate::agent::quiet(&bundle.join("node.exe"));
    for (name, _) in std::env::vars_os() {
        if foreign(&name.to_string_lossy()) {
            command.env_remove(&name);
        }
    }
    command
        .arg(bundle.join("dist/bin.mjs"))
        .current_dir(home)
        .env("T3CODE_HOME", home)
        .env("T3CODE_TELEMETRY_ENABLED", "false")
        .env("T3CODE_TELEMETRY_TIER", "off")
        .env("DO_NOT_TRACK", "1");
    command
}

/// The upstream commit the service was made from.
fn version(app: &AppHandle) -> Option<String> {
    let text = fs::read(bundle(app)?.join("source.json")).ok()?;
    let source: Value = serde_json::from_slice(&text).ok()?;
    source["commit"].as_str().map(str::to_owned)
}

/// Whether the server is off and nothing speaks against starting it.
pub(super) fn could_start(app: &AppHandle) -> bool {
    let state = server(app);
    !state.ending.load(Ordering::Relaxed) && state.status().state == State::Off
}

/// Whether the next start would have to make or change the database first.
pub(super) fn wants_preparing(app: &AppHandle) -> bool {
    is_here(app)
        && could_start(app)
        && version(app).is_some_and(|v| recall(app).saved.prepared.as_ref() != Some(&v))
}

/// The database as the service makes it for a new person, with nothing in it yet.
const FRESH: &str = "fresh.sqlite";

/// Puts the empty database that came with Nagi in place, so that the first start does not have to
/// make one. Only where there is none: whatever is left of an earlier one is the service's to judge.
fn place_database(bundle: &Path, home: &Path) -> Result<()> {
    let made = bundle.join(FRESH);
    let folder = home.join("userdata");
    if !made.is_file() {
        return Ok(());
    }
    fs::create_dir_all(&folder)?;
    for entry in fs::read_dir(&folder)? {
        if entry?.file_name().to_string_lossy().contains(".sqlite") {
            return Ok(());
        }
    }
    // Under its own name only once all of it is there.
    let part = folder.join("fresh.part");
    fs::copy(&made, &part)?;
    fs::rename(&part, folder.join("statev2.sqlite"))?;
    Ok(())
}

/// Whether somebody works with Build: it was used within the last week.
pub(super) fn is_in_use(app: &AppHandle) -> bool {
    const WEEK: i64 = 7 * 24 * 60 * 60 * 1000;
    let since = crate::store::now_ms() - WEEK;
    is_here(app)
        && recall(app)
            .saved
            .threads
            .iter()
            .any(|t| t.updated_at > since)
}

/// One of the service's own commands that opens its database, asks it something and ends.
pub(super) fn database_command(app: &AppHandle) -> Result<Child> {
    let home = data(app);
    fs::create_dir_all(&home)?;
    let bundle = bundle(app).ok_or_else(silent)?;
    // Without it the service makes its own, as before.
    let _ = place_database(&bundle, &home);
    let mut command = node(&bundle, &home);
    command
        .args(["auth", "session", "list"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(command.spawn()?)
}

pub(super) fn prepared(app: &AppHandle) {
    let version = version(app);
    let mut inner = recall(app);
    if inner.saved.prepared != version {
        inner.saved.prepared = version;
        save(app, &inner);
    }
}

/// Gives the service the assistants it does not look for itself. While it runs, it reads the file
/// again when that has changed.
pub(super) fn add_assistants(app: &AppHandle) {
    let home = data(app);
    if !home.is_dir() {
        return;
    }
    let mut inner = recall(app);
    let before = inner.saved.assistants.clone();
    assistants::add(&home, &mut inner.saved.assistants);
    if inner.saved.assistants != before {
        save(app, &inner);
    }
}

fn start(app: &AppHandle, bundle: &Path) -> Result<(Child, job::Tied, Live)> {
    let state = server(app);
    let _one = state.database.lock().unwrap_or_else(|e| e.into_inner());
    let home = data(app);
    fs::create_dir_all(&home)?;
    let _ = place_database(bundle, &home);
    let live = {
        let mut inner = recall(app);
        let port = usual_port(inner.saved.port, inner.saved.spare)?;
        if inner.saved.port.is_none() {
            inner.saved.port = Some(port);
            save(app, &inner);
        } else if ![inner.saved.port, inner.saved.spare].contains(&Some(port)) {
            inner.saved.spare = Some(port);
            save(app, &inner);
        }
        Live {
            port,
            secret: secret(),
            token: secret(),
        }
    };
    add_assistants(app);
    let mut command = node(bundle, &home);
    let log = fs::File::create(home.join("server.log"))?;
    command
        .args(["--bootstrap-fd", "0"])
        .env("NAGI_BUILD_SECRET", &live.secret)
        .envs(app.state::<Findings>().env_for_build())
        .stdin(Stdio::piped())
        .stdout(log.try_clone()?)
        .stderr(log);
    if let Ok(program) = std::env::current_exe() {
        command.env("NAGI_PROGRAM", program);
    }
    // For the test of a computer that is too busy to copy the files in time.
    // Every NAGI_ name is taken off the service above, so a test hold has to be put back.
    if let Some(held) = std::env::var_os("NAGI_HOLD_COPIES") {
        command.env("NAGI_HOLD_COPIES", held);
    }
    let mut child = command.spawn()?;
    // At once, so that nothing it starts can be outside.
    let tied = job::Tied::new(&child);
    let hello = json!({
        "mode": "desktop", "noBrowser": true, "host": "127.0.0.1", "port": live.port,
        "t3Home": home, "desktopBootstrapToken": live.token,
        "tailscaleServeEnabled": false, "tailscaleServePort": 443,
    });
    if let Some(stdin) = child.stdin.as_mut() {
        writeln!(stdin, "{hello}")?;
    }
    Ok((child, tied, live))
}

/// Runs the server until Nagi ends, and starts it again when it stops by itself.
fn keep(app: &AppHandle) {
    let state = server(app);
    let Some(bundle) = bundle(app) else {
        let missing = "This copy of Nagi came without Build. Install Nagi again to get it.";
        return state.turn(app, failed(missing));
    };
    loop {
        let answered = run(app, &bundle);
        {
            let mut inner = state.lock();
            inner.live = None;
            inner.process = None;
        }
        if state.ending.load(Ordering::Relaxed) {
            return state.turn(app, Status::default());
        }
        let ends = {
            let mut inner = state.lock();
            inner.ends.retain(|at| at.elapsed() < ENDS_WITHIN);
            inner.ends.push(Instant::now());
            inner.ends.len()
        };
        if ends >= MOST_ENDS {
            settle_threads(app);
            return state.turn(
                app,
                failed(if answered {
                    "Build stopped several times. Your conversations are saved. Try again."
                } else {
                    "Build could not start. Try again, or restart your PC if it keeps happening."
                }),
            );
        }
        let again = "Build stopped and is starting again. Your conversations are saved.";
        state.turn(
            app,
            Status {
                state: State::Starting,
                message: answered.then(|| again.to_owned()),
            },
        );
    }
}

/// One life of the server. Says whether it ever answered.
fn run(app: &AppHandle, bundle: &Path) -> bool {
    let state = server(app);
    let Ok((mut child, tied, live)) = start(app, bundle) else {
        std::thread::sleep(Duration::from_secs(1));
        return false;
    };
    state.lock().process = Some(child.id());
    let over = |child: &mut Child| {
        state.ending.load(Ordering::Relaxed) || !matches!(child.try_wait(), Ok(None))
    };
    let end = Instant::now() + START_WITHIN;
    let mut first = None;
    while first.is_none() && !over(&mut child) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(100));
        first = get_state(&live, None, Duration::from_secs(10)).ok();
    }
    let answered = first.is_some();
    if let Some(first) = first {
        state.lock().live = Some(live.clone());
        let mut knows = first.digest.clone();
        prepared(app);
        // Always once: trust, or the list of projects, can have changed while Build was off.
        let _ = match_projects(app);
        heard(app, first);
        view::server_started(app, &live);
        super::older::bring(app);
        state.turn(
            app,
            Status {
                state: State::Ready,
                message: None,
            },
        );
        let mut heard_at = Instant::now();
        while !over(&mut child) && heard_at.elapsed() < SILENT_FOR {
            let asked = Instant::now();
            match get_state(&live, knows.as_deref(), HOLD) {
                Ok(now) => {
                    heard_at = Instant::now();
                    if now.digest != knows {
                        knows.clone_from(&now.digest);
                        heard(app, now);
                    }
                }
                Err(_) => {
                    // Asked for longer than that, the computer has slept in between.
                    if asked.elapsed() > HOLD + ANSWER {
                        heard_at = Instant::now();
                    }
                    std::thread::sleep(Duration::from_millis(300));
                }
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    // Agents it had started would go on without anybody to answer them.
    drop(tied);
    answered
}

/// Nagi closes. Everything the server started ends with it.
pub fn close(app: &AppHandle) {
    let Some(state) = app.try_state::<Server>() else {
        return;
    };
    state.ending.store(true, Ordering::Relaxed);
    let process = state.lock().process.take();
    #[cfg(windows)]
    if let Some(id) = process {
        job::end_process(id);
    }
    #[cfg(not(windows))]
    let _ = process;
}

/* ---- Asking it ---- */

#[derive(Deserialize)]
struct Answer {
    digest: Option<String>,
    projects: Option<Vec<There>>,
    threads: Option<Vec<ThreadThere>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadThere {
    id: String,
    project_id: Option<String>,
    title: String,
    state: ThreadState,
    #[serde(default)]
    page: Option<String>,
    #[serde(default)]
    asks: Vec<Value>,
    #[serde(default)]
    full: bool,
    unread: bool,
    settled: bool,
    created_at: i64,
    updated_at: i64,
}

fn request(live: &Live, path: &str, body: Option<&Value>, limit: Duration) -> Result<Value> {
    // Commands run on threads of the runtime, where nothing may wait for it.
    std::thread::scope(|threads| {
        threads
            .spawn(|| tauri::async_runtime::block_on(ask(live, path, body, limit)))
            .join()
            .unwrap_or_else(|_| Err(silent()))
    })
}

async fn ask(live: &Live, path: &str, body: Option<&Value>, limit: Duration) -> Result<Value> {
    let url = format!("{}{path}", live.origin());
    let client = reqwest::Client::builder()
        // A proxy has no business with this PC's own address, nor with the secret.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(limit)
        .build()
        .map_err(|_| silent())?;
    let asked = match body {
        None => client.get(url),
        Some(body) => client
            .post(url)
            .header("content-type", "application/json")
            .body(body.to_string()),
    };
    let answer = asked
        .header("x-nagi-secret", &live.secret)
        .send()
        .await
        .map_err(|_| silent())?;
    let fine = answer.status().is_success();
    let refused = answer.status().as_u16() == 422;
    let text = answer.text().await.map_err(|_| silent())?;
    let value: Value = serde_json::from_str(&text).map_err(|_| silent())?;
    match value["error"].as_str() {
        _ if fine => Ok(value),
        Some(why) if refused => Err(AppError::Unavailable(why.chars().take(400).collect())),
        _ => Err(silent()),
    }
}

fn get_state(live: &Live, knows: Option<&str>, limit: Duration) -> Result<Answer> {
    let path = match knows {
        Some(knows) => format!("/api/nagi/state?knows={knows}"),
        None => "/api/nagi/state".into(),
    };
    Ok(serde_json::from_value(request(live, &path, None, limit)?)?)
}

pub fn post(live: &Live, path: &str, body: &Value) -> Result<Value> {
    let limit = if path.ends_with("launch") {
        LAUNCH
    } else {
        ANSWER
    };
    request(live, path, Some(body), limit)
}

/* ---- What it says ---- */

fn heard(app: &AppHandle, answer: Answer) {
    if let Some(there) = answer.projects {
        let differs = {
            let inner = recall(app);
            let kept: Vec<_> = inner.saved.pairs.iter().filter(|p| !p.away).collect();
            kept.len() != there.len()
                || there
                    .iter()
                    .any(|t| !kept.iter().any(|p| p.project == t.id && p.name == t.title))
        };
        if differs {
            let _ = match_projects(app);
        }
    }
    let Some(threads) = answer.threads else {
        return;
    };
    let changed = {
        let mut inner = recall(app);
        let of = |project: &str| {
            let mut pairs = inner.saved.pairs.iter();
            let pair = pairs.find(|p| p.project == project && !p.gone);
            pair.map(|p| p.workspace.clone())
        };
        let next: Vec<_> = threads
            .into_iter()
            .map(|t| Thread {
                workspace_id: t.project_id.as_deref().and_then(of),
                id: t.id,
                title: t.title,
                state: t.state,
                page: t.page,
                asks: t.asks,
                full: t.full,
                unread: t.unread,
                settled: t.settled,
                created_at: t.created_at,
                updated_at: t.updated_at,
            })
            .collect();
        let changed = next != inner.saved.threads;
        if changed {
            inner.saved.threads = next;
            save(app, &inner);
        }
        changed
    };
    let works = |id: &str| thread(app, id).is_some_and(|t| t.state.is_open());
    if searches(app).keep(works) || changed {
        tell_threads(app);
    }
}

pub(super) fn tell_threads(app: &AppHandle) {
    let _ = app.emit("t3:threads", threads(app));
}

/// The server is gone for good, so nothing works any more.
fn settle_threads(app: &AppHandle) {
    for thread in &mut recall(app).saved.threads {
        if !matches!(thread.state, ThreadState::Failed | ThreadState::Done) {
            thread.state = ThreadState::Idle;
        }
        thread.asks.clear();
    }
    searches(app).keep(|_| false);
    tell_threads(app);
}

/* ---- Projects ---- */

fn projects_here(app: &AppHandle) -> Result<Vec<Here>> {
    let store = app.state::<Store>();
    let conn = store.conn();
    let mut query =
        conn.prepare("SELECT id, name, path, trusted FROM workspaces WHERE path IS NOT NULL")?;
    let rows = query.query_map([], |r| {
        Ok(Here {
            id: r.get(0)?,
            name: r.get(1)?,
            path: r.get(2)?,
            trusted: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Makes both sides agree. Asks for the projects itself: what was heard before could be older
/// than a change made since.
pub fn match_projects(app: &AppHandle) -> Result<()> {
    let state = server(app);
    let _one = state.matching.lock().unwrap_or_else(|e| e.into_inner());
    let Some(live) = state.live() else {
        return Ok(());
    };
    let there = get_state(&live, None, ANSWER)?.projects.unwrap_or_default();
    let here = projects_here(app)?;
    let agreed = recall(app).saved.pairs.clone();
    let mut pairs: Vec<Pair> = Vec::new();
    let mut remember = |pair: Pair| {
        pairs.retain(|p| p.workspace != pair.workspace && p.project != pair.project);
        pairs.push(pair);
    };
    let mut ours_changed = false;
    let put = |id: &str, title: &str, path: &str| -> Result<String> {
        let body = json!({ "type": "save", "id": id, "title": title, "path": path });
        let answer = post(&live, "/api/nagi/project", &body)?;
        answer["id"].as_str().map(str::to_owned).ok_or_else(silent)
    };
    for step in sync::steps(&agreed, &here, &there) {
        // One project that cannot follow, such as one whose folder is gone, does not keep the
        // others from it. It is tried again the next time.
        match step {
            Step::Pair(pair) => remember(pair),
            Step::Add(one) => {
                if let Ok(project) = put(&one.id, &one.name, &one.path) {
                    remember(Pair {
                        workspace: one.id,
                        project,
                        name: one.name,
                        path: one.path,
                        away: false,
                        resting: false,
                        gone: false,
                    });
                }
            }
            Step::NameThere(pair) => {
                let named = put(&pair.project, &pair.name, &pair.path);
                let before = agreed.iter().find(|p| p.workspace == pair.workspace);
                match (named, before) {
                    (Err(_), Some(before)) => remember(before.clone()),
                    _ => remember(pair),
                }
            }
            Step::NameHere(pair) => {
                let sql = "UPDATE workspaces SET name = ?2 WHERE id = ?1";
                let store = app.state::<Store>();
                let done = store
                    .conn()
                    .execute(sql, params![pair.workspace, pair.name]);
                ours_changed |= done.is_ok();
                remember(pair);
            }
            // Said each time: Build knows it only until it ends.
            Step::Leave(pair) | Step::Rest(pair) => {
                let body = json!({ "type": "rest", "id": pair.project });
                let _ = post(&live, "/api/nagi/project", &body);
                if pair.gone {
                    remember(pair);
                }
            }
            Step::TakeIn(one) => {
                let store = app.state::<Store>();
                let Ok(made) = workspace::open(&store, Path::new(&one.path), true) else {
                    continue;
                };
                let known = here.iter().any(|h| h.id == made.id);
                let name = if known { made.name } else { one.title.clone() };
                let sql = "UPDATE workspaces SET name = ?2, trusted = 1 WHERE id = ?1";
                store.conn().execute(sql, params![made.id, name])?;
                ours_changed = true;
                remember(Pair {
                    workspace: made.id,
                    project: one.id,
                    name: one.title,
                    path: made.path.unwrap_or(one.path),
                    away: false,
                    resting: false,
                    gone: false,
                });
            }
        }
    }
    let mut inner = recall(app);
    let pairs_changed = inner.saved.pairs != pairs;
    if pairs_changed {
        inner.saved.pairs = pairs;
        save(app, &inner);
    }
    drop(inner);
    if pairs_changed {
        view::pairs_changed(app);
    }
    if ours_changed {
        let _ = app.emit("t3:projects", ());
    }
    Ok(())
}

/// Nagi's projects changed. Nothing waits for Build to follow.
pub fn projects_changed(app: &AppHandle) {
    if app
        .try_state::<Server>()
        .is_none_or(|server| server.live().is_none())
    {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || match_projects(&app));
}

/// The ids in Build of those of these workspaces that are there.
pub fn projects_of(app: &AppHandle, workspaces: &[String]) -> Vec<String> {
    let inner = recall(app);
    let pairs = inner.saved.pairs.iter();
    pairs
        .filter(|p| workspaces.contains(&p.workspace))
        .map(|p| p.project.clone())
        .collect()
}

pub(super) fn carried(app: &AppHandle) -> BTreeSet<String> {
    recall(app).saved.carried.clone()
}

pub(super) fn remember_carried(app: &AppHandle, thread: String) {
    let mut inner = recall(app);
    inner.saved.carried.insert(thread);
    save(app, &inner);
}

/// The other way round.
pub fn workspace_of(app: &AppHandle, project: &str) -> Option<String> {
    let inner = recall(app);
    let mut pairs = inner.saved.pairs.iter();
    let pair = pairs.find(|p| p.project == project && !p.gone);
    pair.map(|p| p.workspace.clone())
}

/// The projects in Build of what was taken off Nagi's list.
pub fn projects_left(app: &AppHandle) -> Vec<String> {
    let inner = recall(app);
    let pairs = inner.saved.pairs.iter();
    pairs
        .filter(|p| p.gone)
        .map(|p| p.project.clone())
        .collect()
}

/// Whether an agent of Build works, or waits for an answer.
pub fn busy(app: &AppHandle) -> bool {
    app.try_state::<Server>()
        .is_some_and(|server| server.live().is_some())
        && threads(app).iter().any(|thread| thread.state.is_open())
}

/// Refuses while an agent of Build works in this project.
pub fn require_idle(app: &AppHandle, workspace_id: &str) -> Result<()> {
    let busy = threads(app).into_iter().any(|thread| {
        thread.workspace_id.as_deref() == Some(workspace_id) && thread.state.is_open()
    });
    if busy && server(app).live().is_some() {
        return Err(AppError::Invalid(
            "An agent is still working in this project, or waits for your answer. Stop it first."
                .into(),
        ));
    }
    Ok(())
}

/// Where Build makes the copies that conversations work in, which its settings can change.
pub fn copies(app: &AppHandle) -> PathBuf {
    let home = data(app);
    let chosen = fs::read(home.join("userdata/settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|all| Some(all["worktreesDirectory"].as_str()?.trim().to_owned()))
        .filter(|folder| Path::new(folder).is_absolute());
    chosen.map_or_else(|| home.join("worktrees"), PathBuf::from)
}

/// The project's id in Build, where it is afterwards. The server has to run.
pub fn project_for(app: &AppHandle, workspace_id: &str) -> Result<String> {
    let ours = projects_here(app)?
        .into_iter()
        .find(|one| one.id == workspace_id)
        .ok_or_else(|| AppError::Invalid("Build needs a project with a folder.".into()))?;
    if !ours.trusted {
        return Err(AppError::Untrusted);
    }
    let paired = |app: &AppHandle| {
        let inner = recall(app);
        let pairs = &inner.saved.pairs;
        pairs
            .iter()
            .find(|p| p.workspace == workspace_id && !p.away)
            .map(|p| p.project.clone())
    };
    // Taken out of Build before: asking for it brings it back.
    recall(app)
        .saved
        .pairs
        .retain(|p| p.workspace != workspace_id || !p.away);
    if paired(app).is_none() {
        match_projects(app)?;
    }
    paired(app).ok_or_else(|| {
        AppError::Unavailable(format!(
            "Build can't open the folder of {}. Check that it is still there.",
            ours.name
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_agents_need_and_drops_what_would_change_the_server() {
        for name in ["T3CODE_HOME", "NODE_OPTIONS", "nagi_data_dir", "T3_CHANNEL"] {
            assert!(foreign(name), "{name}");
        }
        for name in [
            "PATH",
            "ANTHROPIC_MODEL",
            "HTTPS_PROXY",
            "NODE_EXTRA_CA_CERTS",
        ] {
            assert!(!foreign(name), "{name}");
        }
    }

    #[test]
    fn an_empty_database_goes_only_where_there_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let [bundle, home] = ["bundle", "home"].map(|name| dir.path().join(name));
        fs::create_dir_all(&bundle).unwrap();
        let folder = home.join("userdata");
        let database = folder.join("statev2.sqlite");
        place_database(&bundle, &home).unwrap();
        assert!(!database.exists(), "this copy of Nagi came without one");

        fs::write(bundle.join(FRESH), "fresh").unwrap();
        place_database(&bundle, &home).unwrap();
        assert_eq!(fs::read_to_string(&database).unwrap(), "fresh");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);

        fs::write(&database, "theirs").unwrap();
        place_database(&bundle, &home).unwrap();
        assert_eq!(fs::read_to_string(&database).unwrap(), "theirs");

        // An earlier kind of it, or what is left of one that got lost.
        for left in ["state.sqlite", "statev2.sqlite-wal"] {
            fs::remove_dir_all(&folder).unwrap();
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(left), "left").unwrap();
            place_database(&bundle, &home).unwrap();
            assert!(!database.exists(), "{left}");
        }
    }

    #[test]
    fn the_same_port_again_while_it_is_free() {
        let first = usual_port(None, None).unwrap();
        assert_eq!(usual_port(Some(first), None).unwrap(), first);
        let _taken = TcpListener::bind((Ipv4Addr::LOCALHOST, first)).unwrap();
        let other = usual_port(Some(first), None).unwrap();
        assert_ne!(other, first);
        assert_eq!(usual_port(Some(first), Some(other)).unwrap(), other);
    }

    #[test]
    fn secrets_are_long_and_never_the_same() {
        assert_eq!(secret().len(), 64);
        assert_ne!(secret(), secret());
    }

    /// Only this one may use the secret, and what it says back is for people.
    #[test]
    fn asks_with_the_secret_and_passes_on_a_plain_reason() {
        use std::io::{BufRead, BufReader};
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let live = Live {
            port: listener.local_addr().unwrap().port(),
            secret: "tide".into(),
            token: String::new(),
        };
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let head: Vec<String> = BufReader::new(stream.try_clone().unwrap())
                .lines()
                .map_while(|l| l.ok())
                .take_while(|l| !l.is_empty())
                .collect();
            let body = r#"{"error":"That branch is gone."}"#;
            write!(
                stream,
                "HTTP/1.1 422 No\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            head
        });
        let said = request(&live, "/api/nagi/launch", Some(&json!({})), ANSWER).unwrap_err();
        assert_eq!(said.to_string(), "That branch is gone.");
        let head = served.join().unwrap();
        assert!(head.iter().any(|l| l == "x-nagi-secret: tide"), "{head:?}");
    }
}
