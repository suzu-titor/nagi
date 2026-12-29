//! What the person marks in the list of conversations, and what it shows.
use super::*;
use crate::store::now_ms;
use rail::{mark, Mark};

const DAY: i64 = 24 * 60 * 60 * 1000;

impl World {
    fn mark(&self, thread: &str, how: Mark) -> Result<String> {
        mark(&self.store, &self.agents, thread, how)
    }

    fn rail(&self) -> rail::Rail {
        rail::load(&self.store, &self.agents).unwrap()
    }

    fn in_rail(&self, thread: &str) -> ThreadSummary {
        let mut threads = self.rail().threads.into_iter();
        threads.find(|t| t.thread.id == thread).unwrap()
    }

    /// A build that says this and ends well.
    fn says(&self, id: &str, thread: &str, text: &str) {
        self.running(id, thread);
        self.agents.push(id, Item::Text { text: text.into() });
        self.end(id, "done", "none");
    }

    fn quiet_for(&self, thread: &str, days: i64) {
        let then = now_ms() - days * DAY;
        self.sql(&format!(
            "UPDATE threads SET updated_at = {then}, seen_at = {then} WHERE id = '{thread}';
             UPDATE agent_runs SET ended_at = {then} WHERE thread_id = '{thread}';"
        ));
    }
}

#[test]
fn a_conversation_from_before_is_neither_new_nor_settled() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    let old = rusqlite::Connection::open(&path).unwrap();
    old.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    for sql in &crate::store::MIGRATIONS[..6] {
        old.execute_batch(sql).unwrap();
    }
    old.pragma_update(None, "user_version", 6).unwrap();
    old.execute_batch(
        "INSERT INTO workspaces VALUES ('w', 'Project', 'C:/p', 1, 1, 1);
         INSERT INTO threads (id, workspace_id, title, draft, created_at, updated_at)
         VALUES ('t', 'w', 'Old one', '{\"text\":\"Half a thought\",\"attachments\":[],
           \"mode\":\"build\",\"provider\":null,\"model\":null,\"helpers\":false,\"left\":[],
           \"withReading\":false}', 5, 10);
         INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt,
           state, transcript, queued_at, started_at, ended_at)
         VALUES ('r', 't', 'w', 'build', 'claude', 'Go', 'Go', 'done',
           '[{\"kind\":\"text\",\"text\":\"Shall I?\"}]', 10, 11, 90);",
    )
    .unwrap();
    drop(old);
    let store = Store::open(&path).unwrap();
    let agents = Agents::new(Default::default(), |_| {});
    let rail = rail::load(&store, &agents).unwrap();
    let [t] = &rail.threads[..] else {
        panic!("one conversation")
    };
    assert_eq!((t.thread.title.as_str(), t.active_at), ("Old one", 90));
    assert!(!t.unread && !t.asks && !t.pinned && !t.settled && !t.archived);
    assert_eq!(
        (t.branch.as_deref(), t.provider.as_deref()),
        (None, Some("claude"))
    );
    let shown = threads::open_thread(&store, &agents, "w", "t").unwrap();
    assert_eq!(shown.draft.text, "Half a thought");
    // The draft was read as it is, not repaired: that would turn helpers on.
    assert!(!shown.draft.helpers && shown.draft.effort.is_none());
    assert_eq!((shown.runs.len(), &shown.runs[0].effort), (1, &None));
}

#[test]
fn what_ended_is_new_until_it_was_seen() {
    let w = World::new();
    let t = w.thread();
    assert!(!w.in_rail(&t).unread);
    w.running("a", &t);
    assert!(!w.in_rail(&t).unread, "nothing has ended yet");
    w.end("a", "done", "none");
    assert!(w.in_rail(&t).unread);
    std::thread::sleep(Duration::from_millis(3));
    w.mark(&t, Mark::Seen).unwrap();
    assert!(!w.in_rail(&t).unread);
    w.mark(&t, Mark::Unread).unwrap();
    assert!(w.in_rail(&t).unread);
    w.mark(&t, Mark::Seen).unwrap();
    // The person stopped this one, so it is no news.
    w.running("b", &t);
    w.end("b", "cancelled", "none");
    assert!(!w.in_rail(&t).unread);
}

