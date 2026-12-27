//! How many agents work at once, and what they ask about.
use super::*;
use schedule::{Choices, Permission};

impl World {
    /// Reserves and launches a build or helper that has no process.
    fn waits_or_runs(&self, id: &str, thread: &str, at_once: Option<usize>) -> bool {
        self.past(id, thread);
        let about = threads::get_thread(&self.store, thread).unwrap();
        let lane = if about.parent_thread_id.is_some() {
            Lane::Helper
        } else {
            Lane::Build
        };
        let reservation = Reservation {
            run_id: id.into(),
            thread_id: thread.into(),
            workspace_id: self.project.clone(),
            parent_run_id: about.parent_run_id,
            parent_thread_id: about.parent_thread_id,
            lane,
            at_once,
            permission: None,
        };
        let now = self.agents.reserve(reservation, 6).unwrap();
        self.agents.launch(id, Box::new(|| {}));
        now
    }

    pub(super) fn set(&self, ai: Value) {
        self.agents.follow(&json!({ "ai": ai }));
    }
}

#[test]
fn damaged_settings_count_as_the_usual_ones() {
    let usual = Choices::from(&json!({}));
    assert_eq!((usual.builds, usual.helpers), (2, usize::MAX));
    assert!(usual.permission == Permission::Edits && usual.settle_after_days == 0);
    let odd = json!({ "ai": { "builds": 900, "helpersAtOnce": 0, "approvals": 7, "settleAfterDays": -3 } });
    let odd = Choices::from(&odd);
    assert_eq!(
        (odd.builds, odd.helpers, odd.settle_after_days),
        (4, usize::MAX, 0)
    );
    let many = Choices::from(&json!({ "ai": { "helpersAtOnce": 900 } }));
    assert_eq!(many.helpers, 50);
    let permission = |said| Choices::from(&json!({ "ai": { "approvals": said } })).permission;
    assert_eq!(permission(json!("all")), Permission::All);
    assert_eq!(permission(json!("auto")), Permission::Auto);
    // Nothing but the exact word lets everything through.
    for odd in [json!("AUTO"), json!(true), json!(["auto"]), json!(null)] {
        assert_eq!(permission(odd), Permission::Edits);
    }
}

#[test]
fn the_settings_say_how_many_builds_and_helpers_work_at_once() {
    let w = World::new();
    w.set(json!({ "builds": 1, "helpersAtOnce": 1 }));
    let lead = w.thread();
    assert!(w.waits_or_runs("a", &lead, None));
    assert!(!w.waits_or_runs("b", &w.thread(), None));
    assert!(!w.waits_or_runs("c", &w.thread(), None));
    assert!(w.waits_or_runs("h1", &w.helper_thread(&lead, None), None));
    assert!(!w.waits_or_runs("h2", &w.helper_thread(&lead, None), None));

    let state = |id: &str| w.agents.state_of(id).unwrap();
    // More room is used at once, for whoever has waited longest.
    w.set(json!({ "builds": 2, "helpersAtOnce": 1 }));
    assert_eq!(
        (state("b"), state("c"), state("h2")),
        ("running", "queued", "queued")
    );
    w.set(json!({ "builds": 2, "helpersAtOnce": 2 }));
    assert_eq!(state("h2"), "running");
    // Less room stops nobody, it only lets nobody else in.
    w.set(json!({ "builds": 1 }));
    assert_eq!((state("a"), state("b")), ("running", "running"));
    w.end("a", "done", "none");
    assert_eq!(state("c"), "queued");
    w.end("b", "done", "none");
    assert_eq!(state("c"), "running");
}

