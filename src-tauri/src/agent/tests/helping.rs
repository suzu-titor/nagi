//! Work that is handed to helpers, by a lead or by the person.
use super::*;
#[cfg(windows)]
use script::*;

fn take(lead: &HelperHandler, id: &str) -> std::result::Result<Value, String> {
    replied(lead, HelperCall::TakeChanges { task_id: id.into() })
}

fn read_more(
    lead: &HelperHandler,
    id: &str,
    path: Option<&str>,
    offset: usize,
) -> std::result::Result<Value, String> {
    let call = HelperCall::ReadHelper {
        task_id: id.into(),
        path: path.map(Into::into),
        offset,
    };
    replied(lead, call)
}

fn wait(lead: &HelperHandler, ids: &[&str]) -> std::result::Result<Value, String> {
    let task_ids = ids.iter().map(|s| s.to_string()).collect();
    replied(lead, HelperCall::WaitForHelpers { task_ids })
}

fn says_in_the_end(w: &World, id: &str, report: &str) {
    let said = json!([
        { "kind": "text", "text": "First I look around." },
        { "kind": "tool", "name": "Read", "detail": "a.txt" },
        { "kind": "text", "text": report }
    ]);
    w.store
        .conn()
        .execute(
            "UPDATE agent_runs SET transcript = ?2 WHERE id = ?1",
            [id, &said.to_string()],
        )
        .unwrap();
}

/// A lead at work in its own copy, and two helpers that ended with changes.
fn team(w: &World, changes: [&[(&str, &str)]; 2]) -> (String, Sandbox, HelperHandler) {
    let t = w.thread();
    let copy = w.open("lead", &t, &[]);
    w.live("lead", Some(&copy));
    for (id, files) in ["h1", "h2"].into_iter().zip(changes) {
        w.open(id, &w.helper_thread(&t, Some("lead")), files);
    }
    let lead = w.lead("lead", &t);
    (t, copy, lead)
}

#[cfg(windows)]
#[test]
fn a_lead_hands_work_over_and_takes_it_into_its_own_copy() {
    let w = World::new();
    let t = w.thread();
    let (lead_up, helper_up) = (w.at("lead-up"), w.at("helper-up"));
    let (lead_go, helper_go) = (w.at("lead-go"), w.at("helper-go"));
    let cli = w.script(&[
        "if \"%NAGI_APPROVAL_HELPERS%\"==\"1\" goto lead",
        "echo helper-work>helper.txt",
        &tells_bridge(&helper_up),
        &until(&helper_go),
        &says("Created helper.txt"),
        DONE,
        "exit /b 0",
        ":lead",
        "echo lead-work>lead.txt",
        &tells_bridge(&lead_up),
        &until(&lead_go),
        DONE,
    ]);
    let mut request = w.build(&t, Provider::Claude, cli);
    request.helpers = true;
    let run = start_build(&w.core, request).unwrap();
    let lead = Bridge::of(&lead_up);
    let task =
        json!({ "title": "Add a file", "task": "Add helper.txt", "include_my_changes": true });
    let id = lead.call("delegate", task).unwrap()["task_id"]
        .as_str()
        .unwrap()
        .to_string();

    let helper = Bridge::of(&helper_up);
    assert_eq!(read(helper.folder.join("lead.txt")).trim(), "lead-work");
    // A helper cannot hand work on, even if it speaks to Nagi directly.
    assert_eq!((&*lead.helpers, &*helper.helpers), ("1", "0"));
    for tool in [
        "delegate",
        "wait_for_helpers",
        "read_helper",
        "take_changes",
    ] {
        let input = json!({ "title": "x", "task": "x", "task_id": id });
        assert!(helper.call(tool, input).is_err(), "{tool}");
    }
    let busy = lead.call("read_helper", json!({ "task_id": id })).unwrap();
    assert_eq!(busy["state"], "running");
    assert!(busy.get("report").is_none());
    assert!(lead.call("take_changes", json!({ "task_id": id })).is_err());

    fs::write(&helper_go, "").unwrap();
    let told = lead.call("wait_for_helpers", json!({})).unwrap();
    assert_eq!(
        (&told[0]["task_id"], &told[0]["state"]),
        (&json!(id), &json!("done"))
    );
    assert_eq!(told[0]["report"], "Created helper.txt");
    assert_eq!(
        told[0]["files"],
        json!([{ "path": "helper.txt", "status": "A" }])
    );
    assert!(!told[0]["diff"].as_str().unwrap().contains("lead-work"));
    let shown = &w.shown(&t).helpers[0];
    assert_eq!(shown.thread.title, "Add a file");
    assert_eq!(shown.thread.parent_run_id.as_ref(), Some(&run));
    assert!(matches!(&shown.runs[0].context[0],
        ContextAttachment::File { title, content, .. }
            if title == "Changes from the lead" && content.contains("lead-work")));

    lead.call("take_changes", json!({ "task_id": id })).unwrap();
    assert_eq!(read(lead.folder.join("helper.txt")).trim(), "helper-work");
    assert_eq!(w.review(&id), "merged");
    assert!(!w.root.join("helper.txt").exists() && !w.root.join("lead.txt").exists());
    fs::write(&lead_go, "").unwrap();
    assert_eq!(w.ended(&run), ("done".into(), None, "open".into()));
    let paths = ["helper.txt".to_string(), "lead.txt".to_string()];
    review::accept(&w.store, &w.agents, &run, &paths).unwrap();
    assert_eq!(read(w.root.join("helper.txt")).trim(), "helper-work");
}

