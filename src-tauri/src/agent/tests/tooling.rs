use super::*;
use crate::agent::tools::{self, Named, ToolPlan, Tools};

fn plan(name: &str, command: &str, values: &[(&str, Option<&str>)]) -> ToolPlan {
    let web = command.starts_with("http");
    ToolPlan {
        id: None,
        name: name.into(),
        command: (!web).then(|| command.into()),
        args: vec!["--fast".into()],
        url: web.then(|| command.into()),
        values: values
            .iter()
            .map(|(name, value)| Named {
                name: (*name).into(),
                value: value.map(Into::into),
            })
            .collect(),
        only_in: None,
    }
}

pub(super) fn add(w: &World, name: &str, command: &str) -> tools::ToolServer {
    tools::save(&w.store, plan(name, command, &[("KEY", Some("hidden"))])).unwrap()
}

fn of(w: &World) -> Tools {
    let t = w.thread();
    let req = w.build(&t, Provider::Claude, "claude".into());
    Tools::of(&w.store, &req).unwrap()
}

#[test]
fn a_key_is_sealed_and_never_told() {
    let w = World::new();
    let server = add(&w, "tide", "git");
    assert!(!json!(server).to_string().contains("hidden"));
    assert_eq!(server.names, ["KEY"]);
    #[cfg(windows)]
    {
        let sealed: Vec<u8> = w
            .store
            .conn()
            .query_row("SELECT sealed FROM tool_servers", [], |r| r.get(0))
            .unwrap();
        assert!(!sealed.windows(6).any(|part| part == b"hidden"));
    }
    assert_eq!(of(&w).for_claude()["tide"]["env"]["KEY"], "hidden");

    // Left empty the old value stays, and one that never was is asked for.
    let mut again = plan("tides", "git", &[("KEY", None)]);
    again.id = Some(server.id);
    tools::save(&w.store, again.clone()).unwrap();
    assert_eq!(of(&w).for_claude()["tides"]["env"]["KEY"], "hidden");
    again.values.push(Named {
        name: "OTHER".into(),
        value: None,
    });
    assert!(tools::save(&w.store, again).is_err());
}

#[test]
fn a_key_does_not_move_to_another_address() {
    let w = World::new();
    let old = add(&w, "maps", "https://maps.example.com/mcp");
    let mut plan = plan("maps", "https://maps.example.com/v2", &[("KEY", None)]);
    plan.id = Some(old.id);
    tools::save(&w.store, plan.clone()).unwrap();
    plan.url = Some("https://other.example.com/mcp".into());
    assert!(tools::save(&w.store, plan).is_err());
}

#[test]
fn what_cannot_work_or_is_not_safe_is_refused() {
    let w = World::new();
    add(&w, "tide", "git");
    let wrong = [
        plan("Tide", "git", &[]),
        plan("nagi", "git", &[]),
        plan("two words", "git", &[]),
        plan("a", " ", &[]),
        plan("a", "http://maps.example.com/mcp", &[]),
        plan("a", "https://me:secret@maps.example.com/mcp", &[]),
        plan(
            "a",
            "https://maps.example.com",
            &[("Key", Some("a\nHost: b"))],
        ),
        plan("a", "git", &[("A B", Some("1"))]),
    ];
    for plan in wrong {
        assert!(
            tools::save(&w.store, plan.clone()).is_err(),
            "{}",
            plan.name
        );
    }
    assert!(tools::save(&w.store, plan("a", "http://127.0.0.1:80/mcp", &[])).is_ok());
}

#[test]
fn each_project_can_go_without_one() {
    let w = World::new();
    let server = add(&w, "tide", "git");
    let mark = of(&w).mark();
    tools::turn_on(&w.store, &server.id, Some(&w.project), false).unwrap();
    assert!(of(&w).ready.is_empty());
    let back = tools::turn_on(&w.store, &server.id, Some(&w.project), true).unwrap();
    assert!(back.projects.is_empty(), "it follows the rest again");
    assert_eq!(of(&w).mark(), mark);

    let mut only = plan("else", "git", &[]);
    only.only_in = Some(w.project.clone());
    let only = tools::save(&w.store, only).unwrap();
    assert!(!only.everywhere);
    assert_eq!(of(&w).ready.len(), 2);
    assert_ne!(of(&w).mark(), mark);
}

#[test]
fn a_helper_gets_none_and_a_missing_program_is_told() {
    let w = World::new();
    add(&w, "tide", "git");
    // Never looked up in the project's own folder.
    add(&w, "here", "./tool");
    add(&w, "gone", "no-such-program");
    let all = of(&w);
    assert_eq!((all.ready.len(), all.left_out.len()), (1, 2));

    let lead = w.thread();
    let helper = w.helper_thread(&lead, None);
    let mut req = w.build(&helper, Provider::Claude, "claude".into());
    req.place.parent_thread_id = Some(lead);
    let none = Tools::of(&w.store, &req).unwrap();
    assert!(none.ready.is_empty() && none.left_out.is_empty());
}

#[cfg(windows)]
#[test]
fn claude_gets_them_before_the_message_but_not_in_a_copy() {
    use script::*;
    let w = World::new();
    add(&w, "tide", "git");
    let heard = w.at("heard");
    let write = |n: u8| {
        format!(
            "node -e \"require('fs').appendFileSync(process.argv[1],process.env.line{n}+'\\n')\" \"{}\"",
            heard.display()
        )
    };
    let node = find_program("node", std::env::var_os("PATH")).unwrap();
    let path = format!("set \"PATH={};%PATH%\"", node.parent().unwrap().display());
    let cli = w.script(&[
        &path,
        "set /p line1=",
        &write(1),
        r#"echo {"type":"control_response","response":{"subtype":"success","request_id":"tools","response":{"added":[],"errors":{"tide":"Connection closed"}}}}"#,
        "set /p line2=",
        &write(2),
        DONE,
    ]);
    let t = w.thread();
    let req = w.build(&t, Provider::Claude, cli);
    w.sql("UPDATE threads SET place='{\"kind\":\"project\"}'");
    let id = start_build(&w.core, req).unwrap();
    assert_eq!(w.ended(&id).0, "done");
    let lines: Vec<Value> = read(&heard)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines[0]["request"]["subtype"], "mcp_set_servers");
    assert_eq!(
        lines[0]["request"]["servers"]["tide"]["env"]["KEY"],
        "hidden"
    );
    assert_eq!(lines[1]["type"], "user");
    let shown = json!(w.shown(&t).runs[0].transcript).to_string();
    assert!(shown.contains("Tool server") && shown.contains("Connection closed"));
    assert!(!shown.contains("hidden"));

    // In Nagi's copy the message comes first, and nothing is said of the server.
    let first = w.at("first");
    let cli = w.script(&[
        &path,
        "set /p line1=",
        &write(1).replace(&heard.display().to_string(), &first.display().to_string()),
        DONE,
    ]);
    let t = w.thread();
    let id = start_build(&w.core, w.build(&t, Provider::Claude, cli)).unwrap();
    assert_eq!(w.ended(&id).0, "done");
    assert!(read(&first).contains(r#""type":"user""#));
}
