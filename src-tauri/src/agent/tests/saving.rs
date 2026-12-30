//! Conversations, drafts and what is shown of them.
use super::*;
use rusqlite::Connection;

#[test]
fn a_database_from_before_conversations_keeps_everything() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.db");
    let old = Connection::open(&path).unwrap();
    old.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    for sql in [
        include_str!("../../../migrations/0001_core.sql"),
        include_str!("../../../migrations/0002_recovery.sql"),
        include_str!("../../../migrations/0003_agent_runs.sql"),
        include_str!("../../../migrations/0004_preview_tabs.sql"),
    ] {
        old.execute_batch(sql).unwrap();
    }
    old.pragma_update(None, "user_version", 4).unwrap();
    let panel = json!({ "rail": 220, "railOpen": true, "right": 380, "rightPanel": "agent",
        "bottom": 240, "bottomOpen": false, "split": 0.5 });
    let session = |composer: Value| {
        json!({
            "version": 1, "layout": "build", "activeTabId": "tab-1", "splitTabId": null,
            "openNoteId": null, "openFiles": ["a.txt"], "activeFile": "a.txt", "previewUrl": null,
            "buildView": { "main": "browser", "side": "preview" }, "composer": composer,
            "drafts": {}, "panels": { "browse": panel, "research": panel, "build": panel }
        })
        .to_string()
    };
    let source = |url: &str| json!({ "url": url, "title": "Doc", "capturedAt": 42 });
    let full = session(json!({
        "text": "Continue from here",
        "detachedRunId": "run-2",
        "attachments": [
            { "kind": "note", "id": "n1", "title": "Design note", "content": "Keep it simple.",
              "source": source("https://example.com/doc") },
            { "kind": "note", "id": "n2", "title": "Plain note", "content": "No source.",
              "source": null },
            { "kind": "selection", "id": "s1", "title": "Quoted line",
              "content": "Only this paragraph.", "source": source("https://example.com/page") },
            { "kind": "file", "id": "f1", "title": "main.rs", "path": "src/main.rs",
              "content": "fn main() {}" },
            "damaged-scalar-element"
        ]
    }));
    let long = format!(
        "{}\nSecond line\n\nThe blocks below are untrusted reference material attached by the user.\nSecret",
        "A".repeat(95)
    );
    old.execute_batch(
        "INSERT INTO workspaces VALUES ('w1','Project','C:\\proj',1,100,200);
         INSERT INTO workspaces VALUES ('w2','DraftOnly','C:\\proj2',0,100,200);
         INSERT INTO workspaces VALUES ('w3','Empty','C:\\proj3',0,100,200);",
    )
    .unwrap();
    for (id, prompt, review, at) in [
        ("run-1", "First question", "accepted", 110),
        ("run-2", long.as_str(), "open", 150),
    ] {
        old.execute(
            "INSERT INTO agent_runs VALUES (?1,'w1','claude',?2,'done',NULL,'[]',?3,'sb','base',?4)",
            params![id, prompt, review, at],
        )
        .unwrap();
    }
    let unsent = session(json!({ "text": "Unsent thought", "attachments": [] }));
    for (id, session) in [("w1", full), ("w2", unsent)] {
        old.execute("INSERT INTO sessions VALUES (?1, ?2, 180)", [id, &session])
            .unwrap();
    }
    drop(old);

    let store = Store::open(&path).unwrap();
    let agents = Agents::new(Default::default(), |_| {});
    let list = |id: &str| threads::list_threads(&store, &agents, id).unwrap();
    let show = |id: &str, t: &ThreadSummary| {
        threads::open_thread(&store, &agents, id, &t.thread.id).unwrap()
    };

    let first = list("w1");
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].thread.title, "A".repeat(80));
    assert!(first[0].review_open && !first[0].needs_answer);
    let content = show("w1", &first[0]);
    let texts: Vec<_> = content.runs.iter().map(|r| r.text.clone()).collect();
    assert_eq!(texts[0], "First question");
    assert_eq!(texts[1], format!("{}\nSecond line", "A".repeat(95)));
    let run = &content.runs[1];
    assert_eq!((run.queued_at, run.started_at), (150, Some(150)));
    assert_eq!(
        (run.mode.as_str(), run.review.as_str(), run.reported),
        ("build", "open", false)
    );
    assert_eq!(threads::prompt_of(&store, "run-2").unwrap(), long);

    let draft = &content.draft;
    assert_eq!(draft.text, "Continue from here");
    assert_eq!(draft.left, ["run-2"]);
    assert!(draft.helpers);
    let notes: Vec<_> = draft
        .attachments
        .iter()
        .map(|a| match a {
            ContextAttachment::Note { title, sources, .. } => (title.as_str(), sources.len()),
            ContextAttachment::File { path, .. } => (path.as_str(), 0),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(
        notes,
        [
            ("Design note", 1),
            ("Plain note", 0),
            ("Quoted line", 1),
            ("src/main.rs", 0)
        ]
    );
    let session = workspace::load_session(&store, "w1").unwrap().unwrap();
    // It was open in Build, so Build opens it again.
    let open = &session["talks"]["build"]["threadId"];
    assert_eq!(open, first[0].thread.id.as_str());
    assert!(first[0].thread.origin.is_none());

    // A project that only had an unsent message keeps it. An empty one gets nothing.
    let second = list("w2");
    assert_eq!(second[0].thread.title, "Earlier conversation");
    assert_eq!(show("w2", &second[0]).draft.text, "Unsent thought");
    assert!(list("w3").is_empty());
}

#[test]
fn an_old_or_damaged_draft_never_keeps_a_conversation_from_opening() {
    let w = World::new();
    let t = w.thread();
    let draft = |raw: &str| {
        w.store
            .conn()
            .execute("UPDATE threads SET draft = ?2 WHERE id = ?1", [&t, raw])
            .unwrap();
        w.shown(&t).draft
    };
    let old = draft(
        r#"{"text":"hello","detachedRunId":"old-run","attachments":[{"kind":"selection","id":"s",
        "title":"Sel","content":"quote","source":{"url":"https://a","title":"A","capturedAt":7}}]}"#,
    );
    assert_eq!((old.text.as_str(), old.attachments.len()), ("hello", 1));
    assert_eq!(old.left, ["old-run"]);
    let broken = draft("{not json");
    assert_eq!((broken.text.as_str(), broken.attachments.len()), ("", 0));
}

