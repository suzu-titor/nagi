//! Undecided changes: what is shown, and that one decision wins.
use super::*;
#[cfg(windows)]
use script::*;
use std::collections::HashMap;

fn accept(w: &World, id: &str, paths: &[&str]) -> Result<()> {
    let paths: Vec<_> = paths.iter().map(|p| p.to_string()).collect();
    review::accept(&w.store, &w.agents, id, &paths).map(|_| ())
}

#[cfg_attr(not(windows), allow(dead_code))]
fn reject(w: &World, id: &str) -> Result<()> {
    review::reject(&w.store, &w.agents, id).map(|_| ())
}

fn proposed(w: &World, id: &str) -> Vec<String> {
    let files = review::proposal(&w.store, &w.agents, id).unwrap().files;
    files.into_iter().map(|f| f.path).collect()
}

#[test]
fn adding_changes_leaves_staging_stash_and_the_persons_edits_alone() {
    let w = World::new();
    let (t, other) = (w.thread(), w.thread());
    fs::write(w.root.join("staged.txt"), "staged\n").unwrap();
    git_cmd(&w.root, &["add", "staged.txt"]);
    fs::write(w.root.join("stashed.txt"), "stashed\n").unwrap();
    git_cmd(&w.root, &["stash", "push", "-qu", "--", "stashed.txt"]);
    let agent = LINES.replacen('1', "AGENT", 1);
    w.open(
        "run",
        &t,
        &[("a.txt", &agent), ("b.txt", &agent), ("new.txt", "new\n")],
    );
    w.open("other", &other, &[("a.txt", "different\n")]);
    // An edit far away still fits. One in the same place does not.
    fs::write(w.root.join("a.txt"), LINES.replace('8', "MINE")).unwrap();
    fs::write(w.root.join("b.txt"), LINES.replacen('1', "MINE", 1)).unwrap();
    let index = fs::read(w.root.join(".git/index")).unwrap();
    let stash = git_cmd(&w.root, &["stash", "list"]);

    let files = review::proposal(&w.store, &w.agents, "run").unwrap().files;
    let files: HashMap<_, _> = files.iter().map(|f| (&*f.path, f)).collect();
    assert_eq!(files["a.txt"].fit, "changed");
    assert_eq!(files["a.txt"].also_in, ["other"]);
    assert_eq!(files["b.txt"].fit, "conflict");
    assert_eq!(files["new.txt"].fit, "clean");
    assert!(files["new.txt"].also_in.is_empty());

    assert!(accept(&w, "run", &["a.txt", "b.txt"]).is_err());
    assert!(
        !read(w.root.join("a.txt")).contains("AGENT"),
        "all or nothing"
    );
    assert!(
        accept(&w, "run", &["staged.txt"]).is_err(),
        "it proposed no such change"
    );
    assert!(accept(&w, "run", &["../outside.txt"]).is_err());
    assert_eq!(w.review("run"), "open");

    accept(&w, "run", &["a.txt", "new.txt"]).unwrap();
    assert_eq!(read(w.root.join("a.txt")), agent.replace('8', "MINE"));
    assert_eq!(read(w.root.join("new.txt")), "new\n");
    assert_eq!(read(w.root.join("b.txt")), LINES.replacen('1', "MINE", 1));
    assert_eq!(fs::read(w.root.join(".git/index")).unwrap(), index);
    assert_eq!(git_cmd(&w.root, &["stash", "list"]), stash);
    let run = &w.shown(&t).runs[0];
    assert_eq!((&*run.review, run.accepted_paths.len()), ("accepted", 2));
    assert!(!w.at("data/runs/run").exists());
}

#[cfg(windows)]
#[test]
fn a_next_message_carries_on_in_the_same_copy_or_gives_it_back() {
    let w = World::new();
    let (t, other) = (w.thread(), w.thread());
    w.open("first", &t, &[("first.txt", "one\n")]);
    let next = |thread: &str, cli: PathBuf| {
        let mut request = w.build(thread, Provider::Codex, cli);
        request.continue_run_id = Some("first".into());
        start_build(&w.core, request)
    };
    assert!(next(&other, w.at("missing.exe")).is_err());
    let failed = next(&t, w.at("missing.exe")).unwrap();
    assert_eq!(w.ended(&failed).0, "failed");
    assert_eq!(w.review("first"), "open");
    assert_eq!(proposed(&w, "first"), ["first.txt"]);

    let second = next(&t, w.script(&["echo two>second.txt", CODEX_DONE])).unwrap();
    assert_eq!(w.ended(&second), ("done".into(), None, "open".into()));
    assert_eq!(w.review("first"), "continued");
    assert_eq!(proposed(&w, &second), ["first.txt", "second.txt"]);
    assert!(next(&t, w.at("missing.exe")).is_err(), "already carried on");
}