#[test]
fn a_build_that_ends_with_a_question_waits_for_the_person() {
    let w = World::new();
    let t = w.thread();
    w.says("a", &t, "I see two ways. **Which one do you want?**");
    assert!(w.in_rail(&t).asks);
    w.says("b", &t, "Done. All tests pass.");
    assert!(!w.in_rail(&t).asks);
}

#[test]
fn a_settled_conversation_comes_back_by_hand_or_with_a_new_message() {
    let w = World::new();
    let t = w.thread();
    w.mark(&t, Mark::Pin).unwrap();
    assert!(w.in_rail(&t).pinned);
    w.mark(&t, Mark::Settle).unwrap();
    let now = w.in_rail(&t);
    assert!(now.settled && !now.pinned && !now.archived);
    w.mark(&t, Mark::Restore).unwrap();
    assert!(!w.in_rail(&t).settled);

    w.mark(&t, Mark::Archive).unwrap();
    assert!(w.in_rail(&t).archived);
    let thread = threads::get_thread(&w.store, &t).unwrap();
    threads::touch(&w.store.conn(), &thread, "One more thing").unwrap();
    let now = w.in_rail(&t);
    assert!(!now.archived && !now.settled);
    // All of it is on disk, not only in memory.
    w.mark(&t, Mark::Settle).unwrap();
    recover(&w.store).unwrap();
    let again = Store::open(&w.at("data/nagi.db")).unwrap();
    let agents = Agents::new(Default::default(), |_| {});
    assert!(rail::load(&again, &agents).unwrap().threads[0].settled);
}

#[test]
fn nothing_that_works_or_waits_for_a_decision_is_settled_or_archived() {
    let w = World::new();
    let (busy, undecided) = (w.thread(), w.thread());
    w.running("busy", &w.helper_thread(&busy, None));
    w.open("open", &undecided, &[("a.txt", "x")]);
    for how in [Mark::Settle, Mark::Archive] {
        assert!(w.mark(&busy, how).is_err());
        assert!(w.mark(&undecided, how).is_err());
    }
    let helper = w.helper_thread(&undecided, None);
    assert!(w.mark(&helper, Mark::Pin).is_err());
    assert!(w.mark("nowhere", Mark::Pin).is_err());
}

#[test]
fn quiet_conversations_are_settled_only_if_the_person_wants_that() {
    let w = World::new();
    let names = ["quiet", "recent", "pinned", "unseen", "undecided", "unused"];
    let ids = names.map(|_| w.thread());
    let [quiet, recent, pinned, unseen, undecided, unused] = &ids;
    for (name, id) in names.iter().zip(&ids).take(4) {
        w.past(name, id);
    }
    w.open("undecided", undecided, &[("a.txt", "x")]);
    ids.iter().for_each(|id| w.quiet_for(id, 8));
    w.quiet_for(recent, 6);
    w.mark(pinned, Mark::Pin).unwrap();
    w.sql(&format!(
        "UPDATE threads SET seen_at = 0 WHERE id = '{unseen}'"
    ));

    assert!(w.rail().threads.iter().all(|t| !t.settled));
    w.agents.follow(&json!({ "ai": { "settleAfterDays": 7 } }));
    let settled = |id: &str| w.in_rail(id).settled;
    assert!(settled(quiet));
    for id in [recent, pinned, unseen, undecided, unused] {
        assert!(!settled(id));
    }
    // Taking it back is activity too.
    w.mark(quiet, Mark::Restore).unwrap();
    assert!(!settled(quiet));
}

