//! No test here starts a real agent. Runs either have no process at all, or a
//! small script that prints what an agent would.
use super::{
    approval::{HelperCall, HelperHandler, Question},
    protocol::Item,
    runs::{start_ask, start_build},
    schedule::{End, Lane, Reservation},
    threads::AgentRun,
    *,
};
use crate::{
    files::plain,
    git::{self, Sandbox},
    store::new_id,
    workspace,
};
use rusqlite::params;
use serde_json::Value;
use std::{fs, sync::LazyLock, thread::JoinHandle};

mod acp;
mod asking;
mod events;
mod helping;
mod history;
mod limits;
mod marking;
mod origins;
mod places;
mod previewing;
mod queueing;
mod restarting;
mod reviewing;
mod saving;
mod server;
mod sessions;
mod timing;
// Keys are sealed, which Nagi can do on Windows only so far.
#[cfg(windows)]
mod tooling;
mod uploading;
mod using;
mod working;

const LINES: &str = "1\n2\n3\n4\n5\n6\n7\n8\n";

fn git_cmd(dir: &Path, args: &[&str]) -> String {
    let out = quiet(Path::new("git"))
        .current_dir(plain(dir))
        .args(["-c", "core.hooksPath=/dev/null"])
        .args(["-c", "core.autocrlf=false"])
        .args(args)
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&out.stderr).into_owned();
    assert!(out.status.success(), "git {args:?}: {said}");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// One project with a commit. Each test gets a copy, which is far quicker than
/// asking Git to make it.
static PROJECT: LazyLock<tempfile::TempDir> = LazyLock::new(|| {
    let dir = tempfile::tempdir().unwrap();
    git_cmd(dir.path(), &["init", "-q", "-b", "main"]);
    fs::write(
        dir.path().join(".git/config"),
        "[core]\nautocrlf = false\nrepositoryformatversion = 0\n\
         [user]\nname = Test\nemail = test@example.invalid\n",
    )
    .unwrap();
    fs::write(dir.path().join("a.txt"), LINES).unwrap();
    fs::write(dir.path().join("b.txt"), LINES).unwrap();
    git_cmd(dir.path(), &["add", "."]);
    git_cmd(dir.path(), &["commit", "-qm", "first"]);
    let _ = fs::remove_dir_all(dir.path().join(".git/hooks"));
    dir
});

fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap().flatten() {
        let to = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_folder(&entry.path(), &to);
        } else {
            fs::copy(entry.path(), to).unwrap();
        }
    }
}

