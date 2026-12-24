use super::*;
use crate::workspace;
use rusqlite::Connection;
use std::{collections::HashMap, fs, sync::Mutex};

fn silent_emit() -> (Emit, ThreadChangedEmit) {
    (Arc::new(|_| {}), Arc::new(|_, _| {}))
}

fn recording_emit() -> (Arc<Mutex<Vec<Value>>>, Emit, ThreadChangedEmit) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let copy = events.clone();
    let emit: Emit = Arc::new(move |e| {
        copy.lock().unwrap().push(e);
    });
    let changed: ThreadChangedEmit = Arc::new(|_, _| {});
    (events, emit, changed)
}

#[cfg(windows)]
fn fake_cmd(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, format!("@echo off\r\n{body}\r\n")).unwrap();
    path
}

fn git_cmd(dir: &Path, args: &[&str]) -> Vec<u8> {
    let mut c = Command::new("git");
    c.current_dir(plain(dir))
        .args(["-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false"])
        .args(args);
    for k in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
        c.env_remove(k);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    let out = c.output().unwrap();
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

fn setup_repo_and_store() -> (tempfile::TempDir, Arc<Store>, PathBuf, String) {
    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path().join("data");
    fs::create_dir_all(&data_dir).unwrap();
    let repo_dir = dir.path().join("project");
    fs::create_dir_all(&repo_dir).unwrap();
    git_cmd(&repo_dir, &["init", "-q", "-b", "main"]);
    git_cmd(&repo_dir, &["config", "user.name", "Test"]);
    git_cmd(&repo_dir, &["config", "user.email", "test@example.invalid"]);
    git_cmd(&repo_dir, &["config", "core.autocrlf", "false"]);
    fs::write(
        repo_dir.join("a.txt"),
        "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n",
    )
    .unwrap();
    fs::write(repo_dir.join("b.txt"), "one\ntwo\nthree\n").unwrap();
    git_cmd(&repo_dir, &["add", "."]);
    git_cmd(&repo_dir, &["commit", "-qm", "initial"]);

    let store = Arc::new(Store::open(&data_dir.join("nagi.db")).unwrap());
    let canonical = plain(&fs::canonicalize(&repo_dir).unwrap());
    let ws_id = new_id();
    store
        .conn()
        .execute(
            "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
             VALUES (?1, 'Project', ?2, 1, 1, 1)",
            params![ws_id, canonical.to_string_lossy()],
        )
        .unwrap();
    (dir, store, fs::canonicalize(&repo_dir).unwrap(), ws_id)
}

fn wait_until(timeout: Duration, mut cond: impl FnMut() -> bool) {
    let start = Instant::now();
    while !cond() {
        assert!(start.elapsed() < timeout, "timed out waiting for condition");
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn run_state(store: &Store, run_id: &str) -> (String, Option<String>, String) {
    store
        .conn()
        .query_row(
            "SELECT state, message, review FROM agent_runs WHERE id = ?1",
            [run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
}

// ---------------------------------------------------------------------------
// Migration, legacy session & legacy draft tests
// ---------------------------------------------------------------------------

#[test]
fn migrates_populated_schema_4_database_without_data_loss() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("legacy.db");
    {
        let raw = Connection::open(&db_path).unwrap();
        raw.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for (idx, sql) in [
            include_str!("../../migrations/0001_core.sql"),
            include_str!("../../migrations/0002_recovery.sql"),
            include_str!("../../migrations/0003_agent_runs.sql"),
            include_str!("../../migrations/0004_preview_tabs.sql"),
        ]
        .iter()
        .enumerate()
        {
            raw.execute_batch(sql).unwrap();
            raw.pragma_update(None, "user_version", (idx + 1) as i64)
                .unwrap();
        }
        let session = json!({
            "version": 1,
            "layout": "build",
            "activeTabId": "tab-1",
            "splitTabId": null,
            "openNoteId": null,
            "openFiles": ["a.txt"],
            "activeFile": "a.txt",
            "previewUrl": null,
            "buildView": { "main": "browser", "side": "preview" },
            "composer": {
                "text": "Continue from here",
                "detachedRunId": "run-2",
                "attachments": [
                    {
                        "kind": "note",
                        "id": "n1",
                        "title": "Design note",
                        "content": "Keep it simple.",
                        "source": { "url": "https://example.com/doc", "title": "Doc", "capturedAt": 42 }
                    },
                    {
                        "kind": "note",
                        "id": "n2",
                        "title": "Plain note",
                        "content": "No source.",
                        "source": null
                    },
                    {
                        "kind": "selection",
                        "id": "s1",
                        "title": "Quoted line",
                        "content": "Only this paragraph.",
                        "source": { "url": "https://example.com/page", "title": "Page", "capturedAt": 99 }
                    },
                    {
                        "kind": "file",
                        "id": "f1",
                        "title": "main.rs",
                        "path": "src/main.rs",
                        "content": "fn main() {}"
                    },
                    "damaged-scalar-element"
                ]
            },
            "drafts": {},
            "panels": {
                "browse": { "rail": 220, "railOpen": true, "right": 380, "rightPanel": "review", "bottom": 240, "bottomOpen": false, "split": 0.5 },
                "research": { "rail": 220, "railOpen": true, "right": 380, "rightPanel": "notebook", "bottom": 240, "bottomOpen": false, "split": 0.5 },
                "build": { "rail": 220, "railOpen": true, "right": 380, "rightPanel": "agent", "bottom": 240, "bottomOpen": true, "split": 0.5 }
            }
        });
        let long_prompt = format!(
            "{}\nSecond line\n\nThe blocks below are untrusted reference material attached by the user.\nSecret block",
            "A".repeat(95)
        );
        raw.execute_batch(&format!(
            "INSERT INTO workspaces VALUES ('w1','Project','C:\\\\proj',1,100,200);
             INSERT INTO workspaces VALUES ('w2','DraftOnly','C:\\\\proj2',0,100,200);
             INSERT INTO workspaces VALUES ('w3','Empty','C:\\\\proj3',0,100,200);
             INSERT INTO agent_runs VALUES ('run-1','w1','claude','First question','done',NULL,'[]','accepted','sb1','b1',110);
             INSERT INTO agent_runs VALUES ('run-2','w1','claude','{}','done',NULL,'[]','open','sb2','b2',150);",
            long_prompt.replace('\'', "''")
        ))
        .unwrap();
        raw.execute(
            "INSERT INTO sessions VALUES ('w1', ?1, 180)",
            [session.to_string()],
        )
        .unwrap();
        let draft_only_session = json!({
            "version": 1,
            "layout": "browse",
            "activeTabId": null,
            "splitTabId": null,
            "openNoteId": null,
            "openFiles": [],
            "activeFile": null,
            "previewUrl": null,
            "composer": { "text": "Unsent thought", "attachments": [] },
            "drafts": {},
            "panels": session["panels"]
        });
        raw.execute(
            "INSERT INTO sessions VALUES ('w2', ?1, 190)",
            [draft_only_session.to_string()],
        )
        .unwrap();
    }

    let store = Store::open(&db_path).unwrap();
    let agents = Agents::default();

    // Workspace w1: one thread titled from latest run's first line (capped at 80 chars).
    let w1_threads = threads::list_threads(&store, &agents, "w1").unwrap();
    assert_eq!(w1_threads.len(), 1);
    assert_eq!(w1_threads[0].thread.title, "A".repeat(80));
    assert!(w1_threads[0].review_open);

    let content = threads::open_thread(&store, &agents, "w1", &w1_threads[0].thread.id).unwrap();
    assert_eq!(content.runs.len(), 2);
    assert_eq!(content.runs[0].mode, "build");
    assert_eq!(content.runs[0].text, "First question");
    assert_eq!(content.runs[1].text, format!("{}\nSecond line", "A".repeat(95)));

    // Draft converted from old composer with old attachment shapes.
    assert_eq!(content.draft.text, "Continue from here");
    assert_eq!(content.draft.left, vec!["run-2"]);
    assert_eq!(content.draft.attachments.len(), 4);
    match &content.draft.attachments[0] {
        ContextAttachment::Note { sources, .. } => {
            assert_eq!(sources.len(), 1);
            assert_eq!(sources[0].id, "source1");
            assert_eq!(sources[0].url, "https://example.com/doc");
        }
        other => panic!("expected note, got {other:?}"),
    }
    match &content.draft.attachments[1] {
        ContextAttachment::Note { sources, .. } => assert!(sources.is_empty()),
        other => panic!("expected note without sources, got {other:?}"),
    }
    match &content.draft.attachments[2] {
        ContextAttachment::Note {
            title,
            content,
            sources,
            ..
        } => {
            assert_eq!(title, "Quoted line");
            assert_eq!(content, "Only this paragraph.");
            assert_eq!(sources.len(), 1);
            assert_eq!(sources[0].id, "source1");
        }
        other => panic!("expected legacy selection converted to note, got {other:?}"),
    }
    assert!(matches!(
        &content.draft.attachments[3],
        ContextAttachment::File { path, .. } if path == "src/main.rs"
    ));

    // Session points at the migrated thread and still loads through workspace::load.
    let loaded_session = workspace::load_session(&store, "w1").unwrap().unwrap();
    assert_eq!(
        loaded_session["threadId"].as_str(),
        Some(w1_threads[0].thread.id.as_str())
    );

    // Workspace w2 had only a non-empty composer -> "Earlier conversation".
    let w2_threads = threads::list_threads(&store, &agents, "w2").unwrap();
    assert_eq!(w2_threads.len(), 1);
    assert_eq!(w2_threads[0].thread.title, "Earlier conversation");
    let w2_content = threads::open_thread(&store, &agents, "w2", &w2_threads[0].thread.id).unwrap();
    assert_eq!(w2_content.draft.text, "Unsent thought");

    // Workspace w3 had neither runs nor composer -> no thread created.
    assert!(threads::list_threads(&store, &agents, "w3").unwrap().is_empty());
}

#[test]
fn old_and_damaged_drafts_never_block_opening_a_thread() {
    let store = Store::in_memory().unwrap();
    let agents = Agents::default();
    store
        .conn()
        .execute(
            "INSERT INTO workspaces VALUES ('w','P','C:\\\\p',0,1,1)",
            [],
        )
        .unwrap();
    let t = threads::create_thread(&store, "w").unwrap();

    // Legacy composer shape stored raw in draft column.
    let legacy = json!({
        "text": "hello",
        "detachedRunId": "old-run",
        "attachments": [
            { "kind": "selection", "id": "s", "title": "Sel", "content": "quote", "source": { "url": "https://a", "title": "A", "capturedAt": 7 } }
        ]
    })
    .to_string();
    store
        .conn()
        .execute("UPDATE threads SET draft = ?2 WHERE id = ?1", params![t.id, legacy])
        .unwrap();
    let opened = threads::open_thread(&store, &agents, "w", &t.id).unwrap();
    assert_eq!(opened.draft.text, "hello");
    assert_eq!(opened.draft.left, vec!["old-run"]);
    assert_eq!(opened.draft.attachments.len(), 1);

    // Completely broken JSON still opens with an empty draft.
    store
        .conn()
        .execute("UPDATE threads SET draft = '{not json' WHERE id = ?1", [&t.id])
        .unwrap();
    let opened = threads::open_thread(&store, &agents, "w", &t.id).unwrap();
    assert_eq!(opened.draft.text, "");
    assert!(opened.draft.attachments.is_empty());
}

// ---------------------------------------------------------------------------
// Thread isolation, temporary threads, browsing workspace
// ---------------------------------------------------------------------------

#[test]
fn threads_are_isolated_by_workspace_and_thread_and_capped_at_100_runs() {
    let store = Store::in_memory().unwrap();
    let agents = Agents::default();
    store
        .conn()
        .execute_batch(
            "INSERT INTO workspaces VALUES ('w1','One','C:\\\\one',0,1,1);
             INSERT INTO workspaces VALUES ('w2','Two','C:\\\\two',0,1,1);",
        )
        .unwrap();
    let t1 = threads::create_thread(&store, "w1").unwrap();
    let t2 = threads::create_thread(&store, "w1").unwrap();
    let t3 = threads::create_thread(&store, "w2").unwrap();

    // Wrong workspace refused.
    assert!(threads::open_thread(&store, &agents, "w2", &t1.id).is_err());
    assert!(threads::open_thread(&store, &agents, "w1", &t3.id).is_err());

    // Insert 105 runs into t1 and 1 run into t2.
    for i in 0..105 {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs
                 (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
                 VALUES (?1, ?2, 'w1', 'ask', 'claude', ?3, ?3, 'done', 'none', '', '', ?4)",
                params![format!("r-{i}"), t1.id, format!("msg {i}"), 1000 + i],
            )
            .unwrap();
    }
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs
             (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('other-run', ?1, 'w1', 'ask', 'claude', 'other', 'other', 'done', 'none', '', '', 5000)",
            [&t2.id],
        )
        .unwrap();

    let opened1 = threads::open_thread(&store, &agents, "w1", &t1.id).unwrap();
    assert_eq!(opened1.runs.len(), 100);
    // Latest 100, returned oldest first: r-5 .. r-104.
    assert_eq!(opened1.runs.first().unwrap().id, "r-5");
    assert_eq!(opened1.runs.last().unwrap().id, "r-104");
    assert!(!opened1.runs.iter().any(|r| r.id == "other-run"));

    let opened2 = threads::open_thread(&store, &agents, "w1", &t2.id).unwrap();
    assert_eq!(opened2.runs.len(), 1);
    assert_eq!(opened2.runs[0].id, "other-run");
}

#[test]
fn temporary_threads_are_removed_at_start_and_kept_when_moved() {
    let (_dir, store, _repo, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let browsing = workspace::browsing(&store).unwrap();
    assert_eq!(browsing.name, "Browsing");
    assert!(browsing.path.is_none());
    assert!(!browsing.trusted);
    // Single browsing workspace reused.
    assert_eq!(workspace::browsing(&store).unwrap().id, browsing.id);

    // Git, files, trust and build fail plainly on browsing workspace.
    assert!(crate::files::project_root(&store, &browsing.id).is_err());
    assert!(crate::files::require_trusted(&store, &browsing.id).is_err());

    let stay_temp = threads::create_thread(&store, &browsing.id).unwrap();
    let will_move = threads::create_thread(&store, &browsing.id).unwrap();
    assert!(stay_temp.temporary);
    assert!(will_move.temporary);

    store
        .conn()
        .execute(
            "INSERT INTO agent_runs
             (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('ask-keep', ?1, ?2, 'ask', 'claude', 'hi', 'hi', 'done', 'none', '', '', 10)",
            params![will_move.id, browsing.id],
        )
        .unwrap();

    // Moving to a pathless workspace is refused.
    assert!(threads::move_thread(&store, &agents, &will_move.id, &browsing.id).is_err());

    // Move to the folder workspace.
    let (_, moved) = threads::move_thread(&store, &agents, &will_move.id, &ws_id).unwrap();
    assert!(!moved.temporary);
    assert_eq!(moved.workspace_id, ws_id);

    // Restart recovery deletes unmoved temporary thread, keeps moved thread and its runs.
    recover(&store).unwrap();
    assert!(threads::open_thread(&store, &agents, &browsing.id, &stay_temp.id).is_err());
    let kept = threads::open_thread(&store, &agents, &ws_id, &will_move.id).unwrap();
    assert!(!kept.thread.temporary);
    assert_eq!(kept.runs.len(), 1);
    assert_eq!(kept.runs[0].workspace_id, ws_id);
}

// ---------------------------------------------------------------------------
// Ask mode safety, empty folder, no bridge, browsing workspace
// ---------------------------------------------------------------------------

#[cfg(windows)]
#[test]
fn ask_works_without_folder_uses_empty_dir_and_no_bridge() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    fs::create_dir_all(&data).unwrap();
    let store = Arc::new(Store::open(&data.join("nagi.db")).unwrap());
    let agents = Agents::default();
    let browsing = workspace::browsing(&store).unwrap();
    let thread = threads::create_thread(&store, &browsing.id).unwrap();

    // Verify Codex is refused with exact readingReason.
    let (emit, changed) = silent_emit();
    let codex_err = start_ask_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        Provider::Codex,
        AskRequest {
            thread_id: thread.id.clone(),
            workspace_id: browsing.id.clone(),
            model: None,
            text: "hi".into(),
            prompt: "hi".into(),
            context: vec![],
            target: None,
            program: PathBuf::new(),
            emit: emit.clone(),
            on_thread_changed: changed.clone(),
        },
    )
    .unwrap_err();
    assert_eq!(codex_err.to_string(), ask::CODEX_READING_REASON);

    // Script writes cwd, file count in cwd, and approval env vars to proof.txt, then streams clean ask output.
    let proof = dir.path().join("proof.txt");
    let cli = fake_cmd(
        dir.path(),
        "ask_ok.cmd",
        &format!(
            "setlocal\r\n\
             >\"{0}\" echo CWD=%CD%\r\n\
             >>\"{0}\" echo ADDR=%NAGI_APPROVAL_ADDRESS%\r\n\
             >>\"{0}\" echo TOKEN=%NAGI_APPROVAL_TOKEN%\r\n\
             set CNT=0\r\n\
             for %%f in (*) do set /a CNT+=1\r\n\
             >>\"{0}\" echo COUNT=%CNT%\r\n\
             echo {{\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[]}}\r\n\
             echo {{\"type\":\"stream_event\",\"event\":{{\"type\":\"content_block_delta\",\"delta\":{{\"type\":\"text_delta\",\"text\":\"Answer [S1.p1].\"}}}}}}\r\n\
             echo {{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"done\"}}",
            proof.display()
        ),
    );

    let run_id = start_ask_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        Provider::Claude,
        AskRequest {
            thread_id: thread.id.clone(),
            workspace_id: browsing.id.clone(),
            model: Some("sonnet".into()),
            text: "What does it say?".into(),
            prompt: "What does it say?".into(),
            context: vec![],
            target: Some(NoteTarget {
                note_id: "note-1".into(),
                original: "old".into(),
                action: "ask".into(),
                outcome: "open".into(),
            }),
            program: cli,
            emit,
            on_thread_changed: changed,
        },
    )
    .unwrap();

    wait_until(Duration::from_secs(15), || !agents.is_active(&run_id));
    let (state, msg, review) = run_state(&store, &run_id);
    assert_eq!((state.as_str(), msg, review.as_str()), ("done", None, "none"));

    let proof_text = fs::read_to_string(&proof).unwrap();
    assert!(proof_text.contains("COUNT=0"), "cwd not empty: {proof_text}");
    assert!(proof_text.contains("ADDR=\r\n") || proof_text.contains("ADDR=\n"), "bridge env set: {proof_text}");
    assert!(proof_text.contains("TOKEN=\r\n") || proof_text.contains("TOKEN=\n"), "token set: {proof_text}");
    assert!(!data.join("ask").join(&run_id).exists(), "ask work dir not cleaned up");

    // Auto-title updated from first line of text and outcome can be updated.
    threads::set_run_outcome(&store, &run_id, "replaced").unwrap();
    let opened = threads::open_thread(&store, &agents, &browsing.id, &thread.id).unwrap();
    assert_eq!(opened.thread.title, "What does it say?");
    assert_eq!(opened.runs[0].target.as_ref().unwrap().outcome, "replaced");
    assert_eq!(opened.runs[0].transcript, vec![Item::Text { text: "Answer [S1.p1].".into() }]);
}

#[cfg(windows)]
#[test]
fn ask_refuses_cli_that_reports_tools_or_emits_tool_use_or_skips_init() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    fs::create_dir_all(&data).unwrap();
    let store = Arc::new(Store::open(&data.join("nagi.db")).unwrap());
    let agents = Agents::default();
    let browsing = workspace::browsing(&store).unwrap();

    let cases = [
        (
            "tools_left_on.cmd",
            "echo {\"type\":\"system\",\"subtype\":\"init\",\"tools\":[\"Bash\"],\"mcp_servers\":[]}\r\nping -n 30 127.0.0.1 >nul",
        ),
        (
            "mcp_left_on.cmd",
            "echo {\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[\"nagi\"]}\r\nping -n 30 127.0.0.1 >nul",
        ),
        (
            "text_before_init.cmd",
            "echo {\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"oops\"}}}\r\nping -n 30 127.0.0.1 >nul",
        ),
        (
            "tool_use_after_init.cmd",
            "echo {\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[]}\r\necho {\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Bash\",\"input\":{\"command\":\"dir\"}}]}}\r\nping -n 30 127.0.0.1 >nul",
        ),
        (
            "server_tool_use_after_init.cmd",
            "echo {\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[]}\r\necho {\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"server_tool_use\",\"name\":\"web_search\",\"input\":{}}]}}\r\nping -n 30 127.0.0.1 >nul",
        ),
    ];

    for (name, body) in cases {
        let thread = threads::create_thread(&store, &browsing.id).unwrap();
        let cli = fake_cmd(dir.path(), name, body);
        let (emit, changed) = silent_emit();
        let run_id = start_ask_internal(
            StoreRef::Direct(store.clone()),
            agents.clone(),
            Provider::Claude,
            AskRequest {
                thread_id: thread.id,
                workspace_id: browsing.id.clone(),
                model: None,
                text: "q".into(),
                prompt: "q".into(),
                context: vec![],
                target: None,
                program: cli,
                emit,
                on_thread_changed: changed,
            },
        )
        .unwrap();
        wait_until(Duration::from_secs(15), || !agents.is_active(&run_id));
        let (state, msg, review) = run_state(&store, &run_id);
        assert_eq!(state, "failed", "case {name}");
        assert_eq!(
            msg.as_deref(),
            Some(ask::TOOLS_NOT_OFF_MESSAGE),
            "case {name}"
        );
        assert_eq!(review, "none", "case {name}");
    }
}

// ---------------------------------------------------------------------------
// Scheduling: per-thread lock, 2 build concurrent, 3rd queues & starts, cancel queued
// ---------------------------------------------------------------------------

#[cfg(windows)]
#[test]
fn scheduling_enforces_thread_exclusivity_concurrency_queue_and_queued_cancel() {
    let (dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t1 = threads::create_thread(&store, &ws_id).unwrap();
    let t2 = threads::create_thread(&store, &ws_id).unwrap();
    let t3 = threads::create_thread(&store, &ws_id).unwrap();
    let t4 = threads::create_thread(&store, &ws_id).unwrap();

    let gate = dir.path().join("release.flag");
    let started_dir = dir.path().join("started");
    fs::create_dir_all(&started_dir).unwrap();
    let make_script = |tag: &str| {
        let marker = started_dir.join(tag);
        fake_cmd(
            dir.path(),
            &format!("wait_{tag}.cmd"),
            &format!(
                "echo started>\"{}\"\r\n\
                 :loop\r\n\
                 if exist \"{}\" goto done\r\n\
                 ping -n 1 127.0.0.1 >nul\r\n\
                 goto loop\r\n\
                 :done\r\n\
                 echo {{\"type\":\"turn.completed\"}}",
                marker.display(),
                gate.display()
            ),
        )
    };

    let start_build = |tid: &str, prog: PathBuf| {
        let (emit, changed) = silent_emit();
        start_build_internal(
            StoreRef::Direct(store.clone()),
            agents.clone(),
            BuildRequest {
                thread_id: tid.into(),
                workspace_id: ws_id.clone(),
                parent_thread_id: None,
                parent_run_id: None,
                lane: Lane::Build,
                provider: Provider::Codex,
                model: None,
                text: "work".into(),
                prompt: "work".into(),
                context: vec![],
                continue_run_id: None,
                fixed_base_commit: None,
                helpers: false,
                program: prog,
                own_exe: PathBuf::new(),
                project_root: root.clone(),
                emit,
                on_thread_changed: changed,
            },
        )
    };

    let r1 = start_build(&t1.id, make_script("r1")).unwrap();
    // Second send in same thread refused immediately.
    assert!(start_build(&t1.id, make_script("dup")).is_err());

    // Second thread runs concurrently.
    let r2 = start_build(&t2.id, make_script("r2")).unwrap();
    wait_until(Duration::from_secs(10), || {
        started_dir.join("r1").exists() && started_dir.join("r2").exists()
    });

    // Third and fourth threads queue.
    let r3 = start_build(&t3.id, make_script("r3")).unwrap();
    let r4 = start_build(&t4.id, make_script("r4")).unwrap();
    assert_eq!(run_state(&store, &r3).0, "queued");
    assert_eq!(run_state(&store, &r4).0, "queued");
    assert!(!started_dir.join("r3").exists());
    assert!(!started_dir.join("r4").exists());

    // Cancel queued run r4 immediately before any slot frees.
    agents.cancel(Some(&store), &r4);
    assert!(!agents.is_active(&r4));
    assert_eq!(run_state(&store, &r4).0, "cancelled");

    // Release r1 and r2 -> r3 automatically starts and finishes; r4 never starts.
    fs::write(&gate, "go").unwrap();
    wait_until(Duration::from_secs(20), || {
        !agents.is_active(&r1) && !agents.is_active(&r2) && !agents.is_active(&r3)
    });
    assert!(started_dir.join("r3").exists());
    assert!(!started_dir.join("r4").exists());
    assert_eq!(run_state(&store, &r1).0, "done");
    assert_eq!(run_state(&store, &r2).0, "done");
    assert_eq!(run_state(&store, &r3).0, "done");
    assert_eq!(run_state(&store, &r4).0, "cancelled");
}

// ---------------------------------------------------------------------------
// Simultaneous approvals across two runs: answers never cross, persisted, expire
// ---------------------------------------------------------------------------

#[test]
fn two_runs_wait_for_approval_without_answers_crossing_and_persist_history() {
    let (_dir, store, _root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t1 = threads::create_thread(&store, &ws_id).unwrap();
    let t2 = threads::create_thread(&store, &ws_id).unwrap();

    for (rid, tid) in [("run-a", &t1.id), ("run-b", &t2.id)] {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs
                 (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
                 VALUES (?1, ?2, ?3, 'build', 'claude', 'x', 'x', 'running', 'open', '', '', 1)",
                params![rid, tid, ws_id],
            )
            .unwrap();
    }

    let (ev_a, emit_a, ch_a) = recording_emit();
    let (ev_b, emit_b, ch_b) = recording_emit();
    agents
        .reserve(
            ReserveArgs {
                run_id: "run-a".into(),
                thread_id: t1.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: None,
                emit: emit_a.clone(),
                on_thread_changed: ch_a,
            },
            6,
        )
        .unwrap();
    agents
        .reserve(
            ReserveArgs {
                run_id: "run-b".into(),
                thread_id: t2.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: None,
                emit: emit_b.clone(),
                on_thread_changed: ch_b,
            },
            6,
        )
        .unwrap();

    let (a1, s1, tid1, e1) = (agents.clone(), store.clone(), t1.id.clone(), emit_a.clone());
    let ask_a = std::thread::spawn(move || {
        a1.ask(
            Some(&s1),
            "run-a",
            &tid1,
            approval::Question {
                name: "Bash".into(),
                input: json!({ "command": "echo a" }),
            },
            &e1,
        )
    });
    let (a2, s2, tid2, e2) = (agents.clone(), store.clone(), t2.id.clone(), emit_b.clone());
    let ask_b = std::thread::spawn(move || {
        a2.ask(
            Some(&s2),
            "run-b",
            &tid2,
            approval::Question {
                name: "Bash".into(),
                input: json!({ "command": "echo b" }),
            },
            &e2,
        )
    });

    let find_req = |buf: &Arc<Mutex<Vec<Value>>>| -> Option<String> {
        buf.lock()
            .unwrap()
            .iter()
            .find(|e| e["kind"] == "approval")
            .and_then(|e| e["requestId"].as_str())
            .map(String::from)
    };
    wait_until(Duration::from_secs(5), || {
        find_req(&ev_a).is_some() && find_req(&ev_b).is_some()
    });
    let req_a = find_req(&ev_a).unwrap();
    let req_b = find_req(&ev_b).unwrap();

    // Crossed answers are refused.
    assert!(agents.respond(Some(&store), "run-a", &req_b, true).is_err());
    assert!(agents.respond(Some(&store), "run-b", &req_a, true).is_err());

    // Matching answers reach only their own run.
    agents.respond(Some(&store), "run-a", &req_a, true).unwrap();
    agents.respond(Some(&store), "run-b", &req_b, false).unwrap();
    assert!(ask_a.join().unwrap());
    assert!(!ask_b.join().unwrap());

    // Verify stored in approvals table and emitted `answered`.
    let opened_a = threads::open_thread(&store, &agents, &ws_id, &t1.id).unwrap();
    assert_eq!(opened_a.runs[0].approvals.len(), 1);
    assert_eq!(
        opened_a.runs[0].approvals[0].answer.as_deref(),
        Some("allowed")
    );
    let opened_b = threads::open_thread(&store, &agents, &ws_id, &t2.id).unwrap();
    assert_eq!(
        opened_b.runs[0].approvals[0].answer.as_deref(),
        Some("refused")
    );
    assert!(ev_a
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["kind"] == "answered" && e["answer"] == "allowed" && e["threadId"] == t1.id));
    assert!(ev_b
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["kind"] == "answered" && e["answer"] == "refused" && e["threadId"] == t2.id));

    agents.complete_run("run-a");
    agents.complete_run("run-b");
}

// ---------------------------------------------------------------------------
// Delegation: include_my_changes, take_changes, helper cannot delegate, cancel
// ---------------------------------------------------------------------------

#[cfg(windows)]
#[test]
fn delegation_include_my_changes_take_changes_and_helper_cannot_delegate() {
    let (dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let lead_thread = threads::create_thread(&store, &ws_id).unwrap();

    let lead_env = dir.path().join("lead_env.txt");
    let helper_env = dir.path().join("helper_env.txt");
    let lead_ready = dir.path().join("lead_ready.flag");
    let lead_finish = dir.path().join("lead_finish.flag");
    let helper_finish = dir.path().join("helper_finish.flag");

    // One fake CLI handles both the lead (NAGI_APPROVAL_HELPERS=1) and its helper (=0).
    let cli = fake_cmd(
        dir.path(),
        "lead_and_helper.cmd",
        &format!(
            "setlocal\r\n\
             if \"%NAGI_APPROVAL_HELPERS%\"==\"1\" goto lead\r\n\
             >\"{helper_env}\" echo %NAGI_APPROVAL_ADDRESS%\r\n\
             >>\"{helper_env}\" echo %NAGI_APPROVAL_TOKEN%\r\n\
             >>\"{helper_env}\" echo HELPERS=%NAGI_APPROVAL_HELPERS%\r\n\
             >>\"{helper_env}\" echo %CD%\r\n\
             >helper.txt echo helper-work\r\n\
             :hwait\r\n\
             if exist \"{helper_finish}\" goto hdone\r\n\
             ping -n 1 127.0.0.1 >nul\r\n\
             goto hwait\r\n\
             :hdone\r\n\
             echo {{\"type\":\"stream_event\",\"event\":{{\"type\":\"content_block_delta\",\"delta\":{{\"type\":\"text_delta\",\"text\":\"Created helper.txt\"}}}}}}\r\n\
             echo {{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"done\"}}\r\n\
             exit /b 0\r\n\
             :lead\r\n\
             >\"{lead_env}\" echo %NAGI_APPROVAL_ADDRESS%\r\n\
             >>\"{lead_env}\" echo %NAGI_APPROVAL_TOKEN%\r\n\
             >>\"{lead_env}\" echo %CD%\r\n\
             >lead.txt echo lead-work\r\n\
             >\"{lead_ready}\" echo ready\r\n\
             :lwait\r\n\
             if exist \"{lead_finish}\" goto ldone\r\n\
             ping -n 1 127.0.0.1 >nul\r\n\
             goto lwait\r\n\
             :ldone\r\n\
             echo {{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"done\"}}",
            helper_env = helper_env.display(),
            helper_finish = helper_finish.display(),
            lead_env = lead_env.display(),
            lead_ready = lead_ready.display(),
            lead_finish = lead_finish.display(),
        ),
    );

    let (emit, changed) = silent_emit();
    let lead_run = start_build_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        BuildRequest {
            thread_id: lead_thread.id.clone(),
            workspace_id: ws_id.clone(),
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Claude,
            model: None,
            text: "Build with helper".into(),
            prompt: "Build with helper".into(),
            context: vec![],
            continue_run_id: None,
            fixed_base_commit: None,
            helpers: true,
            program: cli,
            own_exe: PathBuf::from("nagi.exe"),
            project_root: root.clone(),
            emit,
            on_thread_changed: changed,
        },
    )
    .unwrap();

    wait_until(Duration::from_secs(15), || lead_ready.exists());
    let llines: Vec<String> = fs::read_to_string(&lead_env)
        .unwrap()
        .lines()
        .map(|s| s.trim().to_string())
        .collect();
    let (lead_addr, lead_tok, lead_cwd) = (&llines[0], &llines[1], PathBuf::from(&llines[2]));

    // Lead delegates with include_my_changes = true.
    let del_reply = approval::relay_helper(
        lead_addr,
        lead_tok,
        "delegate",
        &json!({ "title": "Add helper file", "task": "Add helper.txt", "include_my_changes": true }),
    )
    .unwrap();
    let task_id = serde_json::from_str::<Value>(&del_reply).unwrap()["task_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Wait until helper writes its env so we can test its listener directly while active.
    wait_until(Duration::from_secs(15), || {
        helper_env.exists() && fs::read_to_string(&helper_env).unwrap_or_default().lines().count() >= 4
    });
    let hlines: Vec<String> = fs::read_to_string(&helper_env)
        .unwrap()
        .lines()
        .map(|s| s.trim().to_string())
        .collect();
    let (h_addr, h_tok, h_helpers_flag, h_cwd) =
        (&hlines[0], &hlines[1], &hlines[2], PathBuf::from(&hlines[3]));

    // Helper sees lead.txt already in its copy because of include_my_changes!
    assert_eq!(fs::read_to_string(h_cwd.join("lead.txt")).unwrap().trim(), "lead-work");
    // Helper bridge flag is 0 AND helper's listener refuses all three helper tools even with its valid token!
    assert_eq!(h_helpers_flag, "HELPERS=0");
    for (kind, payload) in [
        ("delegate", json!({ "title": "sneaky", "task": "nested" })),
        ("wait_for_helpers", json!({ "task_ids": [] })),
        ("take_changes", json!({ "task_id": &task_id })),
    ] {
        assert!(
            approval::relay_helper(h_addr, h_tok, kind, &payload).is_err(),
            "helper must not be allowed to call {kind}"
        );
    }

    // Let helper finish, then wait_for_helpers from the lead.
    fs::write(&helper_finish, "go").unwrap();
    let wait_reply = approval::relay_helper(
        lead_addr,
        lead_tok,
        "wait_for_helpers",
        &json!({ "task_ids": [&task_id] }),
    )
    .unwrap();
    let waited: Value = serde_json::from_str(&wait_reply).unwrap();
    assert_eq!(waited[0]["state"], "done");
    assert_eq!(waited[0]["report"], "Created helper.txt");
    // Helper's diff ONLY has helper.txt, NOT lead.txt!
    let hfiles = waited[0]["files"].as_array().unwrap();
    assert_eq!(hfiles.len(), 1);
    assert_eq!(hfiles[0]["path"], "helper.txt");
    assert!(!waited[0]["diff"].as_str().unwrap().contains("lead.txt"));

    // Helper's context attachment records "Changes from the lead".
    let opened = threads::open_thread(&store, &agents, &ws_id, &lead_thread.id).unwrap();
    assert_eq!(opened.helpers.len(), 1);
    assert!(opened.helpers[0].runs[0].context.iter().any(|c| matches!(
        c,
        ContextAttachment::File { title, content, .. } if title == "Changes from the lead" && content.contains("lead-work")
    )));

    // Lead takes helper's changes -> lands in lead's copy ONLY, NOT in user's project yet!
    approval::relay_helper(lead_addr, lead_tok, "take_changes", &json!({ "task_id": &task_id }))
        .unwrap();
    assert_eq!(
        fs::read_to_string(lead_cwd.join("helper.txt")).unwrap().trim(),
        "helper-work"
    );
    assert!(!root.join("helper.txt").exists());
    assert!(!root.join("lead.txt").exists());
    assert_eq!(run_state(&store, &task_id).2, "merged");

    // Finish lead and accept both files into the project.
    fs::write(&lead_finish, "go").unwrap();
    wait_until(Duration::from_secs(15), || !agents.is_active(&lead_run));
    let prop = proposal_internal(&store, &agents, &lead_run).unwrap();
    let mut paths: Vec<String> = prop.files.iter().map(|f| f.path.clone()).collect();
    paths.sort();
    assert_eq!(paths, vec!["helper.txt", "lead.txt"]);
    accept_internal(&store, &agents, &lead_run, &paths).unwrap();
    assert_eq!(fs::read_to_string(root.join("helper.txt")).unwrap().trim(), "helper-work");
    assert_eq!(fs::read_to_string(root.join("lead.txt")).unwrap().trim(), "lead-work");
}

#[cfg(windows)]
#[test]
fn cancelling_one_helper_lets_others_continue_and_cancelling_lead_stops_all() {
    let (dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let lead_thread = threads::create_thread(&store, &ws_id).unwrap();
    let lead_env = dir.path().join("lead_env.txt");
    let lead_ready = dir.path().join("lead_ready.flag");
    let h2_go = dir.path().join("h2_go.flag");

    let cli = fake_cmd(
        dir.path(),
        "cancel_helpers.cmd",
        &format!(
            "setlocal\r\n\
             if \"%NAGI_APPROVAL_HELPERS%\"==\"1\" goto lead\r\n\
             :hloop\r\n\
             if exist \"{h2_go}\" goto hdone\r\n\
             ping -n 1 127.0.0.1 >nul\r\n\
             goto hloop\r\n\
             :hdone\r\n\
             echo {{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"done\"}}\r\n\
             exit /b 0\r\n\
             :lead\r\n\
             >\"{lead_env}\" echo %NAGI_APPROVAL_ADDRESS%\r\n\
             >>\"{lead_env}\" echo %NAGI_APPROVAL_TOKEN%\r\n\
             >\"{lead_ready}\" echo ready\r\n\
             ping -n 60 127.0.0.1 >nul",
            h2_go = h2_go.display(),
            lead_env = lead_env.display(),
            lead_ready = lead_ready.display(),
        ),
    );

    let (emit, changed) = silent_emit();
    let lead_run = start_build_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        BuildRequest {
            thread_id: lead_thread.id.clone(),
            workspace_id: ws_id.clone(),
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Claude,
            model: None,
            text: "lead".into(),
            prompt: "lead".into(),
            context: vec![],
            continue_run_id: None,
            fixed_base_commit: None,
            helpers: true,
            program: cli,
            own_exe: PathBuf::from("nagi.exe"),
            project_root: root,
            emit,
            on_thread_changed: changed,
        },
    )
    .unwrap();
    wait_until(Duration::from_secs(15), || lead_ready.exists());
    let llines: Vec<String> = fs::read_to_string(&lead_env)
        .unwrap()
        .lines()
        .map(|s| s.trim().to_string())
        .collect();
    let (addr, tok) = (&llines[0], &llines[1]);

    let spawn_h = |title: &str| {
        let r = approval::relay_helper(
            addr,
            tok,
            "delegate",
            &json!({ "title": title, "task": title }),
        )
        .unwrap();
        serde_json::from_str::<Value>(&r).unwrap()["task_id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let h1 = spawn_h("helper-1");
    let h2 = spawn_h("helper-2");
    let h3 = spawn_h("helper-3"); // queued (helper lane limit = 2)
    let h4 = spawn_h("helper-4"); // queued

    // Cancel helper 1 only -> helper 1 stops, helper 2 stays active, helper 3 promotes, lead stays active!
    agents.cancel(Some(&store), &h1);
    wait_until(Duration::from_secs(15), || !agents.is_active(&h1));
    assert_eq!(run_state(&store, &h1).0, "cancelled");
    assert!(agents.is_active(&lead_run));
    assert!(agents.is_active(&h2));
    assert!(agents.is_active(&h3));
    assert_eq!(run_state(&store, &h4).0, "queued");

    // Cancel lead -> stops lead, active helpers (h2, h3), AND queued helper (h4)!
    agents.cancel(Some(&store), &lead_run);
    wait_until(Duration::from_secs(20), || {
        !agents.is_active(&lead_run)
            && !agents.is_active(&h2)
            && !agents.is_active(&h3)
            && !agents.is_active(&h4)
    });
    assert_eq!(run_state(&store, &lead_run).0, "cancelled");
    assert_eq!(run_state(&store, &h2).0, "cancelled");
    assert_eq!(run_state(&store, &h3).0, "cancelled");
    assert_eq!(run_state(&store, &h4).0, "cancelled");
}

// ---------------------------------------------------------------------------
// Reviewing: fit ("clean", "changed", "conflict"), alsoIn, index/stash untouched, continueRunId
// ---------------------------------------------------------------------------

#[test]
fn proposal_reports_changed_conflict_also_in_and_accept_preserves_index_stash_and_edits() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t1 = threads::create_thread(&store, &ws_id).unwrap();
    let t2 = threads::create_thread(&store, &ws_id).unwrap();

    // Put a staged file and a stash in the repo so we can verify neither changes!
    fs::write(root.join("staged.txt"), "staged-content\n").unwrap();
    git_cmd(&root, &["add", "staged.txt"]);
    fs::write(root.join("temp_stash.txt"), "stashed\n").unwrap();
    git_cmd(&root, &["stash", "push", "-q", "-u", "-m", "keep-me", "--", "temp_stash.txt"]);
    fs::write(root.join("untouched_edit.txt"), "user-local\n").unwrap();

    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb1 = git::create_sandbox(&root, &runs_dir.join("r1")).unwrap();
    let sb2 = git::create_sandbox(&root, &runs_dir.join("r2")).unwrap();

    // r1 edits line1 of a.txt and line1 of b.txt and creates new.txt.
    fs::write(
        sb1.root.join("a.txt"),
        "AGENT1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n",
    )
    .unwrap();
    fs::write(sb1.root.join("b.txt"), "AGENT_ONE\ntwo\nthree\n").unwrap();
    fs::write(sb1.root.join("new.txt"), "brand new\n").unwrap();

    // r2 also edits a.txt (for `alsoIn`).
    fs::write(
        sb2.root.join("a.txt"),
        "OTHER\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n",
    )
    .unwrap();

    for (rid, tid, sb) in [("r1", &t1.id, &sb1), ("r2", &t2.id, &sb2)] {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs
                 (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
                 VALUES (?1, ?2, ?3, 'build', 'claude', 'x', 'x', 'done', 'open', ?4, ?5, 1)",
                params![rid, tid, ws_id, sb.root.to_string_lossy(), sb.base],
            )
            .unwrap();
    }

    // In the project:
    // - a.txt edited far away (line8) -> patch still applies, so fit == "changed"
    // - b.txt edited on the same line (line1) -> patch conflicts, so fit == "conflict"
    // - new.txt does not exist -> fit == "clean"
    fs::write(
        root.join("a.txt"),
        "line1\nline2\nline3\nline4\nline5\nline6\nline7\nUSER8\n",
    )
    .unwrap();
    fs::write(root.join("b.txt"), "USER_ONE\ntwo\nthree\n").unwrap();

    let index_before = fs::read(root.join(".git/index")).unwrap();
    let stash_before = git_cmd(&root, &["stash", "list"]);

    let prop = proposal_internal(&store, &agents, "r1").unwrap();
    let by_path: HashMap<_, _> = prop.files.iter().map(|f| (f.path.as_str(), f)).collect();
    assert_eq!(by_path["a.txt"].fit, "changed");
    assert_eq!(by_path["a.txt"].also_in, vec!["r2"]);
    assert_eq!(by_path["b.txt"].fit, "conflict");
    assert_eq!(by_path["new.txt"].fit, "clean");
    assert!(by_path["new.txt"].also_in.is_empty());

    // Proposal never wrote to index or stash!
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index_before);
    assert_eq!(git_cmd(&root, &["stash", "list"]), stash_before);

    // Accepting a.txt + new.txt (leaving out conflicting b.txt) succeeds, records accepted_paths,
    // preserves user's line8 edit in a.txt, staged.txt, untouched_edit.txt, index bytes and stash!
    let status_before_accept = String::from_utf8_lossy(&git_cmd(&root, &["status", "--porcelain=v2"])).into_owned();
    assert!(status_before_accept.contains("staged.txt"));

    accept_internal(&store, &agents, "r1", &["a.txt".into(), "new.txt".into()]).unwrap();
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index_before);
    assert_eq!(git_cmd(&root, &["stash", "list"]), stash_before);
    assert_eq!(
        fs::read_to_string(root.join("a.txt")).unwrap(),
        "AGENT1\nline2\nline3\nline4\nline5\nline6\nline7\nUSER8\n"
    );
    assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap(), "brand new\n");
    assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "USER_ONE\ntwo\nthree\n");
    assert_eq!(fs::read_to_string(root.join("untouched_edit.txt")).unwrap(), "user-local\n");
    let status_after = String::from_utf8_lossy(&git_cmd(&root, &["status", "--porcelain=v2"])).into_owned();
    assert!(status_after.contains("1 A. N...")); // staged.txt still staged cleanly

    let opened = threads::open_thread(&store, &agents, &ws_id, &t1.id).unwrap();
    assert_eq!(opened.runs[0].review, "accepted");
    assert_eq!(opened.runs[0].accepted_paths, vec!["a.txt", "new.txt"]);
}