#[test]
fn the_list_has_every_project_with_its_branch_and_look() {
    let w = World::new();
    let t = w.thread();
    w.past("a", &t);
    w.sql("UPDATE agent_runs SET branch = 'topic', model = 'opus'");
    w.helper_thread(&t, None);
    let browsing = workspace::browsing(&w.store).unwrap().id;
    threads::create_thread(&w.store, &browsing, Origin::Browse).unwrap();
    w.sql("INSERT INTO workspaces VALUES ('gone', 'Gone', 'C:/not/there', 1, 1, 0)");
    let elsewhere = threads::create_thread(&w.store, "gone", Origin::Build)
        .unwrap()
        .id;

    let rail = w.rail();
    let ids: Vec<_> = rail.projects.iter().map(|p| &*p.workspace_id).collect();
    assert_eq!(ids, [&*w.project, "gone"]);
    assert_eq!(rail.projects[0].branch.as_deref(), Some("main"));
    assert_eq!(rail.projects[1].branch, None);
    assert_eq!(
        rail.threads.len(),
        2,
        "questions about pages are not projects"
    );
    let row = w.in_rail(&t);
    assert_eq!(
        (row.branch.as_deref(), row.model.as_deref()),
        (Some("topic"), Some("opus"))
    );
    assert_eq!((row.helpers, row.helpers_active), (1, 0));
    assert_eq!(w.in_rail(&elsewhere).thread.workspace_id, "gone");
}

#[test]
fn a_project_keeps_its_picture_until_it_leaves() {
    let w = World::new();
    let look = || w.rail().projects.remove(0);
    let set = |id: &str, bytes: &[u8]| {
        use base64::{engine::general_purpose::STANDARD, Engine};
        rail::set_logo(&w.store, id, Some(&STANDARD.encode(bytes)))
    };
    let png = b"\x89PNG\r\n\x1a\nrest";
    assert!(set(&w.project, b"<svg/>").is_err());
    assert!(set("../../evil", png).is_err());
    assert!(set(&w.project, &[&png[..], &vec![0; 300 * 1024]].concat()).is_err());
    assert_eq!(look().logo, None);
    set(&w.project, png).unwrap();
    assert!(look()
        .logo
        .unwrap()
        .starts_with("data:image/png;base64,iVBOR"));
    rail::set_logo(&w.store, &w.project, None).unwrap();
    assert_eq!(look().logo, None);
    set(&w.project, png).unwrap();
    forget(&w.store, &w.agents, &w.project).unwrap();
    assert_eq!(fs::read_dir(w.at("data/logos")).unwrap().count(), 0);
}

#[test]
fn a_conversation_is_found_by_what_was_written_in_it() {
    let world = World::new();
    let (lead, other) = (world.thread(), world.thread());
    let helper = world.helper_thread(&lead, None);
    world.past("a", &lead);
    world.past("b", &helper);
    world.past("c", &other);
    world.sql(
        r#"UPDATE agent_runs SET text = 'When is the Neap tide?' WHERE id = 'a';
           UPDATE agent_runs SET transcript =
             '[{"kind":"text","text":"The \"spring\" tide is 100% higher."},
               {"kind":"tool","name":"Read","detail":"gauge.txt"}]' WHERE id = 'b';"#,
    );
    let find = |words| threads::find_threads(&world.store, words).unwrap();
    assert_eq!(find("neap"), std::slice::from_ref(&lead));
    assert_eq!(
        find("tide SPRING neap"),
        std::slice::from_ref(&lead),
        "a helper's words too"
    );
    assert_eq!(find("100%"), std::slice::from_ref(&lead));
    assert!(find("neap_").is_empty());
    assert!(find("gauge").is_empty(), "not what a tool printed");
    assert!(find(" a ").is_empty());
}

