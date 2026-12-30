//! Grok and Gemini through a made-up agent. Nothing here signs in anywhere.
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
    let (script, log) = (w.at("acp.cjs"), w.at("requests"));
    fs::write(&script, include_str!("acp-server.cjs")).unwrap();
    fs::write(&log, "").unwrap();
    let line = format!(
        r#""{}" "{}" "{}" %*"#,
        node.display(),
        script.display(),
        log.display()
    );
    let cli = w.script(&["set GEMINI_API_KEY_SEEN=%GEMINI_API_KEY%", &line]);
    Server { w, cli, log }
}

const BOTH: [Provider; 2] = [Provider::Grok, Provider::Gemini];

impl Server {
    fn request(&self, t: &str, who: Provider, said: &str) -> BuildRequest {
        let mut req = self.w.build(t, who, self.cli.clone());
        self.w
            .sql("UPDATE threads SET place='{\"kind\":\"project\"}'");
        req.permission = Some(Permission::Edits);
        req.message.text = said.into();
        req.message.prompt = format!("{said}\n(everything)");
        req
    }

    fn send(&self, t: &str, who: Provider, said: &str) -> String {
        start_build(&self.w.core, self.request(t, who, said)).unwrap()
    }

    fn requests(&self, method: &str) -> Vec<Value> {
        let all = read(&self.log);
        let lines = all
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap());
        lines.filter(|v| v["method"] == method).collect()
    }

    fn all(&self, t: &str) -> Value {
        json!(self.w.shown(t).runs.pop().unwrap().transcript)
    }

    fn said(&self, t: &str) -> String {
        let all = self.all(t);
        let texts = all.as_array().unwrap().iter();
        texts.filter_map(|i| i["text"].as_str()).collect()
    }

    fn answer(&self, t: &str, id: &str, answer: Answer) -> threads::AgentApproval {
        eventually("a question", || {
            self.w.agents.state_of(id) == Some("waiting")
        });
        let asked = self.w.shown(t).runs.pop().unwrap().approvals.remove(0);
        self.w
            .agents
            .respond(&self.w.store, id, &asked.request_id, answer)
            .unwrap();
        asked
    }

    fn done(&self, id: &str) {
        assert_eq!(self.w.ended(id), ("done".into(), None, "none".into()));
    }
}

#[test]
fn both_ask_before_a_command_and_tell_what_they_do() {
    for who in BOTH {
        let s = server();
        let t = s.w.thread();
        let id = s.send(&t, who, "[command]");
        let asked = s.answer(&t, &id, Answer::Allow);
        assert_eq!((&*asked.name, &*asked.detail), ("Bash", "npm test"));
        s.done(&id);
        let step = s.all(&t)[0].clone();
        assert_eq!(
            (&step["what"], &step["output"]),
            (&json!("command"), &json!("ok"))
        );
        assert_eq!(step["exitCode"], 0);

        let id = s.send(&t, who, "hello");
        s.done(&id);
        let all = s.all(&t);
        assert_eq!(
            (&all[0]["what"], &all[0]["output"]),
            (&json!("thinking"), &json!("Hm."))
        );
        assert_eq!(all[1]["items"][0]["state"], "doing");
        assert_eq!(s.said(&t), "Hello.");
        let tokens = s.w.shown(&t).runs.pop().unwrap().build.unwrap()["tokens"].clone();
        assert_eq!(
            (&tokens["context"], &tokens["input"]),
            (&json!(1200), &json!(5))
        );
        s.w.agents.pool().clear(None);
    }
}

