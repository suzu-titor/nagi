//! Browse, Research and Build each have their own conversations.
use super::*;
use Origin::*;

const PLACES: [Origin; 3] = [Browse, Research, Build];

/// A database as an earlier version left it, with `rows` in it.
fn from_before(schema: usize, rows: &str) -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    let old = rusqlite::Connection::open(&path).unwrap();
    old.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    for sql in &crate::store::MIGRATIONS[..schema] {
        old.execute_batch(sql).unwrap();
    }
    old.pragma_update(None, "user_version", schema as i64)
        .unwrap();
    old.execute_batch(rows).unwrap();
    drop(old);
    let store = Store::open(&path).unwrap();
    (dir, store)
}

const ROWS: &str = "
    INSERT INTO workspaces VALUES ('w', 'Project', 'C:/p', 1, 1, 1);
    INSERT INTO workspaces VALUES ('v', 'Other', 'C:/v', 1, 1, 1);
    INSERT INTO workspaces VALUES ('b', 'Browsing', NULL, 0, 1, 1);
    INSERT INTO threads (id, workspace_id, title, parent_thread_id, created_at, updated_at) VALUES
      ('read', 'w', 'Sources', NULL, 5, 10), ('built', 'w', 'Fix it', NULL, 5, 11),
      ('asked', 'v', 'What is it?', NULL, 5, 12), ('h1', 'w', 'Helper', 'read', 6, 6),
      ('h2', 'w', 'Helper', 'built', 6, 6);
    INSERT INTO agent_runs (id, thread_id, workspace_id, mode, provider, text, prompt, state,
      transcript, review, queued_at, started_at, ended_at)
    VALUES ('r1', 'built', 'w', 'build', 'claude', 'Go', 'Go', 'done',
        '[{\"kind\":\"text\",\"text\":\"Done.\"}]', 'accepted', 10, 11, 90),
      ('r2', 'read', 'w', 'ask', 'claude', 'Why?', 'Why?', 'done', '[]', 'none', 10, 11, 80);
    UPDATE threads SET pinned_at = 7 WHERE id = 'built';
    INSERT INTO sessions VALUES
      ('w', '{\"version\":1,\"layout\":\"build\",\"threadId\":\"read\"}', 1),
      ('v', '{\"version\":1,\"layout\":\"build\",\"threadId\":\"asked\"}', 1),
      ('b', '{\"version\":1,\"layout\":\"browse\",\"threadId\":null}', 1);";

fn origins(store: &Store) -> Vec<(String, Option<String>)> {
    let conn = store.conn();
    let mut all = conn
        .prepare("SELECT id, origin FROM threads ORDER BY id")
        .unwrap();
    let rows = all.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    rows.collect::<rusqlite::Result<_>>().unwrap()
}

fn session(store: &Store, id: &str) -> Value {
    store
        .conn()
        .query_row(
            "SELECT state FROM sessions WHERE workspace_id = ?1",
            [id],
            |r| r.get::<_, String>(0),
        )
        .map(|s| serde_json::from_str(&s).unwrap())
        .unwrap()
}

#[test]
fn an_upgrade_from_0_3_0_files_only_what_is_certain() {
    let research = format!(
        "{ROWS}
        INSERT INTO research (id, workspace_id, title, question, thread_id, created_at,
          updated_at, opened_at)
        VALUES ('q', 'w', 'Tides', 'Why?', 'read', 1, 1, 1);"
    );
    let (_dir, store) = from_before(9, &research);
    let text = |s: &str| Some(s.to_string());
    assert_eq!(
        origins(&store),
        [
            ("asked".into(), None),
            // Something was built in it, which proves nothing.
            ("built".into(), None),
            ("h1".into(), text("research")),
            ("h2".into(), None),
            ("read".into(), text("research")),
        ]
    );
    // The open conversation is remembered where it belongs, or where it was shown last.
    let w = session(&store, "w");
    assert_eq!(w["talks"]["research"]["threadId"], "read");
    assert!(w["talks"].get("build").is_none() && w.get("threadId").is_none());
    let v = session(&store, "v");
    assert_eq!(v["talks"]["build"]["threadId"], "asked");
    assert!(session(&store, "b").get("talks").is_none());

    let agents = Agents::new(Default::default(), |_| {});
    let rail = rail::load(&store, &agents).unwrap();
    let built = rail.threads.iter().find(|t| t.thread.id == "built");
    assert!(built.unwrap().pinned, "a favorite stays one");
    let shown = threads::open_thread(&store, &agents, "w", "built").unwrap();
    assert_eq!((shown.runs.len(), &*shown.runs[0].review), (1, "accepted"));
    // Whoever opens one of these finds Ask, until they choose otherwise.
    assert_eq!(shown.draft.mode, "ask");
}