#[test]
fn snoozed_conversations_wake_on_time_after_restart_and_on_early_events() {
    let w = World::new();
    let timed = w.thread();
    let indef = w.thread();
    let early_msg = w.thread();
    let early_fail = w.thread();
    let busy = w.thread();
    for id in [&timed, &indef, &early_msg, &early_fail] {
        w.past(id, id);
    }
    w.running("busy-run", &busy);

    let future = now_ms() + DAY;
    // Active runs and past times cannot be snoozed.
    assert!(rail::snooze(&w.store, &w.agents, &busy, Some(future)).is_err());
    assert!(rail::snooze(&w.store, &w.agents, &timed, Some(now_ms() - 1000)).is_err());

    rail::snooze(&w.store, &w.agents, &timed, Some(future)).unwrap();
    rail::snooze(&w.store, &w.agents, &indef, Some(-1)).unwrap();
    rail::snooze(&w.store, &w.agents, &early_msg, Some(future)).unwrap();
    rail::snooze(&w.store, &w.agents, &early_fail, Some(future)).unwrap();

    assert_eq!(w.in_rail(&timed).snoozed_until, Some(future));
    assert_eq!(w.in_rail(&indef).snoozed_until, Some(-1));

    // Waking manually clears snooze.
    rail::snooze(&w.store, &w.agents, &indef, None).unwrap();
    assert_eq!(w.in_rail(&indef).snoozed_until, None);

    // New message wakes early.
    let t_msg = threads::get_thread(&w.store, &early_msg).unwrap();
    threads::touch(&w.store.conn(), &t_msg, "Follow up").unwrap();
    assert_eq!(w.in_rail(&early_msg).snoozed_until, None);

    // Failed run wakes early and sets woke_at.
    w.running("fail-run", &early_fail);
    w.sql(&format!(
        "UPDATE threads SET snoozed_until = {future}, seen_at = 0 WHERE id = '{early_fail}'"
    ));
    w.end("fail-run", "failed", "none");
    let failed_row = w.in_rail(&early_fail);
    assert_eq!(failed_row.snoozed_until, None);
    assert!(failed_row.woke_at.is_some());

    // Simulate restart after snooze deadline passes.
    let past_wake = now_ms() - 5_000;
    w.sql(&format!(
        "UPDATE threads SET snoozed_until = {past_wake}, seen_at = 0 WHERE id = '{timed}'"
    ));
    recover(&w.store).unwrap();
    let reopened = Store::open(&w.at("data/nagi.db")).unwrap();
    let agents = Agents::new(Default::default(), |_| {});
    let loaded = rail::load(&reopened, &agents).unwrap();
    let woke_row = loaded
        .threads
        .iter()
        .find(|t| t.thread.id == timed)
        .unwrap();
    assert_eq!(woke_row.snoozed_until, None);
    assert_eq!(woke_row.woke_at, Some(past_wake));
    // Marking as seen clears the Woke badge.
    rail::mark(&reopened, &agents, &timed, Mark::Seen).unwrap();
    let seen_row = rail::load(&reopened, &agents)
        .unwrap()
        .threads
        .into_iter()
        .find(|t| t.thread.id == timed)
        .unwrap();
    assert_eq!(seen_row.woke_at, None);
}

#[test]
fn auto_settle_opt_out_and_snooze_prevent_automatic_settling() {
    let w = World::new();
    let normal = w.thread();
    let opted_out = w.thread();
    let snoozed = w.thread();
    for id in [&normal, &opted_out, &snoozed] {
        w.past(id, id);
        w.quiet_for(id, 10);
    }
    rail::set_auto_settle(&w.store, &opted_out, false).unwrap();
    rail::snooze(&w.store, &w.agents, &snoozed, Some(now_ms() + DAY)).unwrap();

    w.agents.follow(&json!({ "ai": { "settleAfterDays": 7 } }));
    assert!(w.in_rail(&normal).settled);
    assert!(!w.in_rail(&opted_out).settled);
    assert!(!w.in_rail(&opted_out).auto_settle);
    assert!(!w.in_rail(&snoozed).settled);
}