#[cfg(windows)]
#[test]
fn continue_run_id_takes_over_worktree_and_restores_on_spawn_failure() {
    let (dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t1 = threads::create_thread(&store, &ws_id).unwrap();
    let t2 = threads::create_thread(&store, &ws_id).unwrap();

    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb = git::create_sandbox(&root, &runs_dir.join("orig")).unwrap();
    fs::write(sb.root.join("first.txt"), "one\n").unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs
             (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('orig', ?1, ?2, 'build', 'codex', 'first', 'first', 'done', 'open', ?3, ?4, 1)",
            params![t1.id, ws_id, sb.root.to_string_lossy(), sb.base],
        )
        .unwrap();

    let (emit, changed) = silent_emit();
    // Different thread refused.
    assert!(start_build_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        BuildRequest {
            thread_id: t2.id,
            workspace_id: ws_id.clone(),
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Codex,
            model: None,
            text: "second".into(),
            prompt: "second".into(),
            context: vec![],
            continue_run_id: Some("orig".into()),
            fixed_base_commit: None,
            helpers: false,
            program: dir.path().join("missing.exe"),
            own_exe: PathBuf::new(),
            project_root: root.clone(),
            emit: emit.clone(),
            on_thread_changed: changed.clone(),
        },
    )
    .is_err());

    // Spawn failure gives review back to `orig`.
    let failed_cont = start_build_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        BuildRequest {
            thread_id: t1.id.clone(),
            workspace_id: ws_id.clone(),
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Codex,
            model: None,
            text: "second".into(),
            prompt: "second".into(),
            context: vec![],
            continue_run_id: Some("orig".into()),
            fixed_base_commit: None,
            helpers: false,
            program: dir.path().join("missing.exe"),
            own_exe: PathBuf::new(),
            project_root: root.clone(),
            emit: emit.clone(),
            on_thread_changed: changed.clone(),
        },
    )
    .unwrap();
    wait_until(Duration::from_secs(10), || !agents.is_active(&failed_cont));
    assert_eq!(run_state(&store, &failed_cont).0, "failed");
    assert_eq!(run_state(&store, "orig").2, "open");

    // Successful continuation takes over worktree and marks `orig` as `continued`.
    let cli = fake_cmd(
        dir.path(),
        "cont.cmd",
        "echo two>second.txt\r\necho {\"type\":\"turn.completed\"}",
    );
    let ok_cont = start_build_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        BuildRequest {
            thread_id: t1.id.clone(),
            workspace_id: ws_id,
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Codex,
            model: None,
            text: "second".into(),
            prompt: "second".into(),
            context: vec![],
            continue_run_id: Some("orig".into()),
            fixed_base_commit: None,
            helpers: false,
            program: cli,
            own_exe: PathBuf::new(),
            project_root: root,
            emit,
            on_thread_changed: changed,
        },
    )
    .unwrap();
    wait_until(Duration::from_secs(15), || !agents.is_active(&ok_cont));
    assert_eq!(run_state(&store, "orig").2, "continued");
    assert_eq!(run_state(&store, &ok_cont).2, "open");
    let prop = proposal_internal(&store, &agents, &ok_cont).unwrap();
    let mut paths: Vec<String> = prop.files.into_iter().map(|f| f.path).collect();
    paths.sort();
    assert_eq!(paths, vec!["first.txt", "second.txt"]);
}