#[cfg(windows)]
#[test]
fn helpers_go_on_after_a_lead_that_is_done_but_stop_with_one_that_failed() {
    let w = World::new();
    let start = |name: &str, end: &str| {
        let (t, up, go) = (w.thread(), w.at(&format!("{name}-up")), w.at(name));
        let lead = [&*tells_bridge(&up), &*until(&go), end].join("\r\n");
        let cli = w.script(&[
            "if \"%NAGI_APPROVAL_HELPERS%\"==\"1\" goto lead",
            &until(&w.at("helpers-go")),
            "echo work>work.txt",
            DONE,
            "exit /b 0",
            ":lead",
            &lead,
        ]);
        let mut request = w.build(&t, Provider::Claude, cli);
        request.helpers = true;
        let run = start_build(&w.core, request).unwrap();
        let bridge = Bridge::of(&up);
        let task = json!({ "title": name, "task": "Work" });
        let made = bridge.call("delegate", task).unwrap();
        (t, run, made["task_id"].as_str().unwrap().to_string(), go)
    };
    let (t, done, stays, go) = start("done", DONE);
    let (_, failed, stops, fail) = start("failed", FAILED);
    fs::write(go, "").unwrap();
    fs::write(fail, "").unwrap();
    assert_eq!(w.ended(&done).0, "done");
    assert_eq!(
        w.ended(&failed),
        ("failed".into(), Some("no luck".into()), "none".into())
    );
    assert_eq!(w.ended(&stops).0, "cancelled");
    assert!(w.agents.is_active(&stays));
    assert_eq!(w.listed(&t).helpers_active, 1);
    fs::write(w.at("helpers-go"), "").unwrap();
    assert_eq!(w.ended(&stays), ("done".into(), None, "open".into()));

    // The next message in the conversation can still ask about it and use it.
    let copy = w.open("later", &t, &[]);
    w.live("later", Some(&copy));
    let lead = w.lead("later", &t);
    assert_eq!(
        wait(&lead, &[]).unwrap(),
        json!([]),
        "it started none itself"
    );
    assert_eq!(wait(&lead, &[&stays]).unwrap()[0]["state"], "done");
    take(&lead, &stays).unwrap();
    assert_eq!(read(copy.root.join("work.txt")).trim(), "work");
}

