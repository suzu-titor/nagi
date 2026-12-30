//! Codex through a made-up app server. Nothing here signs in anywhere.
#![cfg(windows)]
use super::*;

struct Server {
    w: World,
    cli: PathBuf,
    log: PathBuf,
}

fn server() -> Server {
    let w = World::new();
    let node = find_program("node", std::env::var_os("PATH")).expect("Node is installed");
    let (script, log) = (w.at("server.cjs"), w.at("requests"));
    fs::write(&script, include_str!("app-server.cjs")).unwrap();
    fs::write(&log, "").unwrap();
    let line = format!(
        r#""{}" "{}" "{}""#,
        node.display(),
        script.display(),
        log.display()
    );
    let cli = w.script(&[&line]);
    Server { w, cli, log }
}

impl Server {
    fn send(&self, t: &str, said: &str, permission: Permission, earlier: &[&str]) -> String {
        let mut req = self.w.build(t, Provider::Codex, self.cli.clone());
        self.w
            .sql("UPDATE threads SET place='{\"kind\":\"project\"}'");
        req.permission = Some(permission);
        req.message.text = said.into();
        req.message.prompt = format!("{said}\n(everything)");
        req.message.earlier = earlier.iter().map(|s| s.to_string()).collect();
        start_build(&self.w.core, req).unwrap()
    }

    fn requests(&self, method: &str) -> Vec<Value> {
        let all = read(&self.log);
        let lines = all
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap());
        lines.filter(|v| v["method"] == method).collect()
    }

    fn said(&self, t: &str) -> String {
        let run = self.w.shown(t).runs.pop().unwrap();
        let text = run.transcript.iter().filter_map(|i| match i {
            Item::Text { text } => Some(text.as_str()),
            _ => None,
        });
        text.collect()
    }

    fn step(&self, t: &str, id: &str) -> Value {
        let run = self.w.shown(t).runs.pop().unwrap();
        let all = json!(run.transcript);
        let mut found = all.as_array().unwrap().iter().filter(|s| s["id"] == id);
        found.next_back().cloned().unwrap_or_default()
    }

    fn asks(&self, t: &str, id: &str) -> threads::AgentApproval {
        eventually("a question", || {
            self.w.agents.state_of(id) == Some("waiting")
        });
        self.w.shown(t).runs.pop().unwrap().approvals.remove(0)
    }

    fn done(&self, id: &str) {
        assert_eq!(self.w.ended(id), ("done".into(), None, "none".into()));
    }
}

#[test]
fn codex_asks_before_the_command_and_reports_its_exit() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, "[command]", Permission::Edits, &[]);
    let asked = s.asks(&t, &id);
    assert_eq!(
        (asked.name.as_str(), asked.detail.as_str()),
        ("Bash", "npm test")
    );
    let yes = Answer::Allow;
    s.w.agents
        .respond(&s.w.store, &id, &asked.request_id, yes)
        .unwrap();
    s.done(&id);
    let step = s.step(&t, "cmd");
    assert_eq!(
        (&step["exitCode"], &step["what"]),
        (&json!(0), &json!("command"))
    );
    let start = &s.requests("thread/start")[0]["params"];
    assert_eq!(start["approvalPolicy"], "untrusted");
    assert_eq!(start["sandbox"], "workspace-write");
}

#[test]
fn edits_are_free_only_when_every_file_is_part_of_the_project() {
    let s = server();
    for (files, free) in [
        ("a.txt,b/c.txt", true),
        ("a.txt,../x.txt", false),
        ("a.txt,.codex/config.toml", false),
    ] {
        let t = s.w.thread();
        let id = s.send(&t, &format!("[edit {files}]"), Permission::Edits, &[]);
        if !free {
            let asked = s.asks(&t, &id);
            assert_eq!(asked.name, "Edit");
            // Every file is named, with what comes into it.
            assert!(files.split(',').all(|f| asked.detail.contains(f)));
            assert!(asked.detail.contains("one\ntwo"));
            let no = Answer::Refuse(None);
            s.w.agents
                .respond(&s.w.store, &id, &asked.request_id, no)
                .unwrap();
        }
        s.done(&id);
        assert_eq!(s.said(&t), if free { "accept" } else { "decline" });
        let step = s.step(&t, "edit");
        assert_eq!(
            step["files"][0],
            json!({"path":"a.txt","added":2,"removed":0})
        );
        assert_eq!(step["state"], if free { "done" } else { "failed" });
    }
}

