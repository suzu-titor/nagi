use super::*;
use std::fs;

fn job(program: PathBuf, dir: &Path) -> Job {
    Job {
        id: "run".into(),
        provider: Provider::Codex,
        program,
        prompt: "hello".into(),
        sandbox: Sandbox {
            root: dir.into(),
            base: String::new(),
        },
        own_exe: PathBuf::new(),
    }
}

fn silent() -> Emit {
    Arc::new(|_| {})
}

fn agents() -> Agents {
    let a = Agents::default();
    a.lock().insert("run".into(), Live::default());
    a
}

/// A stand-in provider for tests only: a script that ignores its arguments.
#[cfg(windows)]
fn fake(dir: &Path, body: &str) -> PathBuf {
    let path = dir.join("fake.cmd");
    fs::write(&path, format!("@echo off\r\n{body}\r\n")).unwrap();
    path
}

#[cfg(windows)]
#[test]
fn a_run_streams_and_finishes() {
    let dir = tempfile::tempdir().unwrap();
    let body = "echo {\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Hi\"}}\r\necho {\"type\":\"turn.completed\"}";
    let job = job(fake(dir.path(), body), dir.path());
    let (state, message, items) = agents().execute(&job, &silent(), &|_| {});
    assert_eq!((state, message), ("done", None));
    assert_eq!(
        items,
        vec![Item::Text {
            text: "Hi\n\n".into()
        }]
    );
}

#[cfg(windows)]
#[test]
fn a_crash_reports_what_the_provider_said() {
    let dir = tempfile::tempdir().unwrap();
    let job = job(
        fake(dir.path(), "echo Not signed in 1>&2\r\nexit /b 3"),
        dir.path(),
    );
    let (state, message, _) = agents().execute(&job, &silent(), &|_| {});
    assert_eq!(state, "failed");
    assert!(message.unwrap().contains("Not signed in"));
}

#[cfg(windows)]
#[test]
fn cancelling_ends_the_run_and_its_children() {
    let dir = tempfile::tempdir().unwrap();
    let job = job(fake(dir.path(), "ping -n 60 127.0.0.1 >nul"), dir.path());
    let a = agents();
    let stopper = a.clone();
    let started = Instant::now();
    std::thread::spawn(move || {
        while stopper.lock()["run"].pid.is_none() {
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(300));
        stopper.cancel("run");
    });
    let (state, _, _) = a.execute(&job, &silent(), &|_| {});
    assert_eq!(state, "cancelled");
    assert!(started.elapsed() < Duration::from_secs(20));
}

#[test]
fn a_missing_program_fails_plainly() {
    let dir = tempfile::tempdir().unwrap();
    let job = job(dir.path().join("nope.exe"), dir.path());
    assert_eq!(agents().execute(&job, &silent(), &|_| {}).0, "failed");
}

#[test]
fn cancelling_refuses_an_open_question() {
    let a = agents();
    let (b, seen) = (a.clone(), mpsc::channel());
    let emit: Emit = {
        let tx = Mutex::new(seen.0);
        Arc::new(move |e: Value| {
            if e["kind"] == "approval" {
                let _ = tx.lock().unwrap().send(());
            }
        })
    };
    let asking = std::thread::spawn(move || {
        let q = approval::Question {
            name: "Bash".into(),
            input: json!({ "command": "x" }),
        };
        b.ask("run", q, &emit)
    });
    seen.1.recv_timeout(Duration::from_secs(5)).unwrap();
    a.cancel("run");
    assert!(!asking.join().unwrap());
    assert!(a.respond("run", "gone", true).is_err());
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

#[test]
fn a_restart_stops_old_runs_without_starting_them() {
    let store = Store::in_memory().unwrap();
    store
        .conn()
        .execute_batch(
            "INSERT INTO workspaces (id, name, created_at, last_opened_at) VALUES ('w','W',1,1);
             INSERT INTO agent_runs (id, workspace_id, provider, prompt, state, review, sandbox, base, started_at)
             VALUES ('r','w','claude','p','waiting','open','s','b',1);",
        )
        .unwrap();
    recover(&store).unwrap();
    let all = runs(&store, "w").unwrap();
    assert_eq!(
        (all[0].state.as_str(), all[0].review.as_str()),
        ("failed", "open")
    );
    assert!(runs(&store, "other").unwrap().is_empty());
}

#[test]
fn a_restart_removes_approval_settings_but_not_working_copies() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("nagi.db")).unwrap();
    let runs = dir.path().join("runs");
    std::fs::create_dir_all(runs.join("a")).unwrap();
    std::fs::write(runs.join("a.mcp.json"), "{}").unwrap();
    recover(&store).unwrap();
    assert!(runs.join("a").exists());
    assert!(!runs.join("a.mcp.json").exists());
}

#[test]
fn forgetting_a_project_whose_folder_is_gone_removes_only_nagis_copies() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("nagi.db")).unwrap();
    let copy = dir.path().join("runs").join("a");
    let elsewhere = dir.path().join("elsewhere");
    std::fs::create_dir_all(&copy).unwrap();
    std::fs::create_dir_all(&elsewhere).unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO workspaces (id, name, path, created_at, last_opened_at) VALUES ('w','W',?1,1,1)",
            [dir.path().join("moved").to_string_lossy()],
        )
        .unwrap();
    for (id, at) in [("a", &copy), ("b", &elsewhere)] {
        store
            .conn()
            .execute(
                "INSERT INTO agent_runs (id, workspace_id, provider, prompt, state, review, sandbox, base, started_at)
                 VALUES (?1,'w','claude','p','done','open',?2,'b',1)",
                params![id, at.to_string_lossy()],
            )
            .unwrap();
    }
    forget(&store, &Agents::default(), "w").unwrap();
    assert!(!copy.exists());
    assert!(elsewhere.exists());
}

#[cfg(windows)]
#[test]
fn version_probe_returns_trimmed_output() {
    let dir = tempfile::tempdir().unwrap();
    let cli = fake(dir.path(), "echo 1.2.3");
    assert_eq!(
        probe_version(&cli, Duration::from_secs(5)),
        Ok("1.2.3".into())
    );
}

#[cfg(windows)]
#[test]
fn version_probe_times_out_and_kills_hanging_cli() {
    let dir = tempfile::tempdir().unwrap();
    let cli = fake(dir.path(), "ping -n 60 127.0.0.1 >nul");
    let started = Instant::now();
    assert_eq!(
        probe_version(&cli, Duration::from_millis(300)),
        Err(ProbeError::TimedOut)
    );
    assert!(started.elapsed() < Duration::from_secs(10));
}