#[cfg(windows)]
#[test]
fn stopping_a_helper_lets_the_others_go_on_and_stopping_the_lead_stops_all() {
    let w = World::new();
    w.set(json!({ "helpersAtOnce": 2 }));
    let (t, up) = (w.thread(), w.at("up"));
    let cli = w.script(&[
        "if \"%NAGI_APPROVAL_HELPERS%\"==\"1\" goto lead",
        FOREVER,
        ":lead",
        &tells_bridge(&up),
        FOREVER,
    ]);
    let mut request = w.build(&t, Provider::Claude, cli);
    request.helpers = true;
    let run = start_build(&w.core, request).unwrap();
    let lead = Bridge::of(&up);
    let ids: Vec<String> = (0..4)
        .map(|n| {
            let task = json!({ "title": format!("Helper {n}"), "task": "Work" });
            lead.call("delegate", task).unwrap()["task_id"]
                .as_str()
                .unwrap()
                .into()
        })
        .collect();
    assert_eq!(
        (w.state(&ids[2]), w.state(&ids[3])),
        ("queued".into(), "queued".into())
    );
    assert_eq!(w.listed(&t).helpers_active, 4);
    w.agents.cancel(&w.store, &ids[0]);
    assert_eq!(w.ended(&ids[0]).0, "cancelled");
    eventually("the next one starts", || w.state(&ids[2]) == "running");
    assert!(w.agents.is_active(&run) && w.agents.is_active(&ids[1]));
    assert_eq!(w.state(&ids[3]), "queued");

    w.agents.cancel(&w.store, &run);
    for id in ids.iter().chain([&run]) {
        assert_eq!(w.ended(id), ("cancelled".into(), None, "none".into()));
    }
    assert_eq!(w.listed(&t).helpers_active, 0);
    assert!(!w.agents.any(|_, _| true));
}

#[test]
fn a_lead_can_start_ten_helpers_and_a_failed_start_does_not_count() {
    let w = World::new();
    let t = w.thread();
    w.running("lead", &t);
    let reserve = |n: usize| {
        let about = Reservation {
            run_id: format!("h{n}"),
            thread_id: format!("t{n}"),
            workspace_id: w.project.clone(),
            parent_run_id: Some("lead".into()),
            parent_thread_id: Some(t.clone()),
            lane: Lane::Helper,
            at_once: None,
            permission: None,
        };
        w.agents.reserve(about, 10)
    };
    assert!((0..10).all(|n| reserve(n).is_ok()));
    assert!(reserve(10).unwrap_err().to_string().contains("at most 10"));
    w.agents.abort("h5");
    reserve(11).unwrap();
    assert!(reserve(12).is_err());
    w.agents.cancel(&w.store, "lead");
    w.agents.abort("h11");
    assert!(reserve(13).unwrap_err().to_string().contains("stopping"));
}

#[test]
fn two_helpers_changes_to_one_file_can_be_taken_at_the_same_moment() {
    let w = World::new();
    let first = LINES.replacen('1', "ONE", 1);
    let last = LINES.replace('8', "EIGHT");
    let (_, copy, lead) = team(&w, [&[("a.txt", &first)], &[("a.txt", &last)]]);
    let took = std::thread::scope(|s| {
        ["h1", "h2", "h1"]
            .map(|id| s.spawn(|| take(&lead, id)))
            .map(|t| t.join().unwrap())
    });
    assert!(took[1].is_ok(), "{took:?}");
    assert_ne!(took[0].is_ok(), took[2].is_ok(), "{took:?}");
    let refused = took.into_iter().find_map(|t| t.err()).unwrap();
    assert!(refused.contains("already handled"), "{refused}");
    let both = read(copy.root.join("a.txt"));
    assert!(
        both.starts_with("ONE\n") && both.ends_with("EIGHT\n"),
        "{both}"
    );
    assert_eq!(
        (w.review("h1"), w.review("h2")),
        ("merged".into(), "merged".into())
    );
}

