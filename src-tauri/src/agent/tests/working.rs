//! Queues, questions, stopping, and how runs end.
use super::*;
#[cfg(windows)]
use script::*;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Applies events to a run the way the interface does.
fn follow(run: &mut AgentRun, events: &[Value]) {
    for e in events {
        let seq = e["seq"].as_u64().unwrap();
        if seq <= run.seq {
            continue;
        }
        run.seq = seq;
        let text = |key: &str| e[key].as_str().unwrap_or_default().to_string();
        match e["kind"].as_str().unwrap() {
            "state" => {
                run.state = text("state");
                run.review = e["review"].as_str().unwrap_or(&run.review).into();
            }
            "text" => protocol::push(&mut run.transcript, Item::Text { text: text("text") }),
            "approval" => {
                let id = text("requestId");
                if !run.approvals.iter().any(|a| a.request_id == id) {
                    run.approvals.push(threads::AgentApproval {
                        request_id: id,
                        name: text("name"),
                        detail: text("detail"),
                        answer: None,
                        asked_at: 0,
                        said: None,
                    });
                }
            }
            "answered" => {
                let id = text("requestId");
                let asked = run.approvals.iter_mut().find(|a| a.request_id == id);
                asked.unwrap().answer = Some(text("answer"));
            }
            "permission" => run.permission = Some(text("permission")),
            other => panic!("{other}"),
        }
    }
}

fn numbered(events: &[Value]) {
    let numbers: Vec<_> = events.iter().map(|e| e["seq"].as_u64().unwrap()).collect();
    assert_eq!(numbers, (1..=events.len() as u64).collect::<Vec<_>>());
    let ends = events.iter().filter(|e| e.get("review").is_some()).count();
    assert_eq!(ends, 1, "only the last event ends a run");
    assert!(events.last().unwrap().get("review").is_some());
}

#[test]
fn a_run_loaded_at_any_moment_fits_the_events_after_it() {
    let w = World::new();
    let t = w.thread();
    w.running("run", &t);
    let (first, second) = (w.asks("run", "one"), w.asks("run", "two"));
    let (one, two) = (w.question("one"), w.question("two"));
    let mut loaded = vec![w.shown(&t).runs.remove(0)];
    assert_eq!(loaded[0].approvals.len(), 2);
    let agents = w.agents.clone();
    let talking = std::thread::spawn(move || {
        for n in 0..3_000 {
            let text = format!("{n} ");
            agents.push("run", Item::Text { text });
        }
    });
    loaded.push(w.shown(&t).runs.remove(0));
    w.agents
        .respond(&w.store, "run", &one, Answer::Allow)
        .unwrap();
    // One question is still open, so it is still waiting.
    loaded.push(w.shown(&t).runs.remove(0));
    assert_eq!(loaded[2].state, "waiting");
    w.agents
        .respond(&w.store, "run", &two, Answer::Refuse(None))
        .unwrap();
    loaded.push(w.shown(&t).runs.remove(0));
    assert_eq!(loaded[3].state, "running");
    assert!(first.join().unwrap() && !second.join().unwrap());
    talking.join().unwrap();
    w.end("run", "done", "open");

    let events = w.all_events("run");
    numbered(&events);
    let last = w.shown(&t).runs.remove(0);
    assert_eq!(last.seq, events.len() as u64);
    for mut run in loaded {
        follow(&mut run, &events);
        assert_eq!(run.transcript, last.transcript);
        assert_eq!(
            (run.state, run.review, run.seq),
            ("done".into(), "open".into(), last.seq)
        );
        let answers: Vec<_> = run
            .approvals
            .iter()
            .map(|a| (&a.detail, &a.answer))
            .collect();
        for asked in &last.approvals {
            assert!(answers.contains(&(&asked.detail, &asked.answer)));
        }
    }
}