// ---------------------------------------------------------------------------
// Restart recovery, forget, thread_delete guards, PATH safety, version probe
// ---------------------------------------------------------------------------

#[test]
fn restart_marks_active_and_queued_interrupted_expires_approvals_and_keeps_open_reviews() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("nagi.db")).unwrap();
    let runs_dir = dir.path().join("runs");
    let ask_dir = dir.path().join("ask").join("old");
    fs::create_dir_all(runs_dir.join("copy1")).unwrap();
    fs::write(runs_dir.join("copy1.mcp.json"), "{}").unwrap();
    fs::create_dir_all(&ask_dir).unwrap();

    store
        .conn()
        .execute_batch(
            "INSERT INTO workspaces VALUES ('w','W','C:\\\\w',1,1,1);
             INSERT INTO threads VALUES ('t','w','Conv',0,NULL,NULL,'{}',1,1);
             INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
               VALUES ('r1','t','w','build','claude','p','p','waiting','open','copy1','b',1);
             INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
               VALUES ('r2','t','w','build','claude','p','p','queued','none','','',2);
             INSERT INTO approvals VALUES ('ap1','r1','Bash','ls',1,NULL,NULL);",
        )
        .unwrap();

    recover(&store).unwrap();
    assert_eq!(
        run_state(&store, "r1"),
        (
            "interrupted".into(),
            Some("Nagi closed while this was running.".into()),
            "open".into()
        )
    );
    assert_eq!(
        run_state(&store, "r2"),
        (
            "interrupted".into(),
            Some("Nagi closed while this was running.".into()),
            "none".into()
        )
    );
    let opened = threads::open_thread(&store, &Agents::default(), "w", "t").unwrap();
    assert_eq!(
        opened.runs[0].approvals[0].answer.as_deref(),
        Some("expired")
    );
    assert!(runs_dir.join("copy1").exists());
    assert!(!runs_dir.join("copy1.mcp.json").exists());
    assert!(!dir.path().join("ask").exists());
}