#[test]
fn a_change_of_permission_counts_for_the_turn_at_work() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, "[edit a.txt]", Permission::All, &[]);
    s.asks(&t, &id);
    s.w.agents
        .set_permission(&s.w.store, &id, Permission::Auto)
        .unwrap();
    s.done(&id);
    assert_eq!(s.said(&t), "accept");
}

#[test]
fn a_choice_and_a_tool_server_wait_for_the_person() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, "[choose]", Permission::Auto, &[]);
    eventually("a choice", || s.w.agents.state_of(&id) == Some("waiting"));
    let run = s.w.shown(&t).runs.pop().unwrap();
    let asked = run.build.unwrap()["choices"].clone();
    let request = asked["requestId"].as_str().unwrap();
    s.w.agents
        .chosen(&s.w.store, &id, request, json!({"q":["Red"]}))
        .unwrap();
    s.done(&id);
    assert_eq!(s.said(&t), "Red");

    let t = s.w.thread();
    let id = s.send(&t, "[server]", Permission::Edits, &[]);
    let asked = s.asks(&t, &id);
    assert!(asked.detail.contains("Order it?"), "{}", asked.detail);
    let yes = Answer::Allow;
    s.w.agents
        .respond(&s.w.store, &id, &asked.request_id, yes)
        .unwrap();
    s.done(&id);
    assert_eq!(s.said(&t), "accept");
}

#[test]
fn a_message_reaches_the_turn_at_work_or_is_refused() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, "[wait]", Permission::Edits, &[]);
    eventually("listening", || s.w.agents.steering(&id).is_some());
    let steer = |said| session::steer(&s.w.store, &s.w.agents, &id, said, &[]);
    assert!(steer("[late] no").is_err());
    steer("Use blue").unwrap();
    s.done(&id);
    assert_eq!(s.said(&t), "Waiting.\n\nUse blue");
    assert!(steer("again").is_err());
    let all = json!(s.w.shown(&t).runs[0].transcript).to_string();
    // The one that was refused is not shown as said.
    assert!(all.contains("You said") && !all.contains("[late]"));
}

#[test]
fn stopping_tells_codex_first() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, "[wait]", Permission::Edits, &[]);
    eventually("listening", || s.w.agents.steering(&id).is_some());
    s.w.agents.cancel(&s.w.store, &id);
    assert_eq!(s.w.ended(&id).0, "cancelled");
    assert_eq!(s.requests("turn/interrupt").len(), 1);
}

#[test]
fn the_conversation_goes_on_and_starts_anew_when_codex_forgot_it() {
    let s = server();
    let t = s.w.thread();
    let a = s.send(&t, "one", Permission::Edits, &[]);
    s.done(&a);
    assert_eq!(s.said(&t), "First.\n\nSecond.");
    let b = s.send(&t, "two", Permission::Edits, &[&a]);
    s.done(&b);
    // The same process, and only the new words.
    assert_eq!(s.requests("initialize").len(), 1);
    assert_eq!(
        s.requests("turn/start")[1]["params"]["input"][0]["text"],
        "two"
    );

    s.w.agents.pool().clear(None);
    let c = s.send(&t, "three", Permission::Edits, &[&a, &b]);
    s.done(&c);
    assert_eq!(s.requests("thread/resume").len(), 1);
    assert_eq!(
        s.requests("turn/start")[2]["params"]["input"][0]["text"],
        "three"
    );

    s.w.agents.pool().clear(None);
    fs::write(format!("{}.forgot", s.log.display()), "").unwrap();
    let d = s.send(&t, "four", Permission::Edits, &[&a, &b, &c]);
    s.done(&d);
    assert_eq!(s.requests("thread/start").len(), 2);
    let sent = s.requests("turn/start")[3]["params"]["input"][0]["text"].clone();
    assert_eq!(sent, "four\n(everything)");
    s.w.agents.pool().clear(None);
}