#[test]
fn an_answer_reaches_only_its_own_run_and_counts_once() {
    let w = World::new();
    let (a, b) = (w.thread(), w.thread());
    w.running("a", &a);
    w.running("b", &b);
    let (asks_a, asks_b) = (w.asks("a", "echo a"), w.asks("b", "echo b"));
    let (qa, qb) = (w.question("echo a"), w.question("echo b"));
    let answer = |run: &str, q: &str, yes| {
        let answer = if yes {
            Answer::Allow
        } else {
            Answer::Refuse(None)
        };
        w.agents.respond(&w.store, run, q, answer)
    };
    assert!(answer("a", &qb, true).is_err());
    assert!(answer("b", &qa, true).is_err());
    answer("b", &qb, false).unwrap();

    // Two windows answer at the same moment. One of them wins, and only once.
    let both: Vec<bool> = std::thread::scope(|s| {
        let yes = s.spawn(|| answer("a", &qa, true).is_ok());
        let no = s.spawn(|| answer("a", &qa, false).is_ok());
        vec![yes.join().unwrap(), no.join().unwrap()]
    });
    assert_eq!(both.iter().filter(|won| **won).count(), 1);
    assert_eq!(asks_a.join().unwrap(), both[0]);
    assert!(!asks_b.join().unwrap());
    let kept = |t: &str| w.shown(t).runs[0].approvals[0].answer.clone().unwrap();
    assert_eq!(kept(&a), if both[0] { "allowed" } else { "refused" });
    assert_eq!(kept(&b), "refused");
    for run in ["a", "b"] {
        w.end(run, "done", "none");
        let events = w.all_events(run);
        numbered(&events);
        let answered = events.iter().filter(|e| e["kind"] == "answered").count();
        assert_eq!(answered, 1);
    }
}

#[test]
fn a_question_ends_with_its_run_and_cannot_be_answered_later() {
    let w = World::new();
    let (t, other) = (w.thread(), w.thread());
    w.running("stopped", &t);
    w.running("over", &other);
    for (run, command) in [("stopped", "one"), ("over", "two")] {
        let asked = w.asks(run, command);
        let request = w.question(command);
        if run == "stopped" {
            w.agents.cancel(&w.store, run);
            assert!(!asked.join().unwrap(), "stopping is a refusal");
            w.end(run, "cancelled", "none");
        } else {
            w.end(run, "failed", "none");
            assert!(!asked.join().unwrap());
        }
        assert!(w
            .agents
            .respond(&w.store, run, &request, Answer::Allow)
            .is_err());
        let events = w.all_events(run);
        numbered(&events);
        let answers: Vec<_> = events.iter().filter(|e| e["kind"] == "answered").collect();
        assert_eq!(answers.len(), 1);
        assert_eq!(answers[0]["answer"], "expired");
    }
    assert_eq!(
        w.shown(&t).runs[0].approvals[0].answer.as_deref(),
        Some("expired")
    );
    assert_eq!(
        w.agents.ask(
            &w.store,
            "over",
            Question {
                name: "Bash".into(),
                input: json!({})
            }
        ),
        Answer::Refuse(None)
    );
}

#[test]
fn an_answer_that_cannot_be_saved_is_not_acted_on() {
    let w = World::new();
    let t = w.thread();
    w.running("run", &t);
    let asked = w.asks("run", "rm x");
    let request = w.question("rm x");
    w.sql("CREATE TRIGGER full BEFORE UPDATE ON approvals BEGIN SELECT RAISE(ABORT, 'full'); END");
    assert!(w
        .agents
        .respond(&w.store, "run", &request, Answer::Allow)
        .is_err());
    assert!(!asked.is_finished());
    assert_eq!(w.shown(&t).runs[0].state, "waiting");
    w.sql("DROP TRIGGER full");
    w.agents
        .respond(&w.store, "run", &request, Answer::Allow)
        .unwrap();
    assert!(asked.join().unwrap());
}

#[test]
fn a_run_whose_end_cannot_be_saved_says_so_and_frees_its_conversation() {
    let w = World::new();
    let t = w.thread();
    w.running("run", &t);
    w.sql("CREATE TRIGGER full BEFORE UPDATE ON agent_runs BEGIN SELECT RAISE(ABORT, 'full'); END");
    w.end("run", "done", "open");
    let last = w.all_events("run").pop().unwrap();
    assert_eq!(last["state"], "failed");
    assert!(last["message"].as_str().unwrap().contains("could not save"));
    let shown = &w.shown(&t).runs[0];
    assert_eq!((&*shown.state, &*shown.review), ("interrupted", "none"));
    assert!(shown.message.as_ref().unwrap().contains("could not save"));
    w.sql("DROP TRIGGER full");
    // The next start puts it right.
    recover(&w.store).unwrap();
    assert_eq!(w.state("run"), "interrupted");
}