#[test]
fn thread_delete_refuses_open_reviews_in_thread_or_helpers() {
    let store = Store::in_memory().unwrap();
    let agents = Agents::default();
    store
        .conn()
        .execute("INSERT INTO workspaces VALUES ('w','W','C:\\\\w',1,1,1)", [])
        .unwrap();
    let parent = threads::create_thread(&store, "w").unwrap();
    let helper = threads::create_helper_thread(&store, "w", &parent.id, None, "Sub").unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('hr','?1','w','build','claude','x','x','done','open','sb','b',1)".replace("'?1'", "?1").as_str(),
            [&helper.id],
        )
        .unwrap();
    assert!(threads::delete_thread(&store, &agents, &parent.id).is_err());

    store
        .conn()
        .execute("UPDATE agent_runs SET review = 'rejected' WHERE id = 'hr'", [])
        .unwrap();
    threads::delete_thread(&store, &agents, &parent.id).unwrap();
    assert!(threads::open_thread(&store, &agents, "w", &parent.id).is_err());
}

#[test]
fn forgetting_a_project_whose_folder_is_gone_removes_only_nagis_copies() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("nagi.db")).unwrap();
    let copy = dir.path().join("runs").join("a");
    let elsewhere = dir.path().join("elsewhere");
    fs::create_dir_all(&copy).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO workspaces (id, name, path, created_at, last_opened_at) VALUES ('w','W',?1,1,1)",
            [dir.path().join("moved").to_string_lossy()],
        )
        .unwrap();
    let t = threads::create_thread(&store, "w").unwrap();
    for (id, at) in [("a", &copy), ("b", &elsewhere)] {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
                 VALUES (?1,?2,'w','build','claude','p','p','done','open',?3,'b',1)",
                params![id, t.id, at.to_string_lossy()],
            )
            .unwrap();
    }
    forget(&store, &Agents::default(), "w").unwrap();
    assert!(!copy.exists());
    assert!(elsewhere.exists());
}