#[test]
fn a_lead_can_be_held_to_fewer_helpers_without_holding_up_another() {
    let w = World::new();
    w.set(json!({ "builds": 2, "helpersAtOnce": 3 }));
    let (one, two) = (w.thread(), w.thread());
    w.waits_or_runs("one", &one, None);
    w.waits_or_runs("two", &two, None);
    let helper = |lead: &str, thread: &str| w.helper_thread(thread, Some(lead));
    assert!(w.waits_or_runs("a", &helper("one", &one), Some(1)));
    assert!(!w.waits_or_runs("b", &helper("one", &one), Some(1)));
    assert!(w.waits_or_runs("c", &helper("two", &two), None));
    assert_eq!(w.agents.state_of("b"), Some("queued"));
    w.end("c", "done", "none");
    assert_eq!(w.agents.state_of("b"), Some("queued"));
    w.end("a", "done", "none");
    assert_eq!(w.agents.state_of("b"), Some("running"));
}

#[test]
fn claude_asks_about_file_changes_only_if_the_person_wants_that() {
    let mode = |permission| {
        let args = claude_build_args(Path::new("x"), None, None, false, permission);
        let at = args.iter().position(|a| a == "--permission-mode").unwrap();
        args[at + 1].clone()
    };
    assert_eq!(
        [Permission::Edits, Permission::Auto, Permission::All].map(mode),
        ["acceptEdits", "acceptEdits", "manual"].map(OsString::from)
    );
}

#[test]
fn codex_builds_nothing_while_every_change_needs_a_yes() {
    let w = World::new();
    w.set(json!({ "approvals": "all" }));
    let request = w.build(&w.thread(), Provider::Codex, "codex".into());
    let refused = start_build(&w.core, request).unwrap_err().to_string();
    assert_eq!(refused, ask::CODEX_ASKING_REASON);
}

#[test]
fn a_build_on_its_own_waits_for_nobody() {
    let w = World::new();
    let t = w.thread();
    w.running("run", &t);
    let asks = |command: &str| w.asks("run", command);
    let waiting = asks("one");
    w.question("one");
    let to = |p| w.agents.set_permission(&w.store, "run", p);
    to(Permission::Auto).unwrap();
    assert!(waiting.join().unwrap(), "what waited goes on");
    assert!(asks("two").join().unwrap());
    // Too long to be shown is no reason either, as nobody is to be shown anything.
    assert!(asks(&"x".repeat(400_000)).join().unwrap());
    let shown = w.shown(&t).runs.remove(0);
    assert_eq!(shown.permission.as_deref(), Some("auto"));
    assert_eq!(shown.approvals.len(), 1);
    assert_eq!(shown.approvals[0].answer.as_deref(), Some("allowed"));

    to(Permission::Edits).unwrap();
    let again = asks("three");
    let request = w.question("three");
    let open = threads::open_questions(&w.store).unwrap();
    assert_eq!((open.len(), &*open[0].thread_id), (1, &*t));
    assert_eq!((&open[0].request_id, &open[0].helper), (&request, &None));
    assert_eq!(open[0].place, None);
    w.sql("UPDATE agent_runs SET place='{\"kind\":\"project\"}'");
    let open = threads::open_questions(&w.store).unwrap();
    assert_eq!(open[0].place, Some(crate::commits::WorkPlace::Project));
    let no = Answer::Refuse(Some("Use npm test".into()));
    w.agents.respond(&w.store, "run", &request, no).unwrap();
    assert!(!again.join().unwrap());
    let said = &w.shown(&t).runs[0].approvals[1].said;
    assert_eq!(said.as_deref(), Some("Use npm test"));
    assert!(threads::open_questions(&w.store).unwrap().is_empty());
    w.end("run", "done", "none");
    assert!(to(Permission::Auto).is_err());
}