#[test]
fn stopping_a_lead_is_saved_for_all_of_its_helpers_at_once() {
    let w = World::new();
    let t = w.thread();
    let (lone, helper) = (w.helper_thread(&t, None), w.helper_thread(&t, Some("lead")));
    w.running("lead", &t);
    w.running("by-hand", &lone);
    w.running("helper", &helper);
    w.agents.cancel(&w.store, "lead");
    let asked = |id: &str| -> Option<i64> {
        let sql = "SELECT cancel_requested_at FROM agent_runs WHERE id = ?1";
        w.store.conn().query_row(sql, [id], |r| r.get(0)).unwrap()
    };
    assert!(asked("lead").is_some());
    assert_eq!(asked("lead"), asked("helper"));
    assert_eq!(asked("by-hand"), None, "the person started this one");
    // Nagi is cut off before either of them has ended.
    recover(&w.store).unwrap();
    assert_eq!(w.saved("lead"), ("cancelled".into(), None, "none".into()));
    assert_eq!(w.state("helper"), "cancelled");
    assert_eq!(w.state("by-hand"), "interrupted");
}

#[cfg(windows)]
#[test]
fn a_project_that_is_no_longer_trusted_runs_nothing_more() {
    let w = World::new();
    let (first, second, question) = (w.thread(), w.thread(), w.thread());
    fs::write(w.root.join("index.html"), "shown").unwrap();
    let cli = w.script(&[FOREVER]);
    let runs = [
        start_build(&w.core, w.build(&first, Provider::Claude, cli.clone())).unwrap(),
        start_build(&w.core, w.build(&second, Provider::Claude, cli.clone())).unwrap(),
    ];
    let asked = start_ask(&w.core, w.ask(&question, cli)).unwrap();
    crate::preview::start(&w.store, &w.agents, &w.project, None, None).unwrap();

    let project = workspace::set_trusted(&w.store, &w.agents, &w.project, false).unwrap();
    assert!(!project.trusted);
    for id in &runs {
        assert_eq!(w.ended(id).0, "cancelled");
    }
    assert!(!w.agents.previews().any(&w.project));
    assert!(w.agents.is_active(&asked), "a question runs no code");
    w.agents.cancel(&w.store, &asked);
    w.ended(&asked);
}

#[test]
fn closing_nagi_starts_nothing_and_frees_whoever_waits() {
    let w = World::new();
    let started = Arc::new(AtomicUsize::new(0));
    let reserve = |id: &str| {
        let t = w.thread();
        w.past(id, &t);
        let about = Reservation {
            run_id: id.into(),
            thread_id: t,
            workspace_id: w.project.clone(),
            parent_run_id: None,
            parent_thread_id: None,
            lane: Lane::Build,
            at_once: None,
            permission: None,
        };
        let now = w.agents.reserve(about, 6)?;
        let count = started.clone();
        w.agents.launch(
            id,
            Box::new(move || {
                count.fetch_add(1, Ordering::SeqCst);
            }),
        );
        Ok::<_, AppError>(now)
    };
    assert!(reserve("a").unwrap() && reserve("b").unwrap());
    assert!(!reserve("c").unwrap());
    eventually("two start", || started.load(Ordering::SeqCst) == 2);
    let asked = w.asks("a", "x");
    let waiting = {
        let agents = w.agents.clone();
        std::thread::spawn(move || agents.wait_for("a", &["b".into()]))
    };
    w.question("x");
    w.agents.close(&w.store);
    assert!(!asked.join().unwrap());
    assert!(!waiting.join().unwrap());
    w.end("b", "done", "none");
    assert!(reserve("d").is_err());
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(started.load(Ordering::SeqCst), 2);
    assert!(w.agents.stopping("a"));
}