#[test]
fn programs_are_not_taken_from_relative_path_entries() {
    let dir = tempfile::tempdir().unwrap();
    let file = if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    };
    fs::write(dir.path().join(file), "").unwrap();
    assert!(find_program("claude", Some(dir.path().into())).is_some());
    assert!(find_program("claude", Some(".".into())).is_none());
    assert!(find_program("claude", None).is_none());
}

#[cfg(windows)]
#[test]
fn version_probe_returns_trimmed_output_and_kills_hanging_cli() {
    let dir = tempfile::tempdir().unwrap();
    let ok = fake_cmd(dir.path(), "ok.cmd", "echo 1.2.3");
    assert_eq!(probe_version(&ok, Duration::from_secs(5)), Ok("1.2.3".into()));
    let hang = fake_cmd(dir.path(), "hang.cmd", "ping -n 60 127.0.0.1 >nul");
    let started = Instant::now();
    assert_eq!(
        probe_version(&hang, Duration::from_millis(300)),
        Err(ProbeError::TimedOut)
    );
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn helper_diff_truncates_at_60000_chars_and_accept_respects_helpers() {
    let big = "é".repeat(65_000);
    let clipped = delegate::clip_helper_diff(&big);
    assert!(clipped.contains("truncated at 60,000 characters"));
    assert!(clipped.starts_with(&"é".repeat(100)));

    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let parent = threads::create_thread(&store, &ws_id).unwrap();
    let helper = threads::create_helper_thread(&store, &ws_id, &parent.id, Some("lead1"), "H").unwrap();

    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let lead_sb = git::create_sandbox(&root, &runs_dir.join("lead1")).unwrap();
    let helper_sb = git::create_sandbox(&root, &runs_dir.join("help1")).unwrap();
    fs::write(lead_sb.root.join("lead_only.txt"), "lead\n").unwrap();
    fs::write(helper_sb.root.join("helper_only.txt"), "helper\n").unwrap();

    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('lead1', ?1, ?2, 'build', 'claude', 'l', 'l', 'done', 'open', ?3, ?4, 1)",
            params![parent.id, ws_id, lead_sb.root.to_string_lossy(), lead_sb.base],
        )
        .unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, parent_run_id, state, review, sandbox, base, started_at)
             VALUES ('help1', ?1, ?2, 'build', 'claude', 'h', 'h', 'lead1', 'running', 'open', ?3, ?4, 2)",
            params![helper.id, ws_id, helper_sb.root.to_string_lossy(), helper_sb.base],
        )
        .unwrap();

    // Lead starts, spawns helper, lead finishes while helper is still active -> accepting lead is refused.
    let (emit, changed) = silent_emit();
    agents
        .reserve(
            ReserveArgs {
                run_id: "lead1".into(),
                thread_id: parent.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: Some(lead_sb.clone()),
                emit: emit.clone(),
                on_thread_changed: changed.clone(),
            },
            6,
        )
        .unwrap();
    agents
        .reserve(
            ReserveArgs {
                run_id: "help1".into(),
                thread_id: helper.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: Some("lead1".into()),
                parent_thread_id: Some(parent.id.clone()),
                lane: Lane::Helper,
                continued_from: None,
                sandbox: Some(helper_sb.clone()),
                emit,
                on_thread_changed: changed,
            },
            6,
        )
        .unwrap();
    agents.complete_run("lead1");
    assert!(accept_internal(&store, &agents, "lead1", &["lead_only.txt".into()]).is_err());

    // Once helper finishes, accepting lead succeeds and does NOT touch helper's own open review!
    agents.complete_run("help1");
    store
        .conn()
        .execute("UPDATE agent_runs SET state = 'done' WHERE id = 'help1'", [])
        .unwrap();
    accept_internal(&store, &agents, "lead1", &["lead_only.txt".into()]).unwrap();
    assert_eq!(run_state(&store, "lead1").2, "accepted");
    assert_eq!(run_state(&store, "help1").2, "open");
    assert!(helper_sb.root.exists());
    // Clean up helper sandbox.
    reject_internal(&store, &agents, "help1").unwrap();
    assert_eq!(run_state(&store, "help1").2, "rejected");
}