#[test]
fn edits_inside_are_free_and_others_wait() {
    for who in BOTH {
        let s = server();
        let t = s.w.thread();
        let id = s.send(&t, who, "[edit a.txt]");
        s.done(&id);
        assert_eq!(s.said(&t), "once");
        let files = s.all(&t)[0]["files"].clone();
        assert_eq!(files, json!([{"path":"a.txt","added":2,"removed":1}]));

        // What the person says along with a no is the next thing it hears.
        let id = s.send(&t, who, "[edit ../x.txt]");
        let asked = s.answer(&t, &id, Answer::Refuse(Some("Leave it".into())));
        assert!(asked.detail.contains("../x.txt") && asked.detail.contains("+more"));
        s.done(&id);
        assert!(s.said(&t).starts_with("no"));
        let last = s.requests("session/prompt").pop().unwrap();
        let words = last["params"]["prompt"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(words.ends_with("They say: Leave it"), "{words}");

        let id = s.send(&t, who, "[sneak ../x.txt]");
        let (state, why, _) = s.w.ended(&id);
        assert_eq!(state, "failed");
        assert!(why.unwrap().contains("without asking first"));
    }
}

#[test]
fn each_is_started_as_strictly_as_it_can_be() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, Provider::Grok, "hello");
    s.done(&id);
    let args = s.requests("started")[0]["args"].to_string();
    assert!(args.contains(r#""--permission-mode","default""#), "{args}");
    // The person's own setup counts in the project folder.
    assert!(!args.contains("--no-subagents"), "{args}");
    let new = &s.requests("session/new")[0]["params"];
    assert_eq!(new["_meta"]["yoloMode"], false);
    assert!(new["_meta"]["rules"]
        .as_str()
        .unwrap()
        .contains("project folder"));

    let s = server();
    let t = s.w.thread();
    let mut req = s.request(&t, Provider::Gemini, "hello");
    req.message.model = Some("gemini-4-neon".into());
    req.message.effort = Some("medium".into());
    let id = start_build(&s.w.core, req).unwrap();
    s.done(&id);
    assert_eq!(s.requests("started")[0]["args"], json!(["acp", "--stdio"]));
    let set: Vec<_> = s
        .requests("session/set_config_option")
        .iter()
        .map(|r| {
            (
                r["params"]["configId"].clone(),
                r["params"]["value"].clone(),
            )
        })
        .collect();
    // Medium is what it does anyway.
    let wanted = [("mode", "default"), ("model", "gemini-4-neon")];
    assert_eq!(set, wanted.map(|(a, b)| (json!(a), json!(b))));

    let t = s.w.thread();
    let mut req = s.request(&t, Provider::Gemini, "hello");
    req.message.model = Some("gemini-none".into());
    let id = start_build(&s.w.core, req).unwrap();
    assert_eq!(s.w.ended(&id).1.as_deref(), Some("Unknown model"));
    s.w.agents.pool().clear(None);
}

#[test]
fn gemini_does_not_work_in_a_copy_or_answer_questions() {
    let s = server();
    let t = s.w.thread();
    let mut req = s.request(&t, Provider::Gemini, "hello");
    s.w.sql("UPDATE threads SET place='{\"kind\":\"copy\"}'");
    let why = start_build(&s.w.core, req.clone()).unwrap_err().to_string();
    assert!(why.contains("Nagi's copy"), "{why}");
    let mut ask = s.w.ask(&t, s.cli.clone());
    ask.provider = Provider::Gemini;
    assert!(start_ask(&s.w.core, ask).is_err());
    req.provider = Provider::Grok;
    req.helpers = true;
    assert!(start_build(&s.w.core, req).is_err());
    assert_eq!(read(&s.log), "");
}

#[test]
fn a_conversation_goes_on_or_starts_anew() {
    for who in BOTH {
        let s = server();
        let t = s.w.thread();
        let a = s.send(&t, who, "one");
        s.done(&a);
        let go_on = |said: &str, earlier: &[&String]| {
            let mut req = s.request(&t, who, said);
            req.message.earlier = earlier.iter().map(|e| e.to_string()).collect();
            let id = start_build(&s.w.core, req).unwrap();
            s.done(&id);
            assert_eq!(s.said(&t), "Hello.");
            let sent = s.requests("session/prompt").pop().unwrap();
            (
                id,
                sent["params"]["prompt"][0]["text"]
                    .as_str()
                    .unwrap()
                    .to_string(),
            )
        };
        let (b, sent) = go_on("two", &[&a]);
        assert_eq!((sent.as_str(), s.requests("started").len()), ("two", 1));
        s.w.agents.pool().clear(None);
        let (c, sent) = go_on("three", &[&a, &b]);
        assert_eq!(
            (sent.as_str(), s.requests("session/resume").len()),
            ("three", 1)
        );
        s.w.agents.pool().clear(None);
        fs::write(format!("{}.forgot", s.log.display()), "").unwrap();
        let (_, sent) = go_on("four", &[&a, &b, &c]);
        assert!(sent.ends_with("four\n(everything)"), "{sent}");
        s.w.agents.pool().clear(None);
    }
}

#[test]
fn a_message_waits_and_a_stop_is_told_first() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, Provider::Gemini, "[wait]");
    eventually("listening", || s.w.agents.steering(&id).is_some());
    let steered = session::steer(&s.w.store, &s.w.agents, &id, "more", &[]);
    assert!(steered.unwrap_err().to_string().contains("Queue it"));
    eventually("a reply", || s.said(&t) == "Waiting.");
    s.w.agents.cancel(&s.w.store, &id);
    assert_eq!(s.w.ended(&id).0, "cancelled");
    assert_eq!(s.requests("session/cancel").len(), 1);
}

#[test]
fn a_limit_and_a_dead_agent_are_told_plainly() {
    let s = server();
    let t = s.w.thread();
    let id = s.send(&t, Provider::Grok, "[limit]");
    let why = s.w.ended(&id).1.unwrap();
    assert_eq!(
        why,
        "Grok reached its usage limit. Quota exceeded. It resets at 23:42."
    );
    let id = s.send(&t, Provider::Gemini, "[die]");
    assert_eq!(s.w.ended(&id).0, "failed");
}

#[test]
fn both_get_the_tool_servers_they_can_use() {
    let s = server();
    tooling::add(&s.w, "tide", "git");
    // The made-up agent does not say that it can use an address.
    tooling::add(&s.w, "maps", "https://maps.example.com/mcp");
    for who in BOTH {
        let t = s.w.thread();
        s.done(&s.send(&t, who, "hello"));
    }
    for new in s.requests("session/new") {
        let given = new["params"]["mcpServers"].as_array().unwrap();
        assert_eq!(given.len(), 1);
        assert_eq!(given[0]["name"], "tide");
        assert_eq!(given[0]["env"], json!([{"name":"KEY","value":"hidden"}]));
    }
}
