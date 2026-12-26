use super::*;
use serde_json::Value;

const SHAPE: &str = "
CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, deleted_at TEXT);
CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT,
  created_at TEXT, updated_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT);
CREATE TABLE orchestration_v2_projection_runs(run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER,
  provider TEXT, status TEXT, completed_at TEXT, payload_json TEXT);
CREATE TABLE orchestration_v2_projection_messages(message_id INTEGER PRIMARY KEY, thread_id TEXT, run_id TEXT,
  role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT);";

/// A T3 Code that never was, with one project in a folder that is there.
struct Made {
    dir: tempfile::TempDir,
    conn: Connection,
    store: Store,
    minute: std::cell::Cell<u32>,
}
impl Made {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("userdata")).unwrap();
        fs::create_dir_all(dir.path().join("Tide")).unwrap();
        let conn = Connection::open(data(dir.path())).unwrap();
        conn.pragma_update(None, "journal_mode", "wal").unwrap();
        conn.execute_batch(SHAPE).unwrap();
        let made = Self {
            store: Store::in_memory().unwrap(),
            dir,
            conn,
            minute: Default::default(),
        };
        made.project("p", "Tide", None);
        made
    }
    fn path(&self) -> PathBuf {
        data(self.dir.path())
    }
    fn now(&self) -> String {
        let minute = self.minute.get();
        self.minute.set(minute + 1);
        format!("2026-12-20T{:02}:{:02}:00.250Z", minute / 60, minute % 60)
    }
    fn project(&self, id: &str, folder: &str, deleted: Option<&str>) {
        let root = self.dir.path().join(folder);
        self.conn
            .execute(
                "INSERT INTO projection_projects VALUES(?,?,?,?)",
                params![id, folder, root.to_str().unwrap(), deleted],
            )
            .unwrap();
    }
    fn thread(&self, id: &str, project: &str, more: Value) {
        let at = self.now();
        self.conn
            .execute(
                "INSERT INTO orchestration_v2_projection_threads VALUES(?1,?2,?3,?4,?4,NULL,NULL,?5)",
                params![id, project, format!("About {id}"), at, more.to_string()],
            )
            .unwrap();
    }
    fn run(&self, thread: &str, id: &str, provider: &str, status: &str) {
        let done = (status != "running").then_some("2026-12-21T00:00:00.000Z");
        self.conn
            .execute(
                "INSERT INTO orchestration_v2_projection_runs
                 VALUES(?1,?2,(SELECT count(*) FROM orchestration_v2_projection_runs),?3,?4,?5,?6)",
                params![
                    id,
                    thread,
                    provider,
                    status,
                    done,
                    json!({"modelSelection":{"model":"some-model"}}).to_string()
                ],
            )
            .unwrap();
    }
    fn say(&self, run: &str, role: &str, text: &str, more: Value) {
        let mut said = json!({"text": text, "createdBy": if role == "user" { "user" } else { "agent" },
            "creationSource": "web", "attachments": []});
        for (key, value) in more.as_object().unwrap() {
            said[key] = value.clone();
        }
        let at = self.now();
        self.conn
            .execute(
                "INSERT INTO orchestration_v2_projection_messages(thread_id,run_id,role,created_at,updated_at,payload_json)
                 SELECT thread_id, run_id, ?2, ?3, ?3, ?4 FROM orchestration_v2_projection_runs WHERE run_id = ?1",
                params![run, role, at, said.to_string()],
            )
            .unwrap();
    }
    /// A thread with one message and its answer.
    fn small(&self, id: &str, project: &str, more: Value) {
        self.thread(id, project, more);
        let run = format!("{id}-run");
        self.run(id, &run, "claudeAgent", "completed");
        self.say(&run, "user", "When is high tide?", json!({}));
        self.say(&run, "assistant", "At noon.", json!({}));
    }
    fn look(&self) -> Vec<T3Project> {
        look(&self.store, &self.path()).unwrap()
    }
    fn take(&self, ids: &[&str]) -> T3Brought {
        let ids: Vec<String> = ids.iter().map(|i| i.to_string()).collect();
        take(&self.store, &self.path(), &ids).unwrap()
    }
    /// What Nagi has now: text, provider, state, note, and what was answered.
    fn kept(&self) -> Vec<(String, String, String, Option<String>, String)> {
        let conn = self.store.conn();
        let mut ask = conn
            .prepare(
                "SELECT text, provider, state, message, COALESCE(transcript ->> '$[0].text', '')
                 FROM agent_runs ORDER BY queued_at, rowid",
            )
            .unwrap();
        let rows = ask
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    }
    fn count(&self, table: &str) -> i64 {
        let sql = format!("SELECT count(*) FROM {table}");
        self.store.conn().query_row(&sql, [], |r| r.get(0)).unwrap()
    }
}
fn kept(
    text: &str,
    provider: &str,
    state: &str,
    said: &str,
) -> (String, String, String, Option<String>, String) {
    (
        text.into(),
        provider.into(),
        state.into(),
        None,
        said.into(),
    )
}

