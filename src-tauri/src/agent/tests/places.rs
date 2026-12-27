use super::*;
use crate::commits::WorkPlace;

#[test]
fn handoffs_and_helpers_default_to_a_copy() {
    let w = World::new();
    let t = w.thread();
    let mut req = w.build(&t, Provider::Claude, PathBuf::new());
    w.sql("UPDATE threads SET place=NULL");
    assert_eq!(place::resolve(&w.store, &req).unwrap(), WorkPlace::Project);
    req.message.context.push(ContextAttachment::Result {
        id: "one".into(),
        title: "Source".into(),
        content: "reference".into(),
    });
    assert_eq!(place::resolve(&w.store, &req).unwrap(), WorkPlace::Copy);
    req.message.context.clear();
    req.place.parent_thread_id = Some("lead".into());
    assert_eq!(place::resolve(&w.store, &req).unwrap(), WorkPlace::Copy);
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