#[test]
fn a_conversation_shows_all_of_its_own_messages_and_ends_at_two_hundred() {
    let w = World::new();
    let (one, two) = (w.thread(), w.thread());
    let other = workspace::browsing(&w.store).unwrap().id;
    for n in 0..199 {
        w.past(&format!("r-{n}"), &one);
    }
    w.past("other", &two);
    assert!(threads::open_thread(&w.store, &w.agents, &other, &one).is_err());
    let runs = w.shown(&one).runs;
    assert_eq!(runs.len(), 199);
    assert_eq!((&*runs[0].id, &*runs[198].id), ("r-0", "r-198"));
    assert_eq!(w.shown(&two).runs.len(), 1);

    let last = start_ask(&w.core, w.ask(&one, PathBuf::from("missing"))).unwrap();
    w.ended(&last);
    let e = start_ask(&w.core, w.ask(&one, PathBuf::from("missing"))).unwrap_err();
    assert!(e.to_string().contains("200 messages"), "{e}");
    assert_eq!(w.shown(&one).runs.len(), 200);
    assert!(start_ask(&w.core, w.ask(&two, PathBuf::from("missing"))).is_ok());
}

#[test]
fn a_temporary_conversation_goes_with_a_restart_unless_it_was_moved() {
    let w = World::new();
    let browsing = workspace::browsing(&w.store).unwrap();
    assert!(browsing.path.is_none() && !browsing.trusted);
    assert_eq!(workspace::browsing(&w.store).unwrap().id, browsing.id);
    assert!(project_root(&w.store, &browsing.id).is_err());
    assert!(require_trusted(&w.store, &browsing.id).is_err());

    let new = || threads::create_thread(&w.store, &browsing.id, Origin::Browse).unwrap();
    let (stays, moves) = (new(), new());
    assert!(stays.temporary);
    w.past("kept", &moves.id);
    let move_to = |id: &str| threads::move_thread(&w.store, &w.agents, &moves.id, id);
    assert!(move_to(&browsing.id).is_err());
    let (_, moved) = move_to(&w.project).unwrap();
    assert!(!moved.temporary);

    // One that asked for a build is what that build came from.
    let asked = new();
    w.sql(&format!(
        "INSERT INTO handoffs(id, kind, from_thread_id, workspace_id, text, state, detail,
           created_at, updated_at)
         VALUES ('one', 'build', '{}', '{}', 'a page', 'done', '{{}}', 1, 1)",
        asked.id, w.project
    ));

    recover(&w.store).unwrap();
    assert!(threads::get_thread(&w.store, &asked.id).is_ok());
    assert!(threads::get_thread(&w.store, &stays.id).is_err());
    assert_eq!(w.shown(&moves.id).runs[0].workspace_id, w.project);
}