#[test]
fn an_upgrade_from_before_research_keeps_every_conversation_unfiled() {
    let (_dir, store) = from_before(7, ROWS);
    let all = origins(&store);
    assert_eq!(all.len(), 5);
    assert!(all.iter().all(|(_, origin)| origin.is_none()));
    assert_eq!(session(&store, "w")["talks"]["build"]["threadId"], "read");
}

#[test]
fn an_origin_is_one_of_three_and_nothing_else() {
    for (word, origin) in [("browse", Browse), ("research", Research), ("build", Build)] {
        assert_eq!(
            serde_json::from_value::<Origin>(json!(word)).unwrap(),
            origin
        );
        assert_eq!(json!(origin), word);
    }
    for word in [
        json!("Build"),
        json!("ask"),
        json!(""),
        json!(null),
        json!(1),
    ] {
        assert!(serde_json::from_value::<Origin>(word).is_err());
    }
    let w = World::new();
    let t = w.thread();
    let odd = w
        .store
        .conn()
        .execute("UPDATE threads SET origin = 'ask' WHERE id = ?1", [&t]);
    assert!(odd.is_err());
}

#[test]
fn every_conversation_starts_with_ask_wherever_it_is_made_filed_or_copied() {
    let w = World::new();
    for origin in PLACES {
        let t = threads::create_thread(&w.store, &w.project, origin).unwrap();
        assert_eq!(t.origin, Some(origin));
        w.past(&format!("r-{}", t.id), &t.id);
        assert_eq!(w.shown(&t.id).draft.mode, "ask");
        for to in PLACES {
            threads::set_origin(&w.store, &t.id, Some(to)).unwrap();
            assert_eq!(w.shown(&t.id).draft.mode, "ask");
            let copy = threads::copy_thread(&w.store, &t.id, to, None).unwrap();
            assert_eq!(w.shown(&copy.id).draft.mode, "ask");
        }
        // Even a draft that cannot be read does not build in one that was for reading.
        threads::set_origin(&w.store, &t.id, Some(origin)).unwrap();
        w.sql(&format!(
            "UPDATE threads SET draft = '{{}}' WHERE id = '{}'",
            t.id
        ));
        let mode = if origin == Build { "build" } else { "ask" };
        assert_eq!(w.shown(&t.id).draft.mode, mode);
    }
}

#[test]
fn an_origin_gives_no_right_to_a_project_that_is_not_trusted() {
    let w = World::new();
    w.sql("UPDATE workspaces SET trusted = 0");
    let t = threads::create_thread(&w.store, &w.project, Browse).unwrap();
    let filed = threads::set_origin(&w.store, &t.id, Some(Build)).unwrap();
    // What `agent_start` asks for before anything else.
    assert!(project_root(&w.store, &filed.workspace_id).is_ok());
    assert!(require_trusted(&w.store, &filed.workspace_id).is_err());

    let browsing = workspace::browsing(&w.store).unwrap().id;
    let loose = threads::create_thread(&w.store, &browsing, Browse).unwrap();
    threads::set_origin(&w.store, &loose.id, Some(Build)).unwrap();
    assert!(project_root(&w.store, &browsing).is_err());
}

#[test]
fn only_filing_changes_an_origin_and_helpers_follow() {
    let w = World::new();
    let t = threads::create_thread(&w.store, &w.project, Browse)
        .unwrap()
        .id;
    let helper = w.helper_thread(&t, None);
    let origin = |id: &str| threads::get_thread(&w.store, id).unwrap().origin;
    assert_eq!(origin(&helper), Some(Browse));

    w.past("a", &t);
    threads::rename_thread(&w.store, &t, "Named").unwrap();
    let thread = threads::get_thread(&w.store, &t).unwrap();
    threads::touch(&w.store.conn(), &thread, "More").unwrap();
    rail::mark(&w.store, &w.agents, &t, rail::Mark::Pin).unwrap();
    w.shown(&t);
    recover(&w.store).unwrap();
    w.sql("INSERT INTO workspaces VALUES ('other', 'Other', 'C:\\x', 0, 1, 1)");
    threads::move_thread(&w.store, &w.agents, &t, "other").unwrap();
    assert_eq!(origin(&t), Some(Browse));

    threads::set_origin(&w.store, &t, Some(Build)).unwrap();
    assert_eq!((origin(&t), origin(&helper)), (Some(Build), Some(Build)));
    assert!(threads::set_origin(&w.store, &helper, Some(Browse)).is_err());
    // Taking back the filing of one from before leaves it unfiled again.
    threads::set_origin(&w.store, &t, None).unwrap();
    assert_eq!((origin(&t), origin(&helper)), (None, None));
    assert!(threads::set_origin(&w.store, "nowhere", Some(Build)).is_err());
}