/// What is waited for takes a second, and forty where many tests start programs at once. Only
/// what never comes is a fault.
fn eventually(what: &str, mut is_so: impl FnMut() -> bool) {
    let start = Instant::now();
    while !is_so() {
        let waited = start.elapsed();
        assert!(waited < Duration::from_secs(120), "waited too long: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn read(path: impl AsRef<Path>) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

/// Nagi's data, one trusted project with a commit, and everything that was told.
struct World {
    dir: tempfile::TempDir,
    core: Core,
    store: Arc<Store>,
    agents: Agents,
    root: PathBuf,
    project: String,
    told: Arc<Mutex<Vec<Value>>>,
}

impl World {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("data/runs")).unwrap();
        copy_folder(PROJECT.path(), &dir.path().join("project"));
        let root = fs::canonicalize(dir.path().join("project")).unwrap();

        let store = Arc::new(Store::open(&dir.path().join("data/nagi.db")).unwrap());
        let told = Arc::<Mutex<Vec<Value>>>::default();
        let heard = told.clone();
        let agents = Agents::new(Default::default(), move |out| {
            heard.lock().unwrap().push(match out {
                Out::Event(event) => event,
                Out::Changed { thread_id, .. } => json!({ "changed": thread_id }),
            });
        });
        let world = Self {
            core: Core {
                store: StoreRef::Direct(store.clone()),
                agents: agents.clone(),
            },
            project: new_id(),
            dir,
            store,
            agents,
            root,
            told,
        };
        world.sql(&format!(
            "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
             VALUES ('{}', 'Project', '{}', 1, 1, 1)",
            world.project,
            plain(&world.root).display()
        ));
        world
    }

    fn sql(&self, sql: &str) {
        self.store.conn().execute_batch(sql).unwrap();
    }

    fn at(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    /* Conversations and saved runs */

    fn thread(&self) -> String {
        threads::create_thread(&self.store, &self.project, Origin::Build)
            .unwrap()
            .id
    }

    fn helper_thread(&self, lead: &str, lead_run: Option<&str>) -> String {
        let place = Place {
            workspace_id: self.project.clone(),
            thread_id: new_id(),
            parent_thread_id: Some(lead.into()),
            parent_run_id: lead_run.map(Into::into),
            new_title: None,
        };
        threads::insert_helper(&self.store.conn(), &place, "Helper", "task").unwrap();
        place.thread_id
    }

    /// A build that ended, without changes.
    fn past(&self, id: &str, thread: &str) {
        let lead: Option<String> = threads::get_thread(&self.store, thread)
            .unwrap()
            .parent_run_id;
        self.store
            .conn()
            .execute(
                "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt,
                   state, parent_run_id, queued_at, started_at)
                 VALUES (?1, ?2, ?3, 'build', 'claude', 'text', 'prompt', 'done', ?4, ?5, ?5)",
                params![id, thread, self.project, lead, crate::store::now_ms()],
            )
            .unwrap();
    }

    /// A build that ended and whose changes to these files wait for a decision.
    fn open(&self, id: &str, thread: &str, files: &[(&str, &str)]) -> Sandbox {
        self.past(id, thread);
        let copy = git::create_sandbox(&self.root, &self.at("data/runs").join(id)).unwrap();
        for (path, content) in files {
            let path = copy.root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }
        self.store
            .conn()
            .execute(
                "UPDATE agent_runs SET review = 'open', sandbox = ?2, base = ?3 WHERE id = ?1",
                params![id, copy.root.to_string_lossy(), copy.base],
            )
            .unwrap();
        copy
    }

    /// Brings a saved run to life, without a process.
    fn live(&self, id: &str, copy: Option<&Sandbox>) {
        let (thread, lead): (String, Option<String>) = self
            .store
            .conn()
            .query_row(
                "UPDATE agent_runs SET state = 'running' WHERE id = ?1
                 RETURNING thread_id, parent_run_id",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let parent = threads::get_thread(&self.store, &thread)
            .unwrap()
            .parent_thread_id;
        self.agents
            .reserve(
                Reservation {
                    run_id: id.into(),
                    thread_id: thread,
                    workspace_id: self.project.clone(),
                    parent_run_id: lead.filter(|l| self.agents.is_active(l)),
                    lane: if parent.is_some() {
                        Lane::Helper
                    } else {
                        Lane::Build
                    },
                    parent_thread_id: parent,
                    at_once: None,
                    permission: None,
                },
                delegate::MAX_HELPERS_PER_LEAD,
            )
            .unwrap();
        if let Some(copy) = copy {
            self.agents.set_sandbox(id, copy.clone());
        }
        self.agents.launch(id, Box::new(|| {}));
    }

    /// The same as `past` and `live` together.
    fn running(&self, id: &str, thread: &str) {
        self.past(id, thread);
        self.live(id, None);
    }

    fn end(&self, id: &str, state: &'static str, review: &'static str) {
        self.agents.seal(id);
        let end = End {
            state,
            message: None,
            review,
            ran: true,
        };
        self.agents.finish(&self.store, id, end);
    }

    /// State, message and review as they are saved.
    fn saved(&self, id: &str) -> (String, Option<String>, String) {
        self.store
            .conn()
            .query_row(
                "SELECT state, message, review FROM agent_runs WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap()
    }

    fn state(&self, id: &str) -> String {
        self.saved(id).0
    }

    fn review(&self, id: &str) -> String {
        self.saved(id).2
    }

    fn ended(&self, id: &str) -> (String, Option<String>, String) {
        eventually("the run ends", || !self.agents.is_active(id));
        self.saved(id)
    }

    fn shown(&self, thread: &str) -> ThreadContent {
        threads::open_thread(&self.store, &self.agents, &self.project, thread).unwrap()
    }

    fn listed(&self, thread: &str) -> ThreadSummary {
        threads::list_threads(&self.store, &self.agents, &self.project)
            .unwrap()
            .into_iter()
            .find(|t| t.thread.id == thread)
            .unwrap()
    }

    /* What the interface was told */

    fn events(&self, run: &str) -> Vec<Value> {
        let told = self.told.lock().unwrap();
        told.iter().filter(|e| e["runId"] == run).cloned().collect()
    }

    /// Everything about a run that has ended.
    fn all_events(&self, run: &str) -> Vec<Value> {
        eventually("the last event comes", || {
            let events = self.events(run);
            events.last().is_some_and(|e| e.get("review").is_some())
        });
        self.events(run)
    }

    fn times_changed(&self, thread: &str) -> usize {
        // Everything that was told before this has been heard.
        self.agents.changed("", "mark");
        let mut told = self.told.lock().unwrap();
        while !told.iter().any(|e| e["changed"] == "mark") {
            drop(told);
            std::thread::sleep(Duration::from_millis(2));
            told = self.told.lock().unwrap();
        }
        told.retain(|e| e["changed"] != "mark");
        told.iter().filter(|e| e["changed"] == thread).count()
    }

    /* Questions */

    fn asks(&self, run: &str, command: &str) -> JoinHandle<bool> {
        let (agents, store, run) = (self.agents.clone(), self.store.clone(), run.to_string());
        let question = Question {
            name: "Bash".into(),
            input: json!({ "command": command }),
        };
        std::thread::spawn(move || agents.ask(&store, &run, question) == Answer::Allow)
    }

    /// The id of an open question, once it was asked.
    fn question(&self, command: &str) -> String {
        let mut found = None;
        eventually("the question comes", || {
            let told = self.told.lock().unwrap();
            found = told
                .iter()
                .find(|e| e["kind"] == "approval" && e["detail"] == command)
                .map(|e| e["requestId"].as_str().unwrap().to_string());
            found.is_some()
        });
        found.unwrap()
    }

    /* Starting runs with a script in place of an agent */

    fn message(&self, text: &str) -> Message {
        Message {
            model: None,
            effort: None,
            fast: None,
            text: text.into(),
            prompt: text.into(),
            context: vec![],
            waiting: None,
            current: None,
            earlier: vec![],
        }
    }

    fn place(&self, thread: &str) -> Place {
        place_of(threads::get_thread(&self.store, thread).unwrap())
    }

    fn build(&self, thread: &str, provider: Provider, program: PathBuf) -> BuildRequest {
        // Existing review and helper fixtures exercise the disposable copy.
        self.store
            .conn()
            .execute(
                r#"UPDATE threads SET place='{"kind":"copy"}' WHERE id=?1 AND place IS NULL"#,
                [thread],
            )
            .unwrap();
        BuildRequest {
            place: self.place(thread),
            message: self.message("Work"),
            provider,
            continue_run_id: None,
            base: None,
            helpers: false,
            helpers_at_once: None,
            permission: None,
            program,
            own_exe: "nagi.exe".into(),
            project_root: self.root.clone(),
        }
    }

    fn ask(&self, thread: &str, program: PathBuf) -> AskRequest {
        AskRequest {
            place: self.place(thread),
            message: self.message("Why?"),
            provider: Provider::Claude,
            target: None,
            program,
        }
    }

    /// What a lead can do, without a process.
    fn lead(&self, run: &str, thread: &str) -> HelperHandler {
        delegate::handler(delegate::Lead {
            core: self.core.clone(),
            run_id: run.into(),
            request: self.build(thread, Provider::Claude, PathBuf::new()),
        })
    }
}

fn replied(lead: &HelperHandler, call: HelperCall) -> std::result::Result<Value, String> {
    lead(call).map(|reply| serde_json::from_str(&reply.text).unwrap())
}

/// Scripts that behave like an agent. They only run on Windows, like Nagi itself.
#[cfg(windows)]
mod script {
    use super::*;

    pub const INIT: &str = r#"echo {"type":"system","subtype":"init","tools":[],"mcp_servers":[]}"#;
    pub const DONE: &str =
        r#"echo {"type":"result","subtype":"success","is_error":false,"result":"done"}"#;
    pub const FAILED: &str =
        r#"echo {"type":"result","subtype":"error","is_error":true,"result":"no luck"}"#;
    pub const CODEX_DONE: &str = r#"echo {"type":"turn.completed"}"#;
    pub const FOREVER: &str = "ping -n 90 127.0.0.1 >nul";

    pub fn says(text: &str) -> String {
        format!(
            r#"echo {{"type":"stream_event","event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":"{text}"}}}}}}"#
        )
    }

    pub fn touch(file: &Path) -> String {
        format!(">\"{}\" echo yes", file.display())
    }

    /// Waits until the test makes this file.
    pub fn until(file: &Path) -> String {
        let label = new_id().replace('-', "");
        format!(
            ":{label}\r\nif not exist \"{}\" (\r\nping -n 1 127.0.0.1 >nul\r\ngoto {label}\r\n)",
            file.display()
        )
    }

    /// Lets the test speak to Nagi the way the agent's bridge does.
    pub fn tells_bridge(file: &Path) -> String {
        let file = file.display();
        format!(
            ">\"{file}.part\" echo %NAGI_APPROVAL_ADDRESS% %NAGI_APPROVAL_TOKEN% %NAGI_APPROVAL_HELPERS%\r\n\
             >>\"{file}.part\" echo %CD%\r\n\
             move \"{file}.part\" \"{file}\" >nul"
        )
    }

    impl World {
        pub fn script(&self, lines: &[&str]) -> PathBuf {
            let path = self.at(&format!("{}.cmd", new_id()));
            // Cargo puts every build folder of whisper.cpp on PATH, and cmd finds nothing in one
            // that long.
            let start = "@echo off\r\nset \"PATH=%SystemRoot%\\System32;%SystemRoot%\"";
            fs::write(&path, format!("{start}\r\n{}\r\n", lines.join("\r\n"))).unwrap();
            path
        }
    }

    /// The other end of `tells_bridge`.
    pub struct Bridge {
        address: String,
        token: String,
        pub helpers: String,
        pub folder: PathBuf,
    }

    impl Bridge {
        pub fn of(file: &Path) -> Self {
            eventually("the script starts", || file.exists());
            let said = read(file);
            let (first, folder) = said.split_once('\n').unwrap();
            let mut words = first.split_whitespace().map(String::from);
            Self {
                address: words.next().unwrap(),
                token: words.next().unwrap(),
                helpers: words.next().unwrap(),
                folder: folder.trim().into(),
            }
        }

        pub fn call(&self, tool: &str, input: Value) -> std::result::Result<Value, String> {
            approval::relay_helper(&self.address, &self.token, tool, &input)
                .map(|(text, _)| serde_json::from_str(&text).unwrap())
        }
    }
}