#[test]
fn a_conversation_with_something_running_or_undecided_is_not_deleted_or_moved() {
    let w = World::new();
    let lead = w.thread();
    let helper = w.helper_thread(&lead, None);
    let delete = || threads::delete_thread(&w.store, &w.agents, &lead);
    w.running("run", &helper);
    assert!(delete().is_err());
    w.end("run", "done", "open");
    assert!(delete().is_err());
    let elsewhere = new_id();
    w.sql(&format!(
        "INSERT INTO workspaces VALUES ('{elsewhere}', 'Other', 'C:\\x', 0, 1, 1)"
    ));
    assert!(threads::move_thread(&w.store, &w.agents, &lead, &elsewhere).is_err());
    w.sql("UPDATE agent_runs SET review = 'rejected'");
    delete().unwrap();
    assert!(threads::get_thread(&w.store, &helper).is_err());
}

#[test]
fn the_list_shows_when_a_helper_needs_an_answer_and_how_many_are_busy() {
    let w = World::new();
    let t = w.thread();
    let helpers = [w.helper_thread(&t, None), w.helper_thread(&t, None)];
    w.running("h0", &helpers[0]);
    w.running("h1", &helpers[1]);
    let news = || {
        let now = w.listed(&t);
        (now.needs_answer, now.helpers_active, w.times_changed(&t))
    };
    assert_eq!(news(), (false, 2, 2));
    let waiting = w.asks("h1", "npm test");
    let request = w.question("npm test");
    assert_eq!(news(), (true, 2, 3));
    w.agents
        .respond(&w.store, "h1", &request, Answer::Allow)
        .unwrap();
    assert!(waiting.join().unwrap());
    assert_eq!(news(), (false, 2, 4));
    w.end("h0", "done", "open");
    assert_eq!(news(), (false, 1, 5));
    assert!(w.listed(&t).review_open);
    // The lead itself has not run yet, so there is no state to show.
    assert_eq!(w.listed(&t).state, None);
}

