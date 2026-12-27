use super::*;
use crate::{
    agent::{
        rail::{self, Mark},
        siblings::{begin, choose, results},
    },
    commits::WorkPlace,
};

fn in_worktree(w: &World, thread: &str) {
    let place = json!({ "kind": "worktree", "base": "main" }).to_string();
    let set = "UPDATE threads SET place = ?2 WHERE id = ?1";
    let conn = w.store.conn();
    conn.execute(set, params![thread, place]).unwrap();
}

/// Lets one build with `lines` as its work, and gives the folder it was in.
fn builds(w: &World, thread: &str, lines: &[&str]) -> PathBuf {
    let cli = w.script(&[lines, &[script::DONE]].concat());
    let run = start_build(&w.core, w.build(thread, Provider::Claude, cli)).unwrap();
    let ended = w.ended(&run);
    assert_eq!(ended.0, "done", "{ended:?}");
    crate::commits::work_of(&w.store, thread).unwrap().folder
}

#[test]
fn only_a_new_conversation_in_a_worktree_is_given_to_several() {
    let w = World::new();
    let first = w.thread();
    assert!(begin(&w.store, &first, 1).is_err(), "it has no folder");
    in_worktree(&w, &first);
    assert!(begin(&w.store, &first, 0).is_err());
    assert!(begin(&w.store, &first, 4).is_err());
    let all = begin(&w.store, &first, 2).unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(all[0].id, first);
    for one in &all {
        assert_eq!(one.job.as_deref(), Some(&*first));
        let Some(WorkPlace::Worktree { base, path, .. }) = &one.place else {
            panic!("{one:?}");
        };
        assert_eq!((base.as_deref(), path), (Some("main"), &None));
    }
    assert!(
        begin(&w.store, &all[1].id, 1).is_err(),
        "it is tied already"
    );
    assert!(results(&w.store, &w.agents, &w.thread())
        .unwrap()
        .is_empty());
}

#[cfg(windows)]
#[test]
fn one_is_kept_and_the_work_of_the_others_stays_on_their_branches() {
    let w = World::new();
    let first = w.thread();
    in_worktree(&w, &first);
    let other = begin(&w.store, &first, 1).unwrap()[1].id.clone();
    let here = builds(&w, &first, &["echo one>mine.txt"]);
    let there = builds(&w, &other, &["echo two>theirs.txt", "echo more>>a.txt"]);
    assert_ne!(here, there);

    let seen = results(&w.store, &w.agents, &other).unwrap();
    let names = |n: usize| -> Vec<&str> { seen[n].files.iter().map(|f| &*f.path).collect() };
    assert_eq!(names(0), ["mine.txt"]);
    assert_eq!(names(1), ["a.txt", "theirs.txt"]);
    assert!(seen[1].diff.contains("+more"));
    assert_eq!(seen[1].state.as_deref(), Some("done"));

    let (_, chosen) = choose(&w.store, &w.agents, &first, true, |_| {}).unwrap();
    assert!(chosen.stayed.is_empty(), "{chosen:?}");
    assert!(here.is_dir() && !there.exists());
    let listed = threads::list_threads(&w.store, &w.agents, &w.project).unwrap();
    for one in &listed {
        assert_eq!(one.thread.job, None);
        assert_eq!(one.archived, one.thread.id == other);
    }
    let Some(WorkPlace::Worktree { branch, .. }) =
        threads::get_thread(&w.store, &other).unwrap().place
    else {
        panic!();
    };
    let kept = git_cmd(
        &w.root,
        &["show", &format!("{}:theirs.txt", branch.unwrap())],
    );
    assert_eq!(kept.trim(), "two");

    // Going on with it later brings its folder back, with everything in it.
    rail::mark(&w.store, &w.agents, &other, Mark::Restore).unwrap();
    assert_eq!(builds(&w, &other, &["echo again>again.txt"]), there);
    assert_eq!(read(there.join("theirs.txt")).trim(), "two");
}

#[cfg(windows)]
#[test]
fn a_folder_with_what_git_should_not_keep_stays() {
    let w = World::new();
    let first = w.thread();
    in_worktree(&w, &first);
    let other = begin(&w.store, &first, 1).unwrap()[1].id.clone();
    let there = builds(&w, &other, &["echo k>.env"]);
    let (_, chosen) = choose(&w.store, &w.agents, &first, true, |_| {}).unwrap();
    assert!(chosen.stayed[0].contains(".env"), "{chosen:?}");
    assert!(there.join(".env").is_file());

    // Nothing is put away while it works, and then nothing has changed.
    let again = w.thread();
    in_worktree(&w, &again);
    let busy = begin(&w.store, &again, 1).unwrap()[1].id.clone();
    let cli = w.script(&[script::FOREVER]);
    let run = start_build(&w.core, w.build(&busy, Provider::Claude, cli)).unwrap();
    assert!(choose(&w.store, &w.agents, &again, true, |_| {}).is_err());
    assert!(threads::get_thread(&w.store, &again).unwrap().job.is_some());
    choose(&w.store, &w.agents, &again, false, |_| {}).unwrap();
    assert!(threads::get_thread(&w.store, &again).unwrap().job.is_none());
    w.agents.abort(&run);
    w.ended(&run);
}
