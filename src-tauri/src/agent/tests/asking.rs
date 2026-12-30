//! Questions, which never get a tool.
#[cfg(windows)]
use super::*;
#[cfg(windows)]
use script::*;

#[cfg(windows)]
#[test]
fn a_question_runs_in_an_empty_folder_without_bridge_or_tools() {
    let w = World::new();
    let browsing = workspace::browsing(&w.store).unwrap().id;
    let t = threads::create_thread(&w.store, &browsing, Origin::Browse)
        .unwrap()
        .id;
    let proof = w.at("proof.txt");
    let cli = w.script(&[
        "setlocal",
        "set COUNT=0",
        "for %%f in (* .*) do set /a COUNT+=1",
        &format!(
            ">\"{}\" echo COUNT=%COUNT% BRIDGE=[%NAGI_APPROVAL_ADDRESS%%NAGI_APPROVAL_TOKEN%] %*",
            proof.display()
        ),
        INIT,
        &says("Answer [S1.p1]."),
        DONE,
    ]);
    let mut request = w.ask(&t, cli.clone());
    request.provider = Provider::Gemini;
    let refused = start_ask(&w.core, request).unwrap_err();
    assert_eq!(refused.to_string(), ask::GEMINI_READING_REASON);

    let mut request = w.ask(&t, cli);
    request.message = w.message("\n  What does it say?\nMore");
    request.message.model = Some("haiku".into());
    // A question about a whole page has no selected text.
    request.target = Some(NoteTarget {
        note_id: "note".into(),
        original: String::new(),
        action: "summary".into(),
        outcome: "open".into(),
    });
    let run = start_ask(&w.core, request).unwrap();
    assert_eq!(w.ended(&run), ("done".into(), None, "none".into()));
    let proof = read(proof);
    assert!(proof.starts_with("COUNT=0 BRIDGE=[] "), "{proof}");
    assert!(proof.contains("--tools \"\"") && proof.contains("--model haiku"));
    assert!(proof.contains(ask::ASK_RULES), "{proof}");
    assert!(!proof.contains("--mcp-config") && !proof.contains("--allowedTools"));
    assert!(!w.at("data/ask").join(&run).exists());

    threads::set_run_outcome(&w.store, &run, "replaced").unwrap();
    let shown = threads::open_thread(&w.store, &w.agents, &browsing, &t).unwrap();
    assert_eq!(shown.thread.title, "What does it say?");
    assert_eq!(shown.runs[0].target.as_ref().unwrap().outcome, "replaced");
    let said = Item::Text {
        text: "Answer [S1.p1].".into(),
    };
    assert_eq!(shown.runs[0].transcript, [said]);
}

#[cfg(windows)]
#[test]
fn an_agent_that_keeps_a_tool_is_stopped() {
    let w = World::new();
    let uses = |kind: &str| {
        format!(
            r#"echo {{"type":"assistant","message":{{"content":[{{"type":"{kind}","name":"Bash","input":{{}}}}]}}}}"#
        )
    };
    let runs = [
        vec![INIT.replace("\"tools\":[]", "\"tools\":[\"Bash\"]")],
        vec![INIT.replace("\"mcp_servers\":[]", "\"mcp_servers\":[\"nagi\"]")],
        vec![INIT.replace(",\"mcp_servers\":[]", "")],
        vec![says("Too early")],
        vec![INIT.into(), uses("tool_use")],
        vec![INIT.into(), uses("server_tool_use")],
    ]
    .map(|mut lines| {
        lines.push(FOREVER.into());
        let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
        start_ask(&w.core, w.ask(&w.thread(), w.script(&lines))).unwrap()
    });
    let silent = start_ask(&w.core, w.ask(&w.thread(), w.script(&[DONE]))).unwrap();
    for run in runs.iter().chain([&silent]) {
        let (state, message, review) = w.ended(run);
        assert_eq!((&*state, &*review), ("failed", "none"));
        assert_eq!(
            message.as_deref(),
            Some(&*ask::tools_not_off(Provider::Claude))
        );
    }
}

#[cfg(windows)]
#[test]
fn three_questions_run_at_once_and_the_fourth_waits() {
    let w = World::new();
    let go = w.at("go");
    let threads: Vec<_> = (0..4).map(|_| w.thread()).collect();
    let runs: Vec<_> = threads
        .iter()
        .enumerate()
        .map(|(n, t)| {
            let started = touch(&w.at(&format!("started-{n}")));
            let cli = w.script(&[&started, INIT, &until(&go), DONE]);
            start_ask(&w.core, w.ask(t, cli)).unwrap()
        })
        .collect();
    eventually("three start", || {
        (0..3).all(|n| w.at(&format!("started-{n}")).exists())
    });
    let waiting = &w.shown(&threads[3]).runs[0];
    assert_eq!((&*waiting.state, waiting.started_at), ("queued", None));
    assert!(waiting.queued_at > 0 && !w.at("started-3").exists());
    fs::write(&go, "").unwrap();
    for run in &runs {
        assert_eq!(w.ended(run).0, "done");
    }
    assert!(w.shown(&threads[3]).runs[0].started_at.is_some());
}