#[test]
fn max_helpers_per_lead_is_enforced_and_multiple_questions_in_one_run_work() {
    let (_dir, store, _root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let lead_t = threads::create_thread(&store, &ws_id).unwrap();
    let (events, emit, changed) = recording_emit();
    agents
        .reserve(
            ReserveArgs {
                run_id: "lead".into(),
                thread_id: lead_t.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: None,
                emit: emit.clone(),
                on_thread_changed: changed.clone(),
            },
            delegate::MAX_HELPERS_PER_LEAD,
        )
        .unwrap();

    // 6 helpers allowed, 7th refused!
    for i in 0..delegate::MAX_HELPERS_PER_LEAD {
        let ht = threads::create_helper_thread(&store, &ws_id, &lead_t.id, Some("lead"), "h").unwrap();
        agents
            .reserve(
                ReserveArgs {
                    run_id: format!("h-{i}"),
                    thread_id: ht.id,
                    workspace_id: ws_id.clone(),
                    parent_run_id: Some("lead".into()),
                    parent_thread_id: Some(lead_t.id.clone()),
                    lane: Lane::Helper,
                    continued_from: None,
                    sandbox: None,
                    emit: emit.clone(),
                    on_thread_changed: changed.clone(),
                },
                delegate::MAX_HELPERS_PER_LEAD,
            )
            .unwrap();
    }
    let extra = threads::create_helper_thread(&store, &ws_id, &lead_t.id, Some("lead"), "h7").unwrap();
    assert!(agents
        .reserve(
            ReserveArgs {
                run_id: "h-6".into(),
                thread_id: extra.id,
                workspace_id: ws_id.clone(),
                parent_run_id: Some("lead".into()),
                parent_thread_id: Some(lead_t.id.clone()),
                lane: Lane::Helper,
                continued_from: None,
                sandbox: None,
                emit: emit.clone(),
                on_thread_changed: changed,
            },
            delegate::MAX_HELPERS_PER_LEAD,
        )
        .is_err());

    // Two simultaneous questions in one run stay waiting until both are answered.
    let (a1, tid1, e1) = (agents.clone(), lead_t.id.clone(), emit.clone());
    let q1 = std::thread::spawn(move || {
        a1.ask(
            None,
            "lead",
            &tid1,
            approval::Question {
                name: "Bash".into(),
                input: json!({ "command": "one" }),
            },
            &e1,
        )
    });
    let (a2, tid2, e2) = (agents.clone(), lead_t.id.clone(), emit.clone());
    let q2 = std::thread::spawn(move || {
        a2.ask(
            None,
            "lead",
            &tid2,
            approval::Question {
                name: "Bash".into(),
                input: json!({ "command": "two" }),
            },
            &e2,
        )
    });
    wait_until(Duration::from_secs(5), || {
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["kind"] == "approval")
            .count()
            == 2
    });
    let req_for = |detail: &str| -> String {
        events
            .lock()
            .unwrap()
            .iter()
            .find(|e| e["kind"] == "approval" && e["detail"] == detail)
            .unwrap()["requestId"]
            .as_str()
            .unwrap()
            .into()
    };
    let req_one = req_for("one");
    let req_two = req_for("two");
    agents.respond(None, "lead", &req_one, true).unwrap();
    // Still waiting for the second question!
    assert_eq!(agents.live_snapshot()["lead"].state, "waiting");
    agents.respond(None, "lead", &req_two, false).unwrap();
    assert!(q1.join().unwrap());
    assert!(!q2.join().unwrap());
    assert_eq!(agents.live_snapshot()["lead"].state, "running");

    agents.cancel(None, "lead");
    agents.complete_run("lead");
}

// ---------------------------------------------------------------------------
// Regression tests for concurrency, recovery, delegation, trust and ask safety
// ---------------------------------------------------------------------------

#[test]
fn restart_hands_back_queued_continuation_to_earlier_run() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t = threads::create_thread(&store, &ws_id).unwrap();
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb = git::create_sandbox(&root, &runs_dir.join("orig")).unwrap();
    fs::write(sb.root.join("keep.txt"), "keep\n").unwrap();
    let orphan = runs_dir.join("orphaned_dir");
    fs::create_dir_all(&orphan).unwrap();

    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('orig', ?1, ?2, 'build', 'claude', 'a', 'a', 'done', 'continued', ?3, ?4, 1)",
            params![t.id, ws_id, sb.root.to_string_lossy(), sb.base],
        )
        .unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at, continued_from)
             VALUES ('queued-cont', ?1, ?2, 'build', 'claude', 'b', 'b', 'queued', 'none', ?3, ?4, 2, 'orig')",
            params![t.id, ws_id, sb.root.to_string_lossy(), sb.base],
        )
        .unwrap();

    recover(&store).unwrap();
    assert_eq!(run_state(&store, "orig").2, "open");
    assert_eq!(run_state(&store, "queued-cont").0, "interrupted");
    assert_eq!(run_state(&store, "queued-cont").2, "none");
    let cleared_sb: String = store
        .conn()
        .query_row("SELECT sandbox FROM agent_runs WHERE id = 'queued-cont'", [], |r| r.get(0))
        .unwrap();
    assert!(cleared_sb.is_empty());
    // Orphaned directory cleaned up, while `orig`'s restored open worktree survived!
    assert!(!orphan.exists());
    assert!(sb.root.exists());
    let prop = proposal_internal(&store, &agents, "orig").unwrap();
    assert_eq!(prop.files.len(), 1);
    assert_eq!(prop.files[0].path, "keep.txt");
}

#[test]
fn two_take_changes_calls_at_once_are_serialized_without_losing_work() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let lead_t = threads::create_thread(&store, &ws_id).unwrap();
    let h1_t = threads::create_helper_thread(&store, &ws_id, &lead_t.id, Some("lead"), "H1").unwrap();
    let h2_t = threads::create_helper_thread(&store, &ws_id, &lead_t.id, Some("lead"), "H2").unwrap();

    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let lead_sb = git::create_sandbox(&root, &runs_dir.join("lead")).unwrap();
    let h1_sb = git::create_sandbox_from_commit(&root, &runs_dir.join("h1"), &lead_sb.base).unwrap();
    let h2_sb = git::create_sandbox_from_commit(&root, &runs_dir.join("h2"), &lead_sb.base).unwrap();

    // h1 edits line1 of a.txt, h2 edits line8 of a.txt (non-overlapping edits to the SAME file!).
    fs::write(
        h1_sb.root.join("a.txt"),
        "H1_LINE1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n",
    )
    .unwrap();
    fs::write(
        h2_sb.root.join("a.txt"),
        "line1\nline2\nline3\nline4\nline5\nline6\nline7\nH2_LINE8\n",
    )
    .unwrap();

    for (rid, tid, parent, sb) in [
        ("lead", &lead_t.id, None, &lead_sb),
        ("h1", &h1_t.id, Some("lead"), &h1_sb),
        ("h2", &h2_t.id, Some("lead"), &h2_sb),
    ] {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, parent_run_id, state, review, sandbox, base, started_at)
                 VALUES (?1, ?2, ?3, 'build', 'claude', 't', 't', ?4, 'done', 'open', ?5, ?6, 1)",
                params![rid, tid, ws_id, parent, sb.root.to_string_lossy(), sb.base],
            )
            .unwrap();
    }

    let (emit, changed) = silent_emit();
    agents
        .reserve(
            ReserveArgs {
                run_id: "lead".into(),
                thread_id: lead_t.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: Some(lead_sb.clone()),
                emit: emit.clone(),
                on_thread_changed: changed.clone(),
            },
            6,
        )
        .unwrap();

    let handler = delegate::make_helper_handler(delegate::LeadContext {
        store: StoreRef::Direct(store.clone()),
        agents: agents.clone(),
        lead_run_id: "lead".into(),
        lead_thread_id: lead_t.id,
        workspace_id: ws_id,
        project_root: root.clone(),
        provider: Provider::Claude,
        model: None,
        program: PathBuf::new(),
        own_exe: PathBuf::new(),
        emit,
        on_thread_changed: changed,
    });

    // Fire both take_changes calls at the same instant, plus a duplicate of h1.
    let (h_a, h_b, h_dup) = (handler.clone(), handler.clone(), handler.clone());
    let t_a = std::thread::spawn(move || {
        h_a(approval::HelperCall::TakeChanges {
            task_id: "h1".into(),
        })
    });
    let t_b = std::thread::spawn(move || {
        h_b(approval::HelperCall::TakeChanges {
            task_id: "h2".into(),
        })
    });
    let t_dup = std::thread::spawn(move || {
        h_dup(approval::HelperCall::TakeChanges {
            task_id: "h1".into(),
        })
    });
    let res_a = t_a.join().unwrap();
    let res_b = t_b.join().unwrap();
    let res_dup = t_dup.join().unwrap();

    assert!(res_b.is_ok(), "h2 take_changes failed: {res_b:?}");
    // Exactly one of h1 / dup succeeded and the other saw "already handled".
    assert_ne!(res_a.is_ok(), res_dup.is_ok(), "res_a={res_a:?} res_dup={res_dup:?}");
    let dup_err = res_a.err().or(res_dup.err()).unwrap();
    assert!(dup_err.contains("already handled"), "got {dup_err}");

    // BOTH edits landed in the lead's copy (neither overwrote the other)!
    assert_eq!(
        fs::read_to_string(lead_sb.root.join("a.txt")).unwrap(),
        "H1_LINE1\nline2\nline3\nline4\nline5\nline6\nline7\nH2_LINE8\n"
    );
    assert_eq!(run_state(&store, "h1").2, "merged");
    assert_eq!(run_state(&store, "h2").2, "merged");

    agents.complete_run("lead");
    let _ = git::discard(&root, &lead_sb);
}

#[test]
fn accept_reject_and_continue_are_serialized() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t = threads::create_thread(&store, &ws_id).unwrap();
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb = git::create_sandbox(&root, &runs_dir.join("r1")).unwrap();
    fs::write(sb.root.join("race.txt"), "winner\n").unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('r1', ?1, ?2, 'build', 'claude', 'x', 'x', 'done', 'open', ?3, ?4, 1)",
            params![t.id, ws_id, sb.root.to_string_lossy(), sb.base],
        )
        .unwrap();

    let (s1, a1) = (store.clone(), agents.clone());
    let (s2, a2) = (store.clone(), agents.clone());
    let th_acc = std::thread::spawn(move || accept_internal(&s1, &a1, "r1", &["race.txt".into()]));
    let th_rej = std::thread::spawn(move || reject_internal(&s2, &a2, "r1"));
    let acc = th_acc.join().unwrap();
    let rej = th_rej.join().unwrap();
    assert_ne!(acc.is_ok(), rej.is_ok(), "exactly one of accept/reject must win");
    if acc.is_ok() {
        assert_eq!(run_state(&store, "r1").2, "accepted");
        assert!(root.join("race.txt").exists());
    } else {
        assert_eq!(run_state(&store, "r1").2, "rejected");
        assert!(!root.join("race.txt").exists());
    }
}