#[test]
fn a_change_that_does_not_fit_the_leads_copy_changes_nothing() {
    let w = World::new();
    let theirs = LINES.replacen('1', "HELPER", 1);
    let (_, copy, lead) = team(&w, [&[("a.txt", &theirs), ("new.txt", "new\n")], &[]]);
    fs::write(copy.root.join("a.txt"), LINES.replacen('1', "LEAD", 1)).unwrap();
    assert!(take(&lead, "h1").is_err());
    assert!(!copy.root.join("new.txt").exists());
    assert_eq!(
        w.review("h1"),
        "open",
        "it can still be decided about by hand"
    );
    // Once the lead is ending, its copy no longer takes anything in.
    w.agents.cancel(&w.store, "lead");
    let refused = take(&lead, "h1").unwrap_err();
    assert!(refused.contains("stopping"), "{refused}");
}

#[test]
fn a_lead_learns_nothing_about_helpers_of_other_conversations() {
    let w = World::new();
    let (t, _, lead) = team(&w, [&[("mine.txt", "x")], &[]]);
    let other = w.thread();
    w.open(
        "theirs",
        &w.helper_thread(&other, None),
        &[("secret.txt", "x")],
    );
    w.open("plain", &other, &[("secret.txt", "x")]);
    for id in ["theirs", "plain", "lead", "nowhere", ""] {
        let unknown = format!("Unknown helper task id: {id}");
        assert_eq!(wait(&lead, &["h1", id]).unwrap_err(), unknown);
        assert_eq!(read_more(&lead, id, None, 0).unwrap_err(), unknown);
        assert_eq!(take(&lead, id).unwrap_err(), unknown);
    }
    assert_eq!(
        (w.review("theirs"), w.review("plain")),
        ("open".into(), "open".into())
    );
    // One the person started in this conversation is the lead's to use.
    w.open("by-hand", &w.helper_thread(&t, None), &[("hand.txt", "x")]);
    assert_eq!(
        wait(&lead, &["by-hand"]).unwrap()[0]["files"][0]["path"],
        "hand.txt"
    );
    assert_eq!(wait(&lead, &[]).unwrap().as_array().unwrap().len(), 2);
    take(&lead, "by-hand").unwrap();
}

#[test]
fn helpers_may_end_in_any_order_and_a_report_counts_once_the_lead_has_it() {
    let w = World::new();
    let t = w.thread();
    w.running("lead", &t);
    for id in ["h1", "h2"] {
        w.running(id, &w.helper_thread(&t, Some("lead")));
        says_in_the_end(&w, id, &format!("Report of {id}"));
    }
    let lead = w.lead("lead", &t);
    let waiting = std::thread::spawn(move || {
        lead(HelperCall::WaitForHelpers {
            task_ids: vec!["h1".into(), "h2".into(), "h1".into()],
        })
    });
    w.agents.push(
        "h1",
        Item::Text {
            text: "Late but first".into(),
        },
    );
    w.end("h2", "failed", "none");
    std::thread::sleep(Duration::from_millis(50));
    assert!(!waiting.is_finished());
    w.end("h1", "done", "none");
    let reply = waiting.join().unwrap().unwrap();
    let told: Value = serde_json::from_str(&reply.text).unwrap();
    let about: Vec<_> = told
        .as_array()
        .unwrap()
        .iter()
        .map(|h| (h["task_id"].as_str().unwrap(), h["state"].as_str().unwrap()))
        .collect();
    assert_eq!(about, [("h1", "done"), ("h2", "failed")]);
    assert_eq!(told[0]["report"], "Late but first");

    let reported = || {
        let helpers = w.shown(&t).helpers;
        helpers
            .iter()
            .map(|h| h.runs[0].reported)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        reported(),
        [false, false],
        "the reply is not on its way yet"
    );
    let before = w.times_changed(&t);
    reply.delivered.unwrap()();
    assert_eq!(reported(), [true, true]);
    assert_eq!(w.times_changed(&t), before + 1);
}

