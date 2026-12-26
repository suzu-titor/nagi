//! What is left after Nagi closed, however it closed.
use super::*;

#[test]
fn a_restart_says_what_became_of_each_run_and_starts_nothing() {
    let w = World::new();
    let t = w.thread();
    for id in ["cut-off", "asked", "never", "stopped", "stopped-early"] {
        w.past(id, &t);
    }
    fs::create_dir_all(w.at("data/runs/cut-off")).unwrap();
    fs::write(w.at("data/runs/cut-off.mcp.json"), "{}").unwrap();
    fs::write(w.at("data/runs/share-1.index"), "").unwrap();
    fs::create_dir_all(w.at("data/ask/old")).unwrap();
    w.sql(
        "UPDATE agent_runs SET state = 'running', review = 'open', sandbox = 'cut-off' WHERE id = 'cut-off';
         UPDATE agent_runs SET state = 'waiting' WHERE id = 'asked';
         UPDATE agent_runs SET state = 'queued', started_at = NULL WHERE id IN ('never', 'stopped-early');
         UPDATE agent_runs SET state = 'running' WHERE id = 'stopped';
         UPDATE agent_runs SET cancel_requested_at = 5 WHERE id LIKE 'stopped%';
         INSERT INTO approvals (id, run_id, name, detail, asked_at) VALUES ('q', 'asked', 'Bash', 'ls', 1);",
    );
    recover(&w.store).unwrap();

    let was = "Nagi closed while this was running.";
    let not = "Nagi closed before this started. Nothing was done.";
    let row = |state: &str, message: Option<&str>, review: &str| {
        (
            state.to_string(),
            message.map(String::from),
            review.to_string(),
        )
    };
    assert_eq!(w.saved("cut-off"), row("interrupted", Some(was), "open"));
    assert_eq!(w.saved("asked"), row("interrupted", Some(was), "none"));
    assert_eq!(w.saved("never"), row("interrupted", Some(not), "none"));
    assert_eq!(w.saved("stopped"), row("cancelled", None, "none"));
    assert_eq!(w.saved("stopped-early"), row("cancelled", None, "none"));
    let runs = w.shown(&t).runs;
    assert_eq!(runs[1].approvals[0].answer.as_deref(), Some("expired"));
    assert!(runs.iter().all(|r| r.ended_at.is_some()));
    assert!(!w.agents.any(|_, _| true));
    assert!(w.at("data/runs/cut-off").exists());
    assert!(!w.at("data/runs/cut-off.mcp.json").exists());
    assert!(!w.at("data/runs/share-1.index").exists());
    eventually("the question's folder goes", || !w.at("data/ask").exists());
    // A second start changes nothing more.
    recover(&w.store).unwrap();
    assert_eq!(w.saved("never"), row("interrupted", Some(not), "none"));
}

#[test]
fn changes_a_waiting_message_was_to_carry_on_with_are_given_back() {
    let w = World::new();
    let t = w.thread();
    let copy = w.open("before", &t, &[("keep.txt", "keep\n")]);
    w.past("next", &t);
    w.sql(
        "UPDATE agent_runs SET review = 'continued' WHERE id = 'before';
         UPDATE agent_runs SET state = 'queued', started_at = NULL, continued_from = 'before'
         WHERE id = 'next';",
    );
    recover(&w.store).unwrap();
    assert_eq!(w.review("before"), "open");
    assert_eq!(
        (w.state("next"), w.review("next")),
        ("interrupted".into(), "none".into())
    );
    let files = review::proposal(&w.store, &w.agents, "before")
        .unwrap()
        .files;
    assert_eq!(files.len(), 1);
    assert!(copy.root.exists());
}

#[test]
fn copies_that_were_decided_about_go_and_unknown_ones_stay_for_a_while() {
    let w = World::new();
    let t = w.thread();
    let kept = w.open("open", &t, &[("a.txt", "x")]);
    let decided = w.open("decided", &t, &[("a.txt", "y")]);
    w.sql("UPDATE agent_runs SET review = 'accepted' WHERE id = 'decided'");
    // Its record may have been lost with a damaged database.
    let unknown = w.at("data/runs/unknown");
    fs::create_dir(&unknown).unwrap();
    recover(&w.store).unwrap();
    eventually("the decided copy goes", || !decided.root.exists());
    eventually("Git forgets it", || {
        !git_cmd(&w.root, &["worktree", "list"]).contains("decided")
    });
    assert!(kept.root.exists() && unknown.exists());
    assert!(git_cmd(&w.root, &["worktree", "list"]).contains("open"));
}

#[test]
fn a_project_leaves_with_its_copies_unless_an_agent_works_in_it() {
    let w = World::new();
    let (t, other) = (w.thread(), w.thread());
    let copy = w.open("a", &t, &[("a.txt", "x")]);
    let elsewhere = w.at("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    w.open("b", &other, &[]);
    w.store
        .conn()
        .execute(
            "UPDATE agent_runs SET sandbox = ?1 WHERE id = 'b'",
            [elsewhere.to_string_lossy()],
        )
        .unwrap();
    let busy = w.thread();
    w.running("busy", &busy);
    assert!(forget(&w.store, &w.agents, &w.project).is_err());
    assert!(copy.root.exists());
    w.end("busy", "done", "none");
    // The project's own folder is gone, so Git cannot help.
    w.sql("UPDATE workspaces SET path = path || '-moved'");
    forget(&w.store, &w.agents, &w.project).unwrap();
    assert!(!copy.root.exists());
    assert!(elsewhere.exists(), "only Nagi's own folders are removed");
}
