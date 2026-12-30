use super::*;
use crate::{agent::schedule::UsualPlace, commits::WorkPlace};

#[test]
fn handoffs_and_helpers_default_to_a_copy() {
    let w = World::new();
    let t = w.thread();
    let mut req = w.build(&t, Provider::Claude, PathBuf::new());
    w.sql("UPDATE threads SET place=NULL");
    let resolve = |req: &BuildRequest, usual| place::resolve(&w.store, req, usual).unwrap();
    assert_eq!(resolve(&req, UsualPlace::Project), WorkPlace::Project);
    assert_eq!(resolve(&req, UsualPlace::Copy), WorkPlace::Copy);
    assert!(matches!(
        resolve(&req, UsualPlace::Worktree),
        WorkPlace::Worktree { path: None, .. }
    ));
    let element = |url: &str| ContextAttachment::Element {
        id: "e".into(),
        title: "Button".into(),
        url: url.into(),
        selector: "button".into(),
        html: String::new(),
        styles: String::new(),
        text: String::new(),
        image: None,
    };
    // What comes from outside the project starts in a copy. The person's own server does not.
    for (url, copy) in [
        ("http://localhost:3000/a", false),
        ("https://127.0.0.1/", false),
        ("http://localhost.example.com/", true),
        ("https://example.com/", true),
    ] {
        req.message.context = vec![element(url)];
        let found = resolve(&req, UsualPlace::Project) == WorkPlace::Copy;
        assert_eq!(found, copy, "{url}");
    }
    req.message.context.clear();
    req.place.parent_thread_id = Some("lead".into());
    assert_eq!(resolve(&req, UsualPlace::Project), WorkPlace::Copy);
}

#[cfg(windows)]
#[test]
fn a_new_worktree_is_set_up_once_and_a_failure_says_why() {
    let w = World::new();
    let id: String = w
        .store
        .conn()
        .query_row("SELECT id FROM workspaces", [], |r| r.get(0))
        .unwrap();
    let marked = |command: &str, on_worktree| crate::scripts::ProjectScript {
        id: String::new(),
        name: "Install".into(),
        command: command.into(),
        on_worktree,
        url: None,
        shared: false,
    };
    let keep = |scripts| crate::scripts::save(&w.store, &id, scripts).unwrap();
    let start = |t: &str| {
        w.store
            .conn()
            .execute(
                "UPDATE threads SET place='{\"kind\":\"worktree\"}' WHERE id=?1",
                [t],
            )
            .unwrap();
    };
    keep(vec![
        marked("echo x>>ready.txt", true),
        marked("echo x>no.txt", false),
    ]);
    let t = w.thread();
    start(&t);
    for _ in 0..2 {
        let cli = w.script(&["echo hi>direct.txt", script::DONE]);
        let run = start_build(&w.core, w.build(&t, Provider::Claude, cli)).unwrap();
        assert_eq!(w.ended(&run), ("done".into(), None, "none".into()));
    }
    let path = crate::commits::work_of(&w.store, &t).unwrap().folder;
    assert_eq!(read(path.join("ready.txt")).lines().count(), 1);
    assert!(!path.join("no.txt").exists());
    let changed = w.shown(&t).runs[0].build.as_ref().unwrap()["changed"].clone();
    assert_eq!(changed.as_array().unwrap().len(), 1, "{changed}");

    keep(vec![marked("echo no such package& exit 3", true)]);
    let t = w.thread();
    start(&t);
    let run = start_build(&w.core, w.build(&t, Provider::Claude, w.script(&[]))).unwrap();
    let (state, message, _) = w.ended(&run);
    assert_eq!(state, "failed");
    assert!(message.unwrap().contains("no such package"));
}

#[cfg(windows)]
#[test]
fn a_direct_run_keeps_the_folder_and_has_a_checkpoint() {
    for kind in ["project", "worktree"] {
        let w = World::new();
        let t = w.thread();
        let cli = w.script(&["echo hi>direct.txt", script::DONE]);
        let req = w.build(&t, Provider::Claude, cli);
        w.store
            .conn()
            .execute(
                "UPDATE threads SET place=?1",
                [json!({"kind":kind}).to_string()],
            )
            .unwrap();
        let id = start_build(&w.core, req).unwrap();
        assert_eq!(w.ended(&id), ("done".into(), None, "none".into()));
        let path = crate::commits::work_of(&w.store, &t).unwrap().folder;
        assert!(path.join("direct.txt").exists());
        assert_eq!(w.root.join("direct.txt").exists(), kind == "project");
        let run = &w.shown(&t).runs[0];
        let build = run.build.as_ref().unwrap();
        assert_eq!(build["checkpoint"], true);
        assert_eq!(build["changed"][0]["path"], "direct.txt");
        crate::checkpoint::restore(&path, &id).unwrap();
        assert!(!path.join("direct.txt").exists());
    }
}