#[test]
fn a_lead_can_read_everything_that_did_not_fit() {
    let w = World::new();
    let big = "a line that is long enough to matter\n".repeat(3_000);
    let files = [("big.txt", big.as_str()), ("small.txt", "small\n")];
    let (_, _, lead) = team(&w, [&files, &[]]);
    let report = "word ".repeat(14_000);
    says_in_the_end(&w, "h1", &report);
    let short = lead(HelperCall::WaitForHelpers { task_ids: vec![] })
        .unwrap()
        .text;
    assert!(short.chars().count() <= 40_000);
    let short: Value = serde_json::from_str(&short).unwrap();
    assert!(!short[0]["report"]
        .as_str()
        .unwrap()
        .contains("First I look around"));
    assert_eq!(short[0]["files"].as_array().unwrap().len(), 2);
    assert!(short[0]["cut"].to_string().contains("read_helper"));

    let all = |path: Option<&str>, key: &str| {
        let (mut text, mut at) = (String::new(), 0);
        loop {
            let part = read_more(&lead, "h1", path, at).unwrap();
            assert!(part.to_string().chars().count() < 40_000);
            text.push_str(part[key].as_str().unwrap());
            match part["next_offset"].as_u64() {
                Some(next) => at = next as usize,
                None => return text,
            }
        }
    };
    assert_eq!(all(None, "report"), report.trim());
    let diff = all(Some("big.txt"), "diff");
    assert_eq!(diff.matches("+a line that is long").count(), 3_000);
    assert!(!diff.contains("small.txt"));
    let first = read_more(&lead, "h1", None, 0).unwrap();
    assert_eq!(first["files"].as_array().unwrap().len(), 2);
    for path in ["a.txt", "../a.txt", "*.txt", ":/"] {
        assert!(read_more(&lead, "h1", Some(path), 0).is_err(), "{path}");
    }
    review::reject(&w.store, &w.agents, "h1").unwrap();
    assert!(read_more(&lead, "h1", Some("big.txt"), 0).is_err());
    assert_eq!(all(None, "report"), report.trim());
}

#[test]
fn a_lead_is_told_when_the_person_carried_on_with_a_helper() {
    let w = World::new();
    let (t, _, lead) = team(&w, [&[("a.txt", "x")], &[]]);
    let helper = w.shown(&t).helpers[0].thread.id.clone();
    w.past("newer", &helper);
    w.sql(
        "UPDATE agent_runs SET review = 'continued' WHERE id = 'h1';
         UPDATE agent_runs SET continued_from = 'h1' WHERE id = 'newer';",
    );
    let refused = take(&lead, "h1").unwrap_err();
    assert!(refused.contains("Its task_id is now newer"), "{refused}");
    assert_eq!(wait(&lead, &["newer"]).unwrap()[0]["state"], "done");
}

