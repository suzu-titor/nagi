use super::*;
use crate::agent::timeline::Timeline;

#[test]
fn steps_are_replaced_and_output_is_bounded_after_reloading() {
    let w = World::new();
    let t = w.thread();
    w.running("run", &t);
    w.sql("UPDATE agent_runs SET place='{\"kind\":\"project\"}'");
    let mut steps = Timeline::default();
    let mut frame = |v: Value| steps.claude(&w.core, "run", &v);
    frame(
        json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","id":"cmd","input":{"command":"test"}}]}}),
    );
    frame(
        json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"cmd","content":"é".repeat(60000)}]},"tool_use_result":{"exitCode":2}}),
    );
    frame(
        json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"TodoWrite","id":"todo","input":{"todos":[{"content":"Review","status":"completed"}]}}]}}),
    );
    frame(
        json!({"type":"result","usage":{"input_tokens":32,"output_tokens":12},"modelUsage":{"a":{"contextWindow":1000}}}),
    );
    w.end("run", "done", "none");
    let run = &w.shown(&t).runs[0];
    let items = json!(run.transcript);
    assert_eq!(items[0]["state"], "failed");
    assert_eq!(items[0]["exitCode"], 2);
    assert_eq!(items[0]["cut"], true);
    assert!(items[0]["output"].as_str().unwrap().len() <= 32768);
    assert_eq!(items[1]["items"][0]["state"], "done");
    assert_eq!(run.build.as_ref().unwrap()["tokens"]["contextLimit"], 1000);
}

#[test]
fn only_the_current_question_can_be_answered_and_stop_releases_it() {
    let w = World::new();
    let t = w.thread();
    w.running("run", &t);
    let ask = || {
        let (agents, store) = (w.agents.clone(), w.store.clone());
        std::thread::spawn(move || {
            agents.choose(
                &store,
                "run",
                &json!([{"question":"Which?","options":[{"label":"A"}]}]),
            )
        })
    };
    let answer = ask();
    eventually("choices", || w.agents.state_of("run") == Some("waiting"));
    let raw: String = w
        .store
        .conn()
        .query_row("SELECT choices FROM agent_runs WHERE id='run'", [], |r| {
            r.get(0)
        })
        .unwrap();
    let choices: Value = serde_json::from_str(&raw).unwrap();
    let id = choices["requestId"].as_str().unwrap();
    assert!(w.agents.chosen(&w.store, "run", id, json!({})).is_err());
    w.agents
        .chosen(&w.store, "run", id, json!({"0":["A"]}))
        .unwrap();
    assert_eq!(answer.join().unwrap(), Some(json!({"0":["A"]})));
    let stopped = ask();
    eventually("choices", || w.agents.state_of("run") == Some("waiting"));
    assert!(w
        .agents
        .chosen(&w.store, "run", id, json!({"0":["A"]}))
        .is_err());
    w.agents.cancel(&w.store, "run");
    assert_eq!(stopped.join().unwrap(), None);
}