#[cfg(windows)]
#[test]
fn two_builds_run_at_once_and_a_third_waits_for_its_turn() {
    let w = World::new();
    let go = w.at("go");
    let threads: Vec<_> = (0..4).map(|_| w.thread()).collect();
    let started = |n: usize| w.at(&format!("started-{n}"));
    let start = |n: usize| {
        let cli = w.script(&[&touch(&started(n)), &until(&go), CODEX_DONE]);
        start_build(&w.core, w.build(&threads[n], Provider::Codex, cli))
    };
    // Sent twice at the same moment, it starts once.
    let twice = std::thread::scope(|s| {
        let both = [s.spawn(|| start(0)), s.spawn(|| start(0))];
        both.map(|t| t.join().unwrap())
    });
    let [first] = twice
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    let second = start(1).unwrap();
    eventually("two start", || started(0).exists() && started(1).exists());
    let (third, fourth) = (start(2).unwrap(), start(3).unwrap());
    assert_eq!(
        (w.state(&third), w.state(&fourth)),
        ("queued".into(), "queued".into())
    );

    // One that waits stops at once and leaves nothing behind.
    w.agents.cancel(&w.store, &fourth);
    assert_eq!(w.saved(&fourth), ("cancelled".into(), None, "none".into()));
    assert_eq!(w.shown(&threads[3]).runs[0].started_at, None);
    let events = w.all_events(&fourth);
    numbered(&events);
    let states: Vec<_> = events
        .iter()
        .map(|e| e["state"].as_str().unwrap())
        .collect();
    assert_eq!(states, ["queued", "cancelled"]);

    fs::write(&go, "").unwrap();
    for run in [&first, &second, &third] {
        assert_eq!(w.ended(run), ("done".into(), None, "none".into()));
        numbered(&w.all_events(run));
    }
    assert!(started(2).exists() && !started(3).exists());
    // Nothing was changed, so no copy is kept.
    eventually("the copies go", || {
        fs::read_dir(w.at("data/runs")).unwrap().count() == 0
    });
    assert_eq!(git_cmd(&w.root, &["worktree", "list"]).lines().count(), 1);
}

#[test]
fn stopping_while_the_copy_is_made_removes_the_copy() {
    let w = World::new();
    let t = w.thread();
    let copy = w.open("run", &t, &[]);
    w.live("run", Some(&copy));
    w.agents.cancel(&w.store, "run");
    let request = w.build(&t, Provider::Codex, PathBuf::new());
    runs::run_build(&w.core, "run", request, Some(copy.clone()));
    assert_eq!(w.saved("run"), ("cancelled".into(), None, "none".into()));
    assert!(!copy.root.exists());
    assert_eq!(git_cmd(&w.root, &["worktree", "list"]).lines().count(), 1);
}

#[cfg(windows)]
#[test]
fn a_waiting_build_does_not_start_once_trust_is_withdrawn() {
    let w = World::new();
    let (go, ran) = (w.at("go"), w.at("ran"));
    let wait = w.script(&[&until(&go), CODEX_DONE]);
    let busy = [w.thread(), w.thread()]
        .map(|t| start_build(&w.core, w.build(&t, Provider::Codex, wait.clone())).unwrap());
    let t = w.thread();
    w.open("before", &t, &[("keep.txt", "keep\n")]);
    let mut next = w.build(&t, Provider::Codex, w.script(&[&touch(&ran), CODEX_DONE]));
    next.continue_run_id = Some("before".into());
    let next = start_build(&w.core, next).unwrap();
    assert_eq!(
        (w.state(&next), w.review("before")),
        ("queued".into(), "continued".into())
    );
    w.sql("UPDATE workspaces SET trusted = 0");
    fs::write(&go, "").unwrap();
    let (state, message, review) = w.ended(&next);
    assert_eq!((&*state, &*review), ("failed", "none"));
    assert_eq!(message.unwrap(), "Allow this project to run code first.");
    assert_eq!(
        w.review("before"),
        "open",
        "the earlier changes are given back"
    );
    assert!(!ran.exists());
    busy.iter()
        .for_each(|run| assert_eq!(w.ended(run).0, "done"));
}

#[cfg(windows)]
#[test]
fn an_agent_that_never_stops_talking_is_stopped() {
    let w = World::new();
    let text = "x".repeat(900_000);
    let line = json!({ "type": "stream_event", "event": {
        "type": "content_block_delta", "delta": { "type": "text_delta", "text": text } } });
    let flood = w.at("flood.txt");
    fs::write(&flood, format!("{line}\n")).unwrap();
    let cli = w.script(&[
        ":more",
        &format!("type \"{}\"", flood.display()),
        "goto more",
    ]);
    let t = w.thread();
    let run = start_build(&w.core, w.build(&t, Provider::Claude, cli)).unwrap();
    let (state, message, _) = w.ended(&run);
    assert_eq!(state, "failed");
    assert!(message.unwrap().contains("wrote more than Nagi can keep"));
    let Item::Text { text } = &w.shown(&t).runs[0].transcript[0] else {
        panic!("no text");
    };
    assert!((3_000_000..=4 * 1024 * 1024).contains(&text.len()));
}