#[cfg(windows)]
#[test]
fn a_person_can_hand_work_to_a_helper_too() {
    let w = World::new();
    let t = w.thread();
    let by_hand = |thread: &str, share: Option<&str>, cli: PathBuf| {
        let request = delegate::ByHand {
            thread_id: thread.into(),
            title: String::new(),
            task: "Add own.txt\nand test it".into(),
            provider: Provider::Codex,
            model: None,
            effort: None,
            share_run_id: share.map(Into::into),
            program: cli,
            own_exe: PathBuf::new(),
        };
        delegate::delegate_by_hand(&w.core, request)
    };
    let mut request = w.build(&t, Provider::Codex, PathBuf::new());
    request.helpers = true;
    let refused = start_build(&w.core, request).unwrap_err().to_string();
    assert_eq!(refused, delegate::HELPERS_REASON);

    w.open("shared", &t, &[("shared.txt", "from the lead\n")]);
    fs::write(w.root.join("passwords.env"), "x").unwrap();
    let prompt = w.at("prompt.txt");
    let cli = w.script(&[
        "if not exist shared.txt exit /b 1",
        &format!("more > \"{}\"", prompt.display()),
        "echo own>own.txt",
        CODEX_DONE,
    ]);
    let helper = by_hand(&t, Some("shared"), cli.clone()).unwrap();
    assert_eq!(helper.title, "Add own.txt");
    assert_eq!(
        (helper.parent_thread_id.as_ref(), helper.parent_run_id),
        (Some(&t), None)
    );
    let run = w.shown(&helper.id).runs[0].id.clone();
    assert_eq!(w.ended(&run), ("done".into(), None, "open".into()));
    let files = review::proposal(&w.store, &w.agents, &run).unwrap().files;
    assert_eq!(files.len(), 1, "what was shared is not the helper's work");
    assert_eq!(files[0].path, "own.txt");
    assert!(read(prompt).contains("+from the lead"));
    assert_eq!(w.review("shared"), "open");

    // A helper cannot get helpers, and a refused hand-over leaves nothing behind.
    assert!(by_hand(&helper.id, None, cli.clone()).is_err());
    assert!(by_hand(&t, Some("nowhere"), cli.clone()).is_err());
    let elsewhere = w.shown(&t).helpers.len();
    assert_eq!(elsewhere, 1);

    // Told about the files its copy does not have.
    let plain = by_hand(&t, None, w.script(&[CODEX_DONE])).unwrap();
    let run = w.shown(&plain.id).runs[0].id.clone();
    let sent = threads::prompt_of(&w.store, &run).unwrap();
    assert!(
        sent.contains("not in your copy") && sent.contains("- passwords.env"),
        "{sent}"
    );
    assert_eq!(w.ended(&run).0, "done");
}

#[cfg(windows)]
#[test]
fn helpers_started_by_hand_wait_for_a_helpers_place_and_keep_what_they_were_given() {
    let w = World::new();
    w.set(json!({ "helpersAtOnce": 2 }));
    let (t, go) = (w.thread(), w.at("go"));
    let start = |lines: &[&str]| {
        let request = delegate::ByHand {
            thread_id: t.clone(),
            title: "Hand".into(),
            task: "Work".into(),
            provider: Provider::Codex,
            model: None,
            effort: None,
            share_run_id: None,
            program: w.script(lines),
            own_exe: PathBuf::new(),
        };
        let helper = delegate::delegate_by_hand(&w.core, request).unwrap();
        w.shown(&helper.id).runs[0].id.clone()
    };
    fs::write(w.root.join("a.txt"), "when it was asked\n").unwrap();
    let seen = w.at("seen");
    let wait = until(&go);
    let first = [start(&[&wait, CODEX_DONE]), start(&[&wait, CODEX_DONE])];
    let third = start(&[
        &format!("copy a.txt \"{}\" >nul", seen.display()),
        CODEX_DONE,
    ]);
    assert_eq!(w.state(&third), "queued");
    // A build in the conversation itself does not wait for them.
    let lead = start_build(
        &w.core,
        w.build(&t, Provider::Codex, w.script(&[CODEX_DONE])),
    );
    assert_eq!(w.ended(&lead.unwrap()).0, "done");
    assert_eq!(w.state(&third), "queued");
    fs::write(w.root.join("a.txt"), "changed since\n").unwrap();
    fs::write(&go, "").unwrap();
    for run in first.iter().chain([&third]) {
        assert_eq!(w.ended(run).0, "done");
    }
    assert_eq!(read(seen), "when it was asked\n");
}

#[test]
fn a_lead_that_is_stopped_while_it_takes_changes_leaves_them_undecided() {
    let w = World::new();
    let (_, mine, lead) = team(&w, [&[("a.txt", "from one")], &[]]);
    // Someone else is deciding just now, so the lead has to wait.
    let deciding = w.agents.deciding();
    let taking = std::thread::spawn(move || take(&lead, "h1"));
    std::thread::sleep(Duration::from_millis(100));
    w.agents.cancel(&w.store, "lead");
    drop(deciding);
    assert!(taking.join().unwrap().unwrap_err().contains("stopping"));
    assert_eq!(w.review("h1"), "open");
    assert_eq!(read(mine.root.join("a.txt")), LINES);
}