#[test]
fn cancel_during_setup_discards_worktree_without_leaking() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t = threads::create_thread(&store, &ws_id).unwrap();
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb = git::create_sandbox(&root, &runs_dir.join("cancelled-setup")).unwrap();
    let (emit, changed) = silent_emit();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('cancelled-setup', ?1, ?2, 'build', 'codex', 'x', 'x', 'running', 'open', ?3, ?4, 1)",
            params![t.id, ws_id, sb.root.to_string_lossy(), sb.base],
        )
        .unwrap();
    agents
        .reserve(
            ReserveArgs {
                run_id: "cancelled-setup".into(),
                thread_id: t.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: Some(sb.clone()),
                emit: emit.clone(),
                on_thread_changed: changed.clone(),
            },
            6,
        )
        .unwrap();
    // Cancel BEFORE worker runs -> simulates Stop during setup.
    agents.cancel(Some(&store), "cancelled-setup");
    run_build_worker(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        "cancelled-setup".into(),
        BuildRequest {
            thread_id: t.id,
            workspace_id: ws_id,
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Codex,
            model: None,
            text: "x".into(),
            prompt: "x".into(),
            context: vec![],
            continue_run_id: None,
            fixed_base_commit: None,
            helpers: false,
            program: PathBuf::new(),
            own_exe: PathBuf::new(),
            project_root: root.clone(),
            emit,
            on_thread_changed: changed,
        },
        Some(sb.clone()),
        false,
    );
    assert!(!sb.root.exists(), "cancelled worktree was leaked on disk");
    let wt_list = String::from_utf8_lossy(&git_cmd(&root, &["worktree", "list"])).into_owned();
    assert!(!wt_list.contains("cancelled-setup"), "worktree still registered: {wt_list}");
    assert_eq!(run_state(&store, "cancelled-setup").0, "cancelled");
    assert_eq!(run_state(&store, "cancelled-setup").2, "none");
}

#[cfg(windows)]
#[test]
fn queued_build_refuses_to_start_after_trust_is_withdrawn() {
    let (dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t1 = threads::create_thread(&store, &ws_id).unwrap();
    let t2 = threads::create_thread(&store, &ws_id).unwrap();
    let t3 = threads::create_thread(&store, &ws_id).unwrap();

    // Existing open review on t3 so we also test continuation hand-back on trust withdrawal!
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let orig_sb = git::create_sandbox(&root, &runs_dir.join("orig-trust")).unwrap();
    fs::write(orig_sb.root.join("keep.txt"), "keep\n").unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('orig-trust', ?1, ?2, 'build', 'codex', 'o', 'o', 'done', 'open', ?3, ?4, 1)",
            params![t3.id, ws_id, orig_sb.root.to_string_lossy(), orig_sb.base],
        )
        .unwrap();

    let gate = dir.path().join("trust_gate.flag");
    let ran_flag = dir.path().join("should_not_run.flag");
    let wait_cli = fake_cmd(
        dir.path(),
        "trust_wait.cmd",
        &format!(
            ":w\r\nif exist \"{}\" goto d\r\nping -n 1 127.0.0.1 >nul\r\ngoto w\r\n:d\r\necho {{\"type\":\"turn.completed\"}}",
            gate.display()
        ),
    );
    let queued_cli = fake_cmd(
        dir.path(),
        "trust_queued.cmd",
        &format!("echo ran>\"{}\"\r\necho {{\"type\":\"turn.completed\"}}", ran_flag.display()),
    );

    let start = |tid: &str, prog: PathBuf, cont: Option<String>| {
        let (emit, changed) = silent_emit();
        start_build_internal(
            StoreRef::Direct(store.clone()),
            agents.clone(),
            BuildRequest {
                thread_id: tid.into(),
                workspace_id: ws_id.clone(),
                parent_thread_id: None,
                parent_run_id: None,
                lane: Lane::Build,
                provider: Provider::Codex,
                model: None,
                text: "w".into(),
                prompt: "w".into(),
                context: vec![],
                continue_run_id: cont,
                fixed_base_commit: None,
                helpers: false,
                program: prog,
                own_exe: PathBuf::new(),
                project_root: root.clone(),
                emit,
                on_thread_changed: changed,
            },
        )
        .unwrap()
    };

    let r1 = start(&t1.id, wait_cli.clone(), None);
    let r2 = start(&t2.id, wait_cli, None);
    let r3 = start(&t3.id, queued_cli, Some("orig-trust".into()));
    assert_eq!(run_state(&store, &r3).0, "queued");
    assert_eq!(run_state(&store, "orig-trust").2, "continued");

    // Withdraw trust while r3 is queued!
    store
        .conn()
        .execute("UPDATE workspaces SET trusted = 0 WHERE id = ?1", [&ws_id])
        .unwrap();
    fs::write(&gate, "go").unwrap();
    wait_until(Duration::from_secs(20), || {
        !agents.is_active(&r1) && !agents.is_active(&r2) && !agents.is_active(&r3)
    });

    assert!(!ran_flag.exists(), "queued build ran after trust was withdrawn!");
    let (state, msg, review) = run_state(&store, &r3);
    assert_eq!(state, "failed");
    assert_eq!(msg.as_deref(), Some("Allow this project to run code first."));
    assert_eq!(review, "none");
    // Continuation was handed back cleanly!
    assert_eq!(run_state(&store, "orig-trust").2, "open");
    let _ = git::discard(&root, &orig_sb);
}

#[test]
fn proposals_opened_side_by_side_succeed_without_index_lock_errors() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t1 = threads::create_thread(&store, &ws_id).unwrap();
    let t2 = threads::create_thread(&store, &ws_id).unwrap();
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb1 = git::create_sandbox(&root, &runs_dir.join("p1")).unwrap();
    let sb2 = git::create_sandbox(&root, &runs_dir.join("p2")).unwrap();
    fs::write(sb1.root.join("shared.txt"), "from 1\n").unwrap();
    fs::write(sb2.root.join("shared.txt"), "from 2\n").unwrap();
    for (rid, tid, sb) in [("p1", &t1.id, &sb1), ("p2", &t2.id, &sb2)] {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
                 VALUES (?1, ?2, ?3, 'build', 'claude', 'x', 'x', 'done', 'open', ?4, ?5, 1)",
                params![rid, tid, ws_id, sb.root.to_string_lossy(), sb.base],
            )
            .unwrap();
    }

    let handles: Vec<_> = (0..6)
        .map(|i| {
            let (s, a) = (store.clone(), agents.clone());
            let target = if i % 2 == 0 { "p1" } else { "p2" };
            let other = if i % 2 == 0 { "p2" } else { "p1" };
            std::thread::spawn(move || {
                let prop = proposal_internal(&s, &a, target).unwrap();
                assert_eq!(prop.files.len(), 1);
                assert_eq!(prop.files[0].path, "shared.txt");
                assert_eq!(prop.files[0].also_in, vec![other]);
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    let _ = git::discard(&root, &sb1);
    let _ = git::discard(&root, &sb2);
}

#[test]
fn wait_for_helpers_returns_only_clipped_final_report_and_prompt_clips_huge_shared_diff() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let lead_t = threads::create_thread(&store, &ws_id).unwrap();
    let helper_t = threads::create_helper_thread(&store, &ws_id, &lead_t.id, Some("lead"), "Sub").unwrap();
    let long_final = "R".repeat(10_000);
    let transcript = serde_json::to_string(&vec![
        Item::Text {
            text: "First I will inspect the repository.".into(),
        },
        Item::Tool {
            name: "Read".into(),
            detail: "a.txt".into(),
        },
        Item::Text {
            text: long_final.clone(),
        },
    ])
    .unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, parent_run_id, state, transcript, review, sandbox, base, started_at)
             VALUES ('h-rep', ?1, ?2, 'build', 'claude', 't', 't', 'lead', 'done', ?3, 'none', '', '', 1)",
            params![helper_t.id, ws_id, transcript],
        )
        .unwrap();

    let (emit, changed) = silent_emit();
    agents
        .reserve(
            ReserveArgs {
                run_id: "lead".into(),
                thread_id: lead_t.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: None,
                emit: emit.clone(),
                on_thread_changed: changed.clone(),
            },
            6,
        )
        .unwrap();
    let handler = delegate::make_helper_handler(delegate::LeadContext {
        store: StoreRef::Direct(store.clone()),
        agents: agents.clone(),
        lead_run_id: "lead".into(),
        lead_thread_id: lead_t.id,
        workspace_id: ws_id,
        project_root: root,
        provider: Provider::Claude,
        model: None,
        program: PathBuf::new(),
        own_exe: PathBuf::new(),
        emit,
        on_thread_changed: changed,
    });
    let reply = handler(approval::HelperCall::WaitForHelpers {
        task_ids: vec!["h-rep".into()],
    })
    .unwrap();
    let arr: Value = serde_json::from_str(&reply).unwrap();
    let report = arr[0]["report"].as_str().unwrap();
    assert!(!report.contains("First I will inspect"));
    assert!(report.starts_with(&"R".repeat(100)));
    assert!(report.contains("Report truncated at 8,000 characters"));
    agents.complete_run("lead");

    // Huge shared diff (> 1 MB) stays under MAX_PROMPT in prompt while full diff stays in attachment.
    let huge_diff = "D".repeat(1_200_000);
    let (prompt, ctx) = delegate::build_helper_prompt("do task", &huge_diff);
    assert!(prompt.len() < MAX_PROMPT);
    assert!(prompt.contains("Diff truncated at 60,000 characters"));
    match &ctx[0] {
        ContextAttachment::File { title, content, .. } => {
            assert_eq!(title, "Changes from the lead");
            assert_eq!(content.len(), huge_diff.len());
        }
        other => panic!("expected file attachment, got {other:?}"),
    }
}