#[test]
fn what_agents_obey_is_asked_about_unless_everything_is_let_through() {
    let w = World::new();
    w.running("run", &w.thread());
    let copy = w.at("copy");
    std::fs::create_dir(&copy).unwrap();
    let sandbox = crate::git::Sandbox::at(&w.root, copy.clone(), String::new());
    w.agents.set_sandbox("run", sandbox);
    let write = |path: PathBuf| Question {
        name: "Write".into(),
        input: json!({ "file_path": path, "content": "x" }),
    };
    let ask = |path| w.agents.ask(&w.store, "run", write(path));
    assert_eq!(ask(copy.join("src/a.ts")), Answer::Allow);
    assert_eq!(ask(copy.join(".gitignore")), Answer::Allow);
    for path in [
        copy.join(".Claude/settings.json"),
        copy.join("../beside.txt"),
    ] {
        std::thread::scope(|s| {
            let asked = s.spawn(|| ask(path));
            eventually("it is asked about", || {
                !threads::open_questions(&w.store).unwrap().is_empty()
            });
            let open = threads::open_questions(&w.store).unwrap().remove(0);
            let no = Answer::Refuse(None);
            eventually("it can be answered", || {
                let no = no.clone();
                w.agents
                    .respond(&w.store, "run", &open.request_id, no)
                    .is_ok()
            });
            assert_eq!(asked.join().unwrap(), no);
        });
    }
}

#[test]
fn a_lead_and_its_helpers_share_one_permission() {
    let w = World::new();
    let (lead, other) = (w.thread(), w.thread());
    w.waits_or_runs("lead", &lead, None);
    w.waits_or_runs("other", &other, None);
    w.waits_or_runs("h", &w.helper_thread(&lead, Some("lead")), None);
    let asked = w.asks("h", "npm test");
    w.question("npm test");
    let open = threads::open_questions(&w.store).unwrap();
    assert_eq!(open[0].thread_id, lead);
    assert!(open[0].helper.is_some());
    // Said on the helper, it counts for all of them, and for nobody else.
    w.agents
        .set_permission(&w.store, "h", Permission::Auto)
        .unwrap();
    assert!(asked.join().unwrap());
    let of = |id: &str| w.agents.permission_of(id);
    assert_eq!((of("lead"), of("h")), (Permission::Auto, Permission::Auto));
    assert_eq!(of("other"), Permission::Edits);
}

/// Prints what Grok would, and writes down what Nagi says to it.
#[cfg(windows)]
mod grok_builds {
    use super::*;
    use script::*;

    const ASKS_EDIT: &str = r#"echo {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"toolCall":{"toolCallId":"e","kind":"edit","title":"Edit","rawInput":{"file_path":"new.txt","old_string":"","new_string":"hi"},"_meta":{"x.ai/tool":{"name":"search_replace","kind":"edit"}}},"options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]}}"#;
    const ASKS_COMMAND: &str = r#"echo {"jsonrpc":"2.0","id":1,"method":"session/request_permission","params":{"toolCall":{"toolCallId":"c","kind":"execute","title":"Run","rawInput":{"command":"npm test"},"_meta":{"x.ai/tool":{"name":"run_terminal_command","kind":"execute"}}},"options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]}}"#;
    const SAYS: &str = r#"echo {"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Shall I go on?"}}}}"#;
    const ENDS: &str = r#"echo {"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#;

    /// Reads one line of Nagi's into the file `heard`.
    fn hear(w: &World) -> String {
        let heard = w.at("heard");
        format!(
            "set LINE=\r\nset /p LINE=\r\n>>\"{}\" echo !LINE!",
            heard.display()
        )
    }

    fn grok(w: &World, middle: &[&str]) -> PathBuf {
        let hear = hear(w);
        let mut lines = vec![
            "setlocal enabledelayedexpansion",
            &*hear,
            r#"echo {"jsonrpc":"2.0","id":1,"result":{}}"#,
            &*hear,
            r#"echo {"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#,
            &*hear,
        ];
        lines.extend(middle);
        w.script(&lines)
    }