#[test]
fn a_copy_has_the_earlier_messages_and_nothing_that_runs_or_waits() {
    let w = World::new();
    let t = threads::create_thread(&w.store, &w.project, Browse)
        .unwrap()
        .id;
    threads::rename_thread(&w.store, &t, "Tides").unwrap();
    w.past("one", &t);
    w.open("two", &t, &[("a.txt", "new\n")]);
    w.sql(
        "UPDATE agent_runs SET earlier = '[\"one\"]', target = '{}', asks = 1,
           transcript = '[{\"kind\":\"text\",\"text\":\"Shall I?\"}]' WHERE id = 'two'",
    );
    let helper = w.helper_thread(&t, Some("two"));
    w.past("help", &helper);
    w.running("three", &t);
    let draft = ThreadDraft {
        text: "Half a thought".into(),
        ..ThreadDraft::empty("build")
    };
    threads::save_draft(&w.store, &t, &draft).unwrap();

    let copy = threads::copy_thread(&w.store, &t, Build, None).unwrap();
    assert_eq!((copy.title.as_str(), copy.origin), ("Tides", Some(Build)));
    let shown = w.shown(&copy.id);
    let from = shown.copied_from.unwrap();
    assert_eq!((from.thread_id, from.title.as_str()), (t.clone(), "Tides"));
    assert_eq!((shown.draft.text.as_str(), shown.helpers.len()), ("", 0));
    let [one, two] = &shown.runs[..] else {
        panic!("the two that ended")
    };
    assert_eq!(two.earlier, std::slice::from_ref(&one.id));
    assert!(two.id != "two" && two.target.is_none() && !two.transcript.is_empty());
    assert_eq!((&*one.review, &*two.review), ("none", "elsewhere"));
    // Nothing to decide, answer or notice in the copy, and the original is as it was.
    let listed = w.listed(&copy.id);
    assert!(!listed.review_open && !listed.asks && !listed.unread && !listed.needs_answer);
    threads::delete_thread(&w.store, &w.agents, &copy.id).unwrap();
    assert_eq!(w.review("two"), "open");
    assert_eq!(w.shown(&t).draft.text, "Half a thought");
    assert_eq!(
        threads::get_thread(&w.store, &t).unwrap().origin,
        Some(Browse)
    );
    w.end("three", "done", "none");
}

#[test]
fn a_copy_outlives_the_conversation_it_came_from_and_may_go_into_a_project() {
    let w = World::new();
    let browsing = workspace::browsing(&w.store).unwrap().id;
    let t = threads::create_thread(&w.store, &browsing, Browse)
        .unwrap()
        .id;
    w.past("one", &t);
    let copy = |to: Option<&str>| threads::copy_thread(&w.store, &t, Build, to);
    assert!(copy(None).unwrap().temporary);
    assert!(copy(Some("nowhere")).is_err());
    let kept = copy(Some(&w.project)).unwrap();
    assert_eq!(
        (kept.workspace_id.as_str(), kept.temporary),
        (&*w.project, false)
    );
    assert_eq!(w.shown(&kept.id).runs[0].workspace_id, w.project);
    let inside = w.thread();
    assert!(threads::copy_thread(&w.store, &inside, Browse, Some(&browsing)).is_err());

    // What was asked without a project goes with a restart. Its copy does not.
    recover(&w.store).unwrap();
    assert!(threads::get_thread(&w.store, &t).is_err());
    let shown = w.shown(&kept.id);
    assert!(shown.copied_from.is_none());
    assert_eq!(shown.runs.len(), 1);
}

#[test]
fn opening_a_non_build_conversation_forces_ask_even_if_draft_was_saved_as_build() {
    let w = World::new();
    for origin in [Browse, Research] {
        let t = threads::create_thread(&w.store, &w.project, origin)
            .unwrap()
            .id;
        let mut draft = threads::ThreadDraft::empty("build");
        draft.text = "Saved while picking build".into();
        threads::save_draft(&w.store, &t, &draft).unwrap();
        let opened = w.shown(&t);
        assert_eq!(opened.draft.mode, "ask");
        assert_eq!(opened.draft.text, "Saved while picking build");
    }
    // An unfiled Earlier conversation also opens in Ask.
    let earlier = threads::create_thread(&w.store, &w.project, Browse)
        .unwrap()
        .id;
    threads::set_origin(&w.store, &earlier, None).unwrap();
    let draft = threads::ThreadDraft::empty("build");
    threads::save_draft(&w.store, &earlier, &draft).unwrap();
    assert_eq!(w.shown(&earlier).draft.mode, "ask");
}