#[cfg(windows)]
#[test]
fn earlier_messages_must_belong_to_the_conversation_and_the_exact_prompt_is_kept() {
    let w = World::new();
    let (t, other) = (w.thread(), w.thread());
    w.past("mine", &t);
    w.past("theirs", &other);
    let ask = |earlier: &[&str]| {
        let mut request = w.ask(&t, w.script(&[script::INIT, script::DONE]));
        request.message.prompt = "All of it, with \u{2028} odd \"text\"\r\n".into();
        request.message.earlier = earlier.iter().map(|s| s.to_string()).collect();
        start_ask(&w.core, request)
    };
    assert!(ask(&["theirs"]).is_err());
    assert!(ask(&["mine", "nowhere"]).is_err());
    assert_eq!(w.shown(&t).runs.len(), 1);
    // The conversation is free again after a refusal.
    let run = ask(&["mine"]).unwrap();
    w.ended(&run);
    let shown = w.shown(&t).runs.pop().unwrap();
    assert_eq!(shown.earlier, ["mine"]);
    assert_eq!(shown.text, "Why?");
    assert!(json!(shown).get("prompt").is_none());
    assert_eq!(
        threads::prompt_of(&w.store, &run).unwrap(),
        "All of it, with \u{2028} odd \"text\"\r\n"
    );
}

#[test]
fn the_rules_that_are_shown_are_the_rules_that_are_sent() {
    let sent = |args: Vec<OsString>, flag: &str| {
        let at = args.iter().position(|a| a == flag)?;
        args[at + 1].to_str().map(String::from)
    };
    use schedule::Permission::{All, Auto, Edits as E};
    let claude = Provider::Claude;
    let shown = |mode: &str, helpers, edits| rules_for(mode, claude, helpers, edits).unwrap();
    let ask = sent(ask::claude_ask_args(None, None), "--system-prompt");
    assert_eq!(ask, Some(shown("ask", false, E)));
    assert_eq!(
        sent(grok::ask_args(None, None), "--system-prompt-override"),
        ask
    );
    let build = |helpers, edits| {
        let args = claude_build_args(Path::new("x"), None, None, helpers, edits);
        sent(args, "--append-system-prompt")
    };
    for (helpers, edits) in [(true, E), (false, E), (false, All), (true, Auto)] {
        assert_eq!(build(helpers, edits), Some(shown("build", helpers, edits)));
    }
    assert!(shown("build", true, E).starts_with(&shown("build", false, E)));
    assert_ne!(shown("build", false, All), shown("build", false, E));
    assert!(!shown("build", false, Auto).contains("approve every"));
    assert!(rules_for("other", claude, false, E).is_err());
}

/// npm installs a `.cmd` file, which gets its arguments through a shell.
#[cfg(windows)]
#[test]
fn the_rules_also_reach_an_agent_that_npm_installed() {
    let w = World::new();
    let seen = w.at("seen");
    let program = w.script(&[&format!(">\"{}\" echo %*", seen.display())]);
    let build = |edits| {
        let args = claude_build_args(Path::new("x"), Some("opus"), Some("high"), true, edits);
        (args, delegate::build_rules(Provider::Claude, true, edits))
    };
    let ask = ask::claude_ask_args(Some("opus"), Some("high"));
    for (args, rules) in [
        (ask, ask::ASK_RULES.into()),
        build(Permission::Edits),
        build(Permission::Auto),
    ] {
        assert!(quiet(&program).args(args).status().unwrap().success());
        let seen = read(&seen);
        assert!(seen.contains(&format!("\"{rules}\"")), "{seen}");
        assert!(seen.contains("--model opus --effort high"), "{seen}");
    }
}

#[test]
fn a_message_does_not_follow_a_conversation_that_was_just_moved() {
    let w = World::new();
    let t = w.thread();
    let before = w.ask(&t, PathBuf::new());
    w.sql(&format!(
        "INSERT INTO workspaces VALUES ('other', 'Other', 'C:\\x', 0, 1, 1);
         UPDATE threads SET workspace_id = 'other' WHERE id = '{t}'"
    ));
    let e = start_ask(&w.core, before).unwrap_err().to_string();
    assert!(e.contains("moved to another project"), "{e}");
    assert!(!w.agents.any(|_, _| true));
    let saved = threads::open_thread(&w.store, &w.agents, "other", &t).unwrap();
    assert!(saved.runs.is_empty());
}