#[cfg(windows)]
#[test]
fn only_one_decision_wins() {
    let w = World::new();
    for n in 0..3 {
        let (t, id, file) = (w.thread(), format!("run-{n}"), format!("race-{n}.txt"));
        w.open(&id, &t, &[(&file, "agent\n")]);
        let mut request = w.build(&t, Provider::Codex, w.script(&[CODEX_DONE]));
        request.continue_run_id = Some(id.clone());
        let won = std::thread::scope(|s| {
            let tries = [
                s.spawn(|| accept(&w, &id, &[&file]).is_ok()),
                s.spawn(|| reject(&w, &id).is_ok()),
                s.spawn(|| start_build(&w.core, request).is_ok()),
            ];
            tries.map(|t| t.join().unwrap())
        });
        let review = w.review(&id);
        let expected = match won {
            [true, false, false] => "accepted",
            [false, true, false] => "rejected",
            [false, false, true] => "continued",
            _ => panic!("{won:?}"),
        };
        assert_eq!(review, expected);
        assert_eq!(w.root.join(&file).exists(), review == "accepted");
    }
}

#[test]
fn proposals_can_be_opened_side_by_side() {
    let w = World::new();
    for id in ["one", "two"] {
        w.open(id, &w.thread(), &[("shared.txt", id)]);
    }
    std::thread::scope(|s| {
        for (id, other) in [("one", "two"), ("two", "one")].repeat(3) {
            let w = &w;
            s.spawn(move || {
                let files = review::proposal(&w.store, &w.agents, id).unwrap().files;
                assert_eq!((files.len(), &*files[0].also_in[0]), (1, other));
            });
        }
    });
}

#[cfg(windows)]
#[test]
fn a_path_that_leaves_the_project_does_not_fit_and_a_lost_project_can_be_tidied() {
    let w = World::new();
    let t = w.thread();
    let copy = w.open(
        "run",
        &t,
        &[("ok.txt", "good\n"), ("escape/bad.txt", "bad\n")],
    );
    let outside = w.at("outside");
    fs::create_dir(&outside).unwrap();
    let made = quiet(Path::new("cmd"))
        .args(["/C", "mklink", "/J"])
        .arg(plain(&w.root.join("escape")))
        .arg(plain(&outside))
        .output()
        .unwrap();
    assert!(made.status.success());
    let files = review::proposal(&w.store, &w.agents, "run").unwrap().files;
    let fits: Vec<_> = files.iter().map(|f| (&*f.path, f.fit)).collect();
    assert_eq!(fits, [("escape/bad.txt", "conflict"), ("ok.txt", "clean")]);
    assert!(accept(&w, "run", &["escape/bad.txt"]).is_err());
    assert!(!outside.join("bad.txt").exists());

    w.sql("UPDATE workspaces SET path = path || '-moved'");
    reject(&w, "run").unwrap();
    assert_eq!(w.review("run"), "rejected");
    assert!(!copy.root.exists());
}