#[cfg(windows)]
#[test]
fn ask_passes_all_rules_and_model_to_cmd_install_and_accepts_empty_target_original() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    fs::create_dir_all(&data).unwrap();
    let store = Arc::new(Store::open(&data.join("nagi.db")).unwrap());
    let agents = Agents::default();
    let browsing = workspace::browsing(&store).unwrap();
    let thread = threads::create_thread(&store, &browsing.id).unwrap();

    let recorded_args = dir.path().join("recorded_args.txt");
    let cli = fake_cmd(
        dir.path(),
        "record_ask.cmd",
        &format!(
            ">\"{}\" echo %*\r\n\
             echo {{\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[]}}\r\n\
             echo {{\"type\":\"stream_event\",\"event\":{{\"type\":\"content_block_delta\",\"delta\":{{\"type\":\"text_delta\",\"text\":\"Summary.\"}}}}}}\r\n\
             echo {{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"done\"}}",
            recorded_args.display()
        ),
    );
    let (emit, changed) = silent_emit();
    let run_id = start_ask_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        Provider::Claude,
        AskRequest {
            thread_id: thread.id.clone(),
            workspace_id: browsing.id.clone(),
            model: Some("haiku".into()),
            text: "Summarize the page".into(),
            prompt: "Summarize the page".into(),
            context: vec![],
            // Whole-page asks from the notebook send an empty `target.original`.
            target: Some(NoteTarget {
                note_id: "note-page".into(),
                original: String::new(),
                action: "summary".into(),
                outcome: "open".into(),
            }),
            program: cli,
            emit,
            on_thread_changed: changed,
        },
    )
    .unwrap();
    wait_until(Duration::from_secs(15), || !agents.is_active(&run_id));
    assert_eq!(run_state(&store, &run_id).0, "done");
    let args = fs::read_to_string(&recorded_args).unwrap();
    assert!(args.contains("--tools"), "args: {args}");
    assert!(args.contains("--model haiku"), "args: {args}");
    assert!(args.contains("NAGI_UNTRUSTED_REFERENCE"), "args: {args}");
    assert!(args.contains("[S1.p4]"), "args: {args}");
    assert!(args.contains("Do not use headings for short answers."), "args: {args}");
}

#[cfg(windows)]
#[test]
fn ended_lead_can_still_cancel_its_helpers() {
    let (_dir, store, _root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let lead_t = threads::create_thread(&store, &ws_id).unwrap();
    let h_t = threads::create_helper_thread(&store, &ws_id, &lead_t.id, Some("lead-done"), "H").unwrap();
    let (emit, changed) = silent_emit();
    agents
        .reserve(
            ReserveArgs {
                run_id: "lead-done".into(),
                thread_id: lead_t.id.clone(),
                workspace_id: ws_id.clone(),
                parent_run_id: None,
                parent_thread_id: None,
                lane: Lane::Build,
                continued_from: None,
                sandbox: None,
                emit: emit.clone(),
                on_thread_changed: changed.clone(),
            },
            6,
        )
        .unwrap();
    agents
        .reserve(
            ReserveArgs {
                run_id: "h-orphan".into(),
                thread_id: h_t.id,
                workspace_id: ws_id,
                parent_run_id: Some("lead-done".into()),
                parent_thread_id: Some(lead_t.id),
                lane: Lane::Helper,
                continued_from: None,
                sandbox: None,
                emit,
                on_thread_changed: changed,
            },
            6,
        )
        .unwrap();
    // Lead finishes while its helper is still live.
    agents.complete_run("lead-done");
    assert!(!agents.is_active("lead-done"));
    assert!(agents.is_active("h-orphan"));

    // Stopping the ended lead still cancels its remaining helper!
    agents.cancel(Some(&store), "lead-done");
    assert!(agents.is_cancelled("h-orphan"));
    agents.complete_run("h-orphan");
}

#[cfg(windows)]
#[test]
fn awkward_path_reports_conflict_and_reject_closes_review_when_folder_is_gone() {
    let (_dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let t = threads::create_thread(&store, &ws_id).unwrap();
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let sb = git::create_sandbox(&root, &runs_dir.join("awkward")).unwrap();
    // Create a junction inside the project leaving the project so `files::resolve` refuses `escape/bad.txt`,
    // while in the sandbox `escape/bad.txt` is an ordinary file that Git tracks cleanly.
    let outside = root.parent().unwrap().join("outside-link");
    fs::create_dir_all(&outside).unwrap();
    assert!(Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(plain(&root.join("escape")))
        .arg(plain(&outside))
        .output()
        .unwrap()
        .status
        .success());
    fs::write(sb.root.join("ok.txt"), "good\n").unwrap();
    fs::create_dir_all(sb.root.join("escape")).unwrap();
    fs::write(sb.root.join("escape/bad.txt"), "bad\n").unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('awkward', ?1, ?2, 'build', 'claude', 'x', 'x', 'done', 'open', ?3, ?4, 1)",
            params![t.id, ws_id, sb.root.to_string_lossy(), sb.base],
        )
        .unwrap();

    // Proposal still opens: ok.txt is clean, escape/bad.txt is marked conflict instead of failing.
    let prop = proposal_internal(&store, &agents, "awkward").unwrap();
    let by_path: HashMap<_, _> = prop.files.iter().map(|f| (f.path.as_str(), f.fit)).collect();
    assert_eq!(by_path["ok.txt"], "clean");
    assert_eq!(by_path["escape/bad.txt"], "conflict");

    // Simulate moved/deleted project folder: reject still closes review and cleans Nagi's copy!
    store
        .conn()
        .execute(
            "UPDATE workspaces SET path = ?2 WHERE id = ?1",
            params![ws_id, root.parent().unwrap().join("missing-folder").to_string_lossy()],
        )
        .unwrap();
    reject_internal(&store, &agents, "awkward").unwrap();
    assert_eq!(run_state(&store, "awkward").2, "rejected");
    assert!(!sb.root.exists());
    threads::delete_thread(&store, &agents, &t.id).unwrap();
}

#[cfg(windows)]
#[test]
fn manual_agent_delegate_supports_share_run_id_and_codex_refuses_helpers() {
    let (dir, store, root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let parent = threads::create_thread(&store, &ws_id).unwrap();
    let (emit, changed) = silent_emit();

    // Codex with helpers = true is refused plainly.
    let codex_err = start_build_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        BuildRequest {
            thread_id: parent.id.clone(),
            workspace_id: ws_id.clone(),
            parent_thread_id: None,
            parent_run_id: None,
            lane: Lane::Build,
            provider: Provider::Codex,
            model: None,
            text: "hi".into(),
            prompt: "hi".into(),
            context: vec![],
            continue_run_id: None,
            fixed_base_commit: None,
            helpers: true,
            program: PathBuf::new(),
            own_exe: PathBuf::new(),
            project_root: root.clone(),
            emit: emit.clone(),
            on_thread_changed: changed.clone(),
        },
    )
    .unwrap_err();
    assert!(codex_err.to_string().contains("Claude Code"));

    // Create an open review with a new file `shared_from_lead.txt`.
    let runs_dir = store.1.join("runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let open_sb = git::create_sandbox(&root, &runs_dir.join("open-share")).unwrap();
    fs::write(open_sb.root.join("shared_from_lead.txt"), "from-open\n").unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state, review, sandbox, base, started_at)
             VALUES ('open-share', ?1, ?2, 'build', 'codex', 'o', 'o', 'done', 'open', ?3, ?4, 1)",
            params![parent.id, ws_id, open_sb.root.to_string_lossy(), open_sb.base],
        )
        .unwrap();

    // Helper script checks that shared_from_lead.txt exists and creates its own file.
    let seen = dir.path().join("seen_shared.txt");
    let cli = fake_cmd(
        dir.path(),
        "manual_helper.cmd",
        &format!(
            "if exist shared_from_lead.txt echo YES>\"{}\"\r\n\
             echo own>manual_helper.txt\r\n\
             echo {{\"type\":\"turn.completed\"}}",
            seen.display()
        ),
    );
    let helper_thread = delegate_internal(
        StoreRef::Direct(store.clone()),
        agents.clone(),
        parent.id.clone(),
        "Manual subtask".into(),
        "Add manual_helper.txt".into(),
        Provider::Codex,
        None,
        Some("open-share".into()),
        cli,
        PathBuf::new(),
        emit,
        changed,
    )
    .unwrap();
    assert_eq!(helper_thread.parent_thread_id.as_deref(), Some(parent.id.as_str()));
    assert!(helper_thread.parent_run_id.is_none());

    let helper_run_id: String = store
        .conn()
        .query_row(
            "SELECT id FROM agent_runs WHERE thread_id = ?1",
            [&helper_thread.id],
            |r| r.get(0),
        )
        .unwrap();
    wait_until(Duration::from_secs(15), || !agents.is_active(&helper_run_id));
    assert_eq!(fs::read_to_string(&seen).unwrap().trim(), "YES");
    let prop = proposal_internal(&store, &agents, &helper_run_id).unwrap();
    // Helper's proposal has ONLY manual_helper.txt, NOT shared_from_lead.txt!
    assert_eq!(prop.files.len(), 1);
    assert_eq!(prop.files[0].path, "manual_helper.txt");
    let _ = reject_internal(&store, &agents, &helper_run_id);
    let _ = reject_internal(&store, &agents, "open-share");
}

#[cfg(windows)]
#[test]
fn ask_lane_runs_three_concurrently_queues_fourth_and_move_refused_while_running() {
    let (dir, store, _root, ws_id) = setup_repo_and_store();
    let agents = Agents::default();
    let browsing = workspace::browsing(&store).unwrap();
    let threads_list: Vec<_> = (0..4)
        .map(|_| threads::create_thread(&store, &browsing.id).unwrap())
        .collect();

    let gate = dir.path().join("ask_gate.flag");
    let started_dir = dir.path().join("ask_started");
    fs::create_dir_all(&started_dir).unwrap();
    let make_cli = |n: usize| {
        fake_cmd(
            dir.path(),
            &format!("ask_pool_{n}.cmd"),
            &format!(
                "echo go>\"{}\"\r\n\
                 echo {{\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[]}}\r\n\
                 :loop\r\n\
                 if exist \"{}\" goto done\r\n\
                 ping -n 1 127.0.0.1 >nul\r\n\
                 goto loop\r\n\
                 :done\r\n\
                 echo {{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"done\"}}",
                started_dir.join(format!("a{n}")).display(),
                gate.display()
            ),
        )
    };
    let start_ask = |i: usize| {
        let (emit, changed) = silent_emit();
        start_ask_internal(
            StoreRef::Direct(store.clone()),
            agents.clone(),
            Provider::Claude,
            AskRequest {
                thread_id: threads_list[i].id.clone(),
                workspace_id: browsing.id.clone(),
                model: None,
                text: format!("q{i}"),
                prompt: format!("q{i}"),
                context: vec![],
                target: None,
                program: make_cli(i),
                emit,
                on_thread_changed: changed,
            },
        )
        .unwrap()
    };

    let r0 = start_ask(0);
    let r1 = start_ask(1);
    let r2 = start_ask(2);
    wait_until(Duration::from_secs(15), || {
        started_dir.join("a0").exists()
            && started_dir.join("a1").exists()
            && started_dir.join("a2").exists()
    });
    // thread_move refused while an ask run is active!
    assert!(threads::move_thread(&store, &agents, &threads_list[0].id, &ws_id).is_err());

    // 4th ask run queues until one of the first 3 finishes.
    let r3 = start_ask(3);
    assert_eq!(run_state(&store, &r3).0, "queued");
    assert!(!started_dir.join("a3").exists());

    fs::write(&gate, "go").unwrap();
    wait_until(Duration::from_secs(20), || {
        !agents.is_active(&r0)
            && !agents.is_active(&r1)
            && !agents.is_active(&r2)
            && !agents.is_active(&r3)
    });
    assert!(started_dir.join("a3").exists());
    assert_eq!(run_state(&store, &r3).0, "done");

    // Now that it finished, thread_move succeeds!
    let (_, moved) = threads::move_thread(&store, &agents, &threads_list[0].id, &ws_id).unwrap();
    assert_eq!(moved.workspace_id, ws_id);
    assert!(!moved.temporary);
}