#[test]
fn lists_what_a_person_would_know_and_leaves_helpers_out() {
    let made = Made::new();
    made.project("gone", "Moved away", None);
    made.project("deleted", "Tide", Some("2026-12-20T00:00:00Z"));
    made.small("one", "p", json!({}));
    made.small(
        "helper",
        "p",
        json!({"lineage":{"parentThreadId":"one","relationshipToParent":"subagent"}}),
    );
    made.small("lost", "gone", json!({}));
    made.small("binned", "deleted", json!({}));
    made.thread("empty", "p", json!({}));
    made.small("two", "p", json!({"lineage":{}}));
    let all = made.look();
    let names: Vec<_> = all
        .iter()
        .map(|p| {
            let ids: Vec<&str> = p.threads.iter().map(|t| &*t.id).collect();
            (&*p.name, p.here, ids)
        })
        .collect();
    assert_eq!(
        names,
        [
            ("Tide", true, vec!["two", "one"]),
            ("Moved away", false, vec!["lost"])
        ]
    );
    assert_eq!(all[0].threads[0].messages, 1);
    assert_eq!(all[0].threads[1].updated_at, 1_797_724_800_250);
}

#[test]
fn a_thread_comes_over_with_its_words_dates_and_who_answered() {
    let made = Made::new();
    made.thread("t", "p", json!({"settledAt":"2026-12-22T00:00:00Z"}));
    made.run("t", "a", "claudeAgent", "completed");
    made.say("a", "user", "Look at this", json!({"attachments":[{}]}));
    made.say("a", "assistant", "Looking.", json!({}));
    made.say("a", "assistant", "It is a boat.", json!({}));
    // Written while it answered.
    made.say("a", "user", "And the harbour?", json!({}));
    made.say("a", "assistant", "Closed.", json!({}));
    // T3 Code telling the agent something is not the person's message.
    made.run("t", "b", "claudeAgent", "completed");
    made.say(
        "b",
        "user",
        "A helper has finished",
        json!({"createdBy":"agent","creationSource":"server"}),
    );
    made.say("b", "assistant", "The helper agrees.", json!({}));
    made.run("t", "c", "cursor", "failed");
    made.say("c", "user", "Try again", json!({}));
    made.run("t", "d", "codex", "running");
    made.say("d", "user", "Once more", json!({}));
    made.say("d", "user", "please", json!({}));

    let done = made.take(&["t"]);
    assert_eq!((done.threads, done.settled), (1, 1));
    let mut last = kept("Once more\n\nplease", "codex", "cancelled", "");
    last.3 = Some("It was still going in T3 Code when this was brought over.".into());
    assert_eq!(
        made.kept(),
        [
            kept(
                "Look at this\n\n(1 attachment stayed in T3 Code)",
                "claude",
                "done",
                "Looking.\n\nIt is a boat."
            ),
            kept(
                "And the harbour?",
                "claude",
                "done",
                "Closed.\n\nThe helper agrees."
            ),
            kept("Try again", "cursor", "failed", ""),
            last,
        ]
    );
    let conn = made.store.conn();
    let (title, origin, created, settled, draft, trusted): (
        String,
        String,
        i64,
        bool,
        String,
        bool,
    ) = conn
        .query_row(
            "SELECT t.title, origin, t.created_at, settled_at IS NOT NULL, draft, w.trusted
             FROM threads t JOIN workspaces w ON w.id = t.workspace_id",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .unwrap();
    assert_eq!((&*title, &*origin, settled), ("About t", "build", true));
    assert_eq!(created, 1_797_724_800_250);
    assert!(!trusted, "a folder that came along may not run code");
    let draft: Value = serde_json::from_str(&draft).unwrap();
    assert_eq!(
        (&draft["mode"], &draft["provider"], &draft["text"]),
        (&json!("ask"), &json!("codex"), &json!(""))
    );
}

#[test]
fn a_thread_that_an_agent_began_says_so() {
    let made = Made::new();
    made.thread("t", "p", json!({}));
    made.run("t", "a", "claudeAgent", "completed");
    let by = json!({"createdBy":"agent","creationSource":"mcp"});
    made.say("a", "user", "Make a film", by);
    made.say("a", "assistant", "Made.", json!({}));
    made.take(&["t"]);
    let words = "(Written by an agent in T3 Code)\n\nMake a film";
    assert_eq!(made.kept(), [kept(words, "claude", "done", "Made.")]);
}

#[test]
fn nothing_comes_twice_unless_it_was_deleted_here() {
    let made = Made::new();
    made.small("one", "p", json!({}));
    made.small("two", "p", json!({}));
    assert_eq!(made.take(&["one", "one"]).known, 1);
    assert_eq!(made.count("threads"), 1);
    let threads = &made.look()[0].threads;
    assert_eq!((threads[0].brought, threads[1].brought), (false, true));
    let again = made.take(&["one", "two"]);
    assert_eq!((again.threads, again.known), (1, 1));
    assert_eq!((made.count("threads"), made.count("workspaces")), (2, 1));
    let sql = "DELETE FROM threads WHERE brought_from = 't3:one'";
    made.store.conn().execute(sql, []).unwrap();
    assert_eq!(made.take(&["one"]).threads, 1);
}

#[test]
fn what_cannot_come_is_counted_and_the_rest_still_does() {
    let made = Made::new();
    made.project("gone", "Moved away", None);
    made.small("lost", "gone", json!({}));
    made.small("one", "p", json!({}));
    let done = made.take(&["lost", "no such", "one"]);
    assert_eq!((done.threads, done.missed), (1, 2));
}

#[test]
fn a_very_long_thread_keeps_its_newest_part_and_room_for_more() {
    let made = Made::new();
    made.thread("t", "p", json!({}));
    for n in 0..MOST_RUNS + 3 {
        let run = format!("r{n}");
        made.run("t", &run, "claudeAgent", "completed");
        made.say(&run, "user", &format!("Question {n}"), json!({}));
        made.say(&run, "assistant", "Yes.", json!({}));
    }
    assert_eq!(made.take(&["t"]).shortened, 1);
    let kept = made.kept();
    assert_eq!((kept.len(), &*kept[0].0), (MOST_RUNS, "Question 3"));
}

#[test]
fn t3_code_is_only_read_whether_it_is_open_or_not() {
    let made = Made::new();
    made.small("one", "p", json!({}));
    // Open, and in the middle of writing.
    let writing = Connection::open(made.path()).unwrap();
    writing
        .execute_batch("BEGIN IMMEDIATE; UPDATE projection_projects SET title = 'Half'")
        .unwrap();
    assert_eq!(made.look()[0].name, "Tide");
    drop(writing);
    let Made {
        dir, conn, store, ..
    } = made;
    conn.close().unwrap();
    let files = || {
        let mut all: Vec<_> = fs::read_dir(dir.path().join("userdata"))
            .unwrap()
            .map(|f| f.unwrap().file_name())
            .collect();
        all.sort();
        (all, fs::read(data(dir.path())).unwrap())
    };
    let before = files();
    assert_eq!(before.0.len(), 1, "closed, it leaves one file");
    assert_eq!(look(&store, &data(dir.path())).unwrap().len(), 1);
    take(&store, &data(dir.path()), &["one".into()]).unwrap();
    assert!(before == files(), "nothing was added or changed");
}

#[test]
fn another_shape_is_said_and_brings_nothing() {
    let made = Made::new();
    made.small("one", "p", json!({}));
    made.conn
        .execute_batch("ALTER TABLE orchestration_v2_projection_runs RENAME COLUMN status TO phase")
        .unwrap();
    let error = take(&made.store, &made.path(), &["one".into()]).unwrap_err();
    assert!(error.to_string().contains("does not know yet"), "{error}");
    assert_eq!((made.count("threads"), made.count("workspaces")), (0, 0));
    let nowhere = look(&made.store, &made.dir.path().join("none.sqlite")).unwrap_err();
    assert!(nowhere.to_string().contains("does not know yet"));
    fs::write(made.dir.path().join("odd.sqlite"), b"not a database at all").unwrap();
    assert!(look(&made.store, &made.dir.path().join("odd.sqlite")).is_err());
}