#[test]
fn a_limit_is_told_with_its_end_and_a_dead_process_as_such() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, "[limit]", Permission::Edits, &[]);
    let (state, why, _) = s.w.ended(&id);
    assert_eq!(state, "failed");
    let why = why.unwrap();
    // The later of the two windows, on the person's own clock.
    assert!(
        why.starts_with("Codex reached its usage limit. Try again at 2"),
        "{why}"
    );
    assert!(
        why.contains("2099-12-31") || why.contains("2100-01-01"),
        "{why}"
    );

    let id = s.send(&t, "[die]", Permission::Edits, &[]);
    let (state, why, _) = s.w.ended(&id);
    assert_eq!(state, "failed");
    assert!(why.unwrap().contains("Codex stopped"));
    // The next message works all the same.
    let id = s.send(&t, "on", Permission::Edits, &[]);
    s.done(&id);
    s.w.agents.pool().clear(None);
}

#[test]
fn a_flood_is_cut_and_two_conversations_do_not_mix() {
    let s = server();
    let (a, b) = (s.w.thread(), s.w.thread());
    let one = s.send(&a, "[flood]", Permission::Edits, &[]);
    let two = s.send(&b, "[helper]", Permission::Edits, &[]);
    s.done(&one);
    s.done(&two);
    let step = s.step(&a, "cmd");
    assert_eq!(step["cut"], true);
    assert_eq!(step["output"].as_str().unwrap().len(), 32 * 1024);
    // What Codex's own agent does belongs to the step that started it.
    assert_eq!(s.step(&b, "sub")["parent"], "agent");
    assert_eq!(s.step(&b, "cmd"), Value::Null);
    s.w.agents.pool().clear(None);
}

#[test]
fn codex_gets_the_tool_servers_and_must_ask_before_it_uses_one() {
    let s = server();
    tooling::add(&s.w, "tide", "git");
    let t = s.w.thread();
    let id = s.send(&t, "[lost tide_nagi]", Permission::Edits, &[]);
    s.done(&id);
    let given = &s.requests("thread/start")[0]["params"]["config"]["mcp_servers"]["tide_nagi"];
    assert_eq!(given["env"]["KEY"], "hidden");
    assert_eq!(given["default_tools_approval_mode"], "prompt");
    let shown = json!(s.w.shown(&t).runs[0].transcript).to_string();
    // Told once, under the name the person gave it.
    assert_eq!(shown.matches("It did not start").count(), 1);
    assert!(shown.contains(r#""detail":"tide""#), "{shown}");
}

#[test]
fn codex_is_told_the_speed_only_when_it_was_chosen() {
    let s = server();
    let t = s.w.thread();
    let mut before = Vec::new();
    for fast in [None, Some(true), Some(false)] {
        let mut req = s.w.build(&t, Provider::Codex, s.cli.clone());
        s.w.sql("UPDATE threads SET place='{\"kind\":\"project\"}'");
        req.message.fast = fast;
        req.message.earlier = before.clone();
        let id = start_build(&s.w.core, req).unwrap();
        s.done(&id);
        before.push(id);
    }
    let told: Vec<_> = s
        .requests("turn/start")
        .iter()
        .map(|r| r["params"]["serviceTier"].clone())
        .collect();
    assert_eq!(told, [Value::Null, json!("priority"), json!("default")]);

    let mut message = s.w.message("hello");
    message.fast = Some(true);
    let args = codex_args(&message, &[]);
    assert!(args.contains(&OsString::from("service_tier=\"priority\"")));
}
