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
        note: None,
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