    #[test]
    fn grok_edits_its_copy_freely_but_asks_before_a_command() {
        let w = World::new();
        let (t, hear) = (w.thread(), hear(&w));
        let work = "echo hi>new.txt";
        let cli = grok(
            &w,
            &[
                ASKS_EDIT,
                &hear,
                work,
                ASKS_COMMAND,
                &hear,
                SAYS,
                ENDS,
                FOREVER,
            ],
        );
        let mut request = w.build(&t, Provider::Grok, cli);
        request.message.prompt = "Look at @C:/secret".into();
        request.message.model = Some("grok-4.7".into());
        request.message.effort = Some("low".into());
        let run = start_build(&w.core, request).unwrap();
        let asked = w.question("npm test");
        w.agents
            .respond(&w.store, &run, &asked, Answer::Allow)
            .unwrap();
        assert_eq!(w.ended(&run), ("done".into(), None, "open".into()));

        let heard = read(w.at("heard"));
        let heard: Vec<Value> = heard
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let sent = heard[2]["params"]["prompt"][0]["text"].as_str().unwrap();
        assert_eq!(
            sent,
            threads::prompt_of(&w.store, &run).unwrap(),
            "shown is what is sent"
        );
        assert!(!sent.contains("@C:"));
        for answer in &heard[3..5] {
            assert_eq!(answer["result"]["outcome"]["optionId"], "yes");
        }
        let shown = w.shown(&t).runs.remove(0);
        assert_eq!(shown.approvals.len(), 1, "only the command was asked about");
        assert_eq!(shown.effort.as_deref(), Some("low"));
        let row = w.listed(&t);
        assert!(row.asks && row.unread);
        assert_eq!(
            (row.branch.as_deref(), row.provider.as_deref()),
            (Some("main"), Some("grok"))
        );
    }

    #[test]
    fn grok_asks_about_file_changes_too_if_the_person_wants_that() {
        let w = World::new();
        w.set(json!({ "approvals": "all" }));
        let (t, hear) = (w.thread(), hear(&w));
        let refused = r#"echo {"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled","_meta":{"cancellationCategory":"PermissionRejected"}}}"#;
        let cli = grok(&w, &[ASKS_EDIT, &hear, refused, FOREVER]);
        let run = start_build(&w.core, w.build(&t, Provider::Grok, cli)).unwrap();
        let mut request = String::new();
        eventually("it asks about the file", || {
            let events = w.events(&run);
            let found = events.iter().find(|e| e["kind"] == "approval");
            found.is_some_and(|e| {
                assert_eq!(e["name"], "Edit");
                assert!(e["detail"].as_str().unwrap().starts_with("new.txt"));
                request = e["requestId"].as_str().unwrap().into();
                true
            })
        });
        w.agents
            .respond(&w.store, &run, &request, Answer::Refuse(None))
            .unwrap();
        let (state, message, _) = w.ended(&run);
        assert_eq!(state, "failed");
        assert!(message.unwrap().starts_with("Grok stops when you refuse"));
        assert!(read(w.at("heard")).contains(r#""optionId":"no""#));
    }

    #[test]
    fn grok_answers_only_once_it_has_lost_its_tools() {
        let w = World::new();
        // Its own servers may be named, because no tool is left to reach them.
        let init = INIT.replace("\"mcp_servers\":[]", "\"mcp_servers\":[{\"name\":\"x\"}]");
        let ask = |lines: &[&str]| {
            let mut request = w.ask(&w.thread(), w.script(lines));
            request.provider = Provider::Grok;
            start_ask(&w.core, request).unwrap()
        };
        let good = ask(&[&init, &says("Five."), DONE]);
        let armed = ask(&[
            &init.replace("\"tools\":[]", "\"tools\":[\"new_tool\"]"),
            FOREVER,
        ]);
        assert_eq!(w.ended(&good).0, "done");
        let (state, message, _) = w.ended(&armed);
        assert_eq!(state, "failed");
        assert_eq!(message, Some(ask::tools_not_off(Provider::Grok)));
    }
}