#[cfg(windows)]
#[test]
fn a_copy_that_was_deleted_by_hand_is_explained_and_can_be_discarded() {
    let w = World::new();
    let t = w.thread();
    let copy = w.open("run", &t, &[("new.txt", "new\n")]);
    fs::remove_dir_all(&copy.root).unwrap();
    let problem = |r: Result<()>| r.unwrap_err().to_string();
    let shown = review::proposal(&w.store, &w.agents, "run").map(|_| ());
    assert!(problem(shown).contains("is gone. Discard them"));
    assert!(problem(accept(&w, "run", &["new.txt"])).contains("is gone"));
    let mut next = w.build(&t, Provider::Codex, PathBuf::new());
    next.continue_run_id = Some("run".into());
    assert!(problem(start_build(&w.core, next).map(|_| ())).contains("is gone"));
    reject(&w, "run").unwrap();
    assert_eq!(git_cmd(&w.root, &["worktree", "list"]).lines().count(), 1);

    // The same while the agent still works in it.
    let (ready, go) = (w.at("ready"), w.at("go"));
    let cli = w.script(&[&tells_bridge(&ready), "cd ..", &until(&go), DONE]);
    let run = start_build(&w.core, w.build(&w.thread(), Provider::Claude, cli)).unwrap();
    let folder = Bridge::of(&ready).folder;
    eventually("the folder can go", || {
        fs::remove_dir_all(&folder).is_ok() || !folder.exists()
    });
    fs::write(&go, "").unwrap();
    let (state, message, review) = w.ended(&run);
    assert_eq!((&*state, &*review), ("failed", "none"));
    assert!(message.unwrap().contains("nothing to review"));
}

#[test]
fn an_agent_cannot_make_nagi_run_programs_through_its_copy() {
    let w = World::new();
    let copy = w.open("run", &w.thread(), &[("new.txt", "new\n")]);
    let (trap, ran) = (copy.root.join("trap"), w.at("ran"));
    git_cmd(&copy.root, &["init", "-q", "trap"]);
    let ran_name = ran.to_string_lossy().replace('\\', "/");
    git_cmd(
        &trap,
        &[
            "config",
            "filter.trap.clean",
            &format!("sh -c 'echo x > \"{ran_name}\"; cat'"),
        ],
    );
    fs::create_dir_all(trap.join(".git/info")).unwrap();
    fs::write(trap.join(".git/info/attributes"), "* filter=trap\n").unwrap();
    fs::write(copy.root.join(".git"), "gitdir: trap/.git\n").unwrap();
    git_cmd(&copy.root, &["add", "new.txt"]);
    assert!(
        ran.exists(),
        "the trap works for anyone who trusts the copy"
    );
    fs::remove_file(&ran).unwrap();

    assert!(proposed(&w, "run").contains(&"new.txt".into()));
    let index = w.at("data/runs/x.index");
    review::share(&w.store, &w.agents, &w.project, "run", &index).unwrap();
    git::changed_paths_readonly(&copy).unwrap();
    accept(&w, "run", &["new.txt"]).unwrap();
    assert_eq!(read(w.root.join("new.txt")), "new\n");
    assert!(!ran.exists());
}

#[test]
fn a_decision_that_could_not_be_saved_can_be_made_again() {
    let w = World::new();
    let copy = w.open(
        "run",
        &w.thread(),
        &[("a.txt", "agent\n"), ("new.txt", "new\n")],
    );
    w.sql("CREATE TRIGGER full BEFORE UPDATE ON agent_runs BEGIN SELECT RAISE(ABORT, 'full'); END");
    let paths = ["a.txt", "new.txt"];
    let problem = accept(&w, "run", &paths).unwrap_err().to_string();
    assert!(
        problem.contains("The files are in your project"),
        "{problem}"
    );
    assert_eq!(read(w.root.join("a.txt")), "agent\n");
    assert!(copy.root.exists());
    w.sql("DROP TRIGGER full");
    accept(&w, "run", &paths).unwrap();
    assert_eq!(
        (w.review("run"), read(w.root.join("a.txt"))),
        ("accepted".into(), "agent\n".into())
    );
}

#[test]
fn a_leads_changes_wait_until_its_helpers_are_done() {
    let w = World::new();
    let t = w.thread();
    let copy = w.open("lead", &t, &[("lead.txt", "lead\n")]);
    w.live("lead", Some(&copy));
    let helper = w.helper_thread(&t, Some("lead"));
    w.running("helper", &helper);
    assert!(accept(&w, "lead", &["lead.txt"]).is_err(), "it still runs");
    w.end("lead", "done", "open");
    assert!(accept(&w, "lead", &["lead.txt"]).is_err());
    w.end("helper", "done", "open");
    accept(&w, "lead", &["lead.txt"]).unwrap();
    assert_eq!(
        (w.review("lead"), w.review("helper")),
        ("accepted".into(), "open".into())
    );
}