#[test]
fn reorder_saves_manual_order_and_pins_across_sections() {
    let w = World::new();
    let a = w.thread();
    let b = w.thread();
    rail::reorder(
        &w.store,
        &[b.clone(), a.clone()],
        Some(&rail::PinMove {
            thread_id: b.clone(),
            pinned: true,
        }),
    )
    .unwrap();
    assert!(w.in_rail(&b).pinned);
    assert_eq!(w.in_rail(&b).sort_order, Some(0.0));
    assert_eq!(w.in_rail(&a).sort_order, Some(100.0));
}

#[test]
fn project_defaults_create_and_clone_url_validation() {
    let w = World::new();
    let defaults = rail::ProjectDefaults {
        default_place: Some("worktree".into()),
        default_provider: Some("claude".into()),
        default_model: Some("opus".into()),
        default_permission: Some("edits".into()),
    };
    rail::set_project_settings(&w.store, &w.project, &defaults).unwrap();
    let look = w.rail().projects.into_iter().next().unwrap();
    assert_eq!(look.default_place.as_deref(), Some("worktree"));
    assert_eq!(look.default_provider.as_deref(), Some("claude"));
    assert_eq!(look.default_model.as_deref(), Some("opus"));
    assert_eq!(look.default_permission.as_deref(), Some("edits"));

    let bad = rail::ProjectDefaults {
        default_place: Some("invalid".into()),
        default_provider: None,
        default_model: None,
        default_permission: None,
    };
    assert!(rail::set_project_settings(&w.store, &w.project, &bad).is_err());

    // Create a new project folder with git init, README.md, and initial commit.
    let parent = tempfile::tempdir().unwrap();
    let created =
        rail::create_project(&w.store, &parent.path().to_string_lossy(), "fresh-app").unwrap();
    assert_eq!(created.name, "fresh-app");
    assert!(!created.trusted);
    let created_path = PathBuf::from(created.path.unwrap());
    assert!(created_path.join("README.md").is_file());
    assert_eq!(git::branch_name(&created_path).as_deref(), Some("main"));
    // Duplicate name fails.
    assert!(rail::create_project(&w.store, &parent.path().to_string_lossy(), "fresh-app").is_err());
    // Invalid names fail.
    assert!(rail::create_project(&w.store, &parent.path().to_string_lossy(), "../escape").is_err());

    // One for a build finds a free name, is a plain folder in the given place, and is trusted.
    let base = parent.path().join("Nagi");
    let made = |name: &str| rail::new_project(&w.store, &base, name).unwrap();
    let first = made("Herb: planner?");
    assert_eq!((first.name.as_str(), first.trusted), ("Herb planner", true));
    assert_eq!(made("Herb planner").name, "Herb planner 2");
    assert_eq!(made("  ../..  ").name, "New project");
    assert_eq!(made("con").name, "con project");
    for w in [&first, &made("..\\escape")] {
        let path = PathBuf::from(w.path.clone().unwrap());
        assert_eq!(path.parent().unwrap().file_name().unwrap(), "Nagi");
        assert!(path.join("README.md").is_file());
    }

    // Clone URL validation: only https and ssh allowed.
    assert!(rail::validate_clone_url("https://github.com/owner/repo.git").is_ok());
    assert!(rail::validate_clone_url("ssh://git@github.com/owner/repo.git").is_ok());
    assert!(rail::validate_clone_url("git@github.com:owner/repo.git").is_ok());
    for rejected in [
        "http://github.com/owner/repo.git",
        "file:///C:/repo",
        "ext::sh -c evil",
        "--upload-pack=evil",
        "C:\\local\\repo",
        "https://github.com/owner/repo with spaces",
        "",
    ] {
        assert!(
            rail::validate_clone_url(rejected).is_err(),
            "should reject {rejected}"
        );
    }
}