#[cfg(windows)]
#[test]
fn an_agent_that_lingers_crashes_or_talks_nonsense_still_ends() {
    let w = World::new();
    let alive = w.at("alive");
    // Keeps the output open and works on for minutes after its agent has gone.
    let more = w.at("more.cmd");
    let on = format!("echo on>>\"{}\"", alive.display());
    let lines = [
        "@echo off",
        ":on",
        &on,
        "ping -n 2 127.0.0.1 >nul",
        "goto on",
    ];
    fs::write(&more, lines.join("\r\n")).unwrap();
    let leftover = format!("start \"\" /b cmd /c \"{}\"", more.display());
    let begun = until(&alive);
    let start = |lines: &[&str]| {
        let request = w.build(&w.thread(), Provider::Claude, w.script(lines));
        start_build(&w.core, request).unwrap()
    };
    let done = start(&[&leftover, &begun, DONE, FOREVER]);
    let crashed = start(&[
        "echo {broken [1, 2",
        "echo Something went wrong 1>&2",
        "exit /b 3",
    ]);
    assert_eq!(w.ended(&done).0, "done");
    let (state, message, _) = w.ended(&crashed);
    assert_eq!(
        (&*state, message.as_deref()),
        ("failed", Some("Something went wrong"))
    );
    let silent = start(&["exit /b 1"]);
    let message = w.ended(&silent).1;
    assert_eq!(message.as_deref(), Some("The agent stopped unexpectedly."));
    let missing = start_build(
        &w.core,
        w.build(&w.thread(), Provider::Claude, w.at("missing.exe")),
    )
    .unwrap();
    assert_eq!(w.ended(&missing).0, "failed");
    let written = || fs::metadata(&alive).map_or(0, |file| file.len());
    let quiet = (0..8).any(|_| {
        let before = written();
        std::thread::sleep(Duration::from_millis(2_500));
        written() == before
    });
    assert!(quiet, "everything the agent started is gone");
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
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.path().join(file);
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&path, perms).unwrap();
    }
    assert!(find_program("claude", Some(dir.path().into())).is_some());
    assert!(find_program("claude", Some(".".into())).is_none());
    assert!(find_program("claude", None).is_none());
}

#[cfg(windows)]
#[test]
fn a_program_that_does_not_tell_its_version_is_given_up_on() {
    let w = World::new();
    let ok = probe_version(&w.script(&["echo 1.2.3"]), Duration::from_secs(60));
    assert_eq!(ok, Ok("1.2.3".into()));
    // The program ends at once, and its line comes two seconds later.
    let late = r#"start /b cmd /c "ping -n 3 127.0.0.1 >nul & echo 1.2.3""#;
    let late = probe_version(&w.script(&[late]), Duration::from_secs(60));
    assert_eq!(late, Ok("1.2.3".into()));
    let begun = Instant::now();
    let hangs = probe_version(&w.script(&[FOREVER]), Duration::from_millis(300));
    assert_eq!(hangs, Err(ProbeError::TimedOut));
    assert!(begun.elapsed() < Duration::from_secs(60));
}

#[test]
fn a_flood_of_questions_or_one_too_long_to_read_is_refused() {
    let w = World::new();
    let t = w.thread();
    w.running("r", &t);
    let long = format!("echo {}", "x".repeat(40_000));
    assert!(!w.asks("r", &long).join().unwrap());
    assert!(w.shown(&t).runs[0].approvals.is_empty());

    let asked: Vec<_> = (0..50).map(|n| w.asks("r", &format!("echo {n}"))).collect();
    (0..50).for_each(|n| drop(w.question(&format!("echo {n}"))));
    assert!(!w.asks("r", "echo one more").join().unwrap());
    w.agents.cancel(&w.store, "r");
    assert!(asked.into_iter().all(|a| !a.join().unwrap()));
    w.end("r", "cancelled", "none");
    numbered(&w.all_events("r"));
}
