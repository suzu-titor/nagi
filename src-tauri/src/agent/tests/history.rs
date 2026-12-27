use super::*;

#[test]
fn rewind_and_fork_never_keep_later_native_history() {
    let w = World::new();
    let t = w.thread();
    for id in ["first", "middle", "last"] {
        w.past(id, &t);
    }
    w.sql("UPDATE agent_runs SET session_id='private',text=id");
    let copy = crate::agent::history::fork(&w.store, "middle").unwrap();
    let runs = w.shown(&copy.id).runs;
    assert_eq!(runs.len(), 2);
    assert_ne!(runs[0].id, "first");
    assert_eq!(runs[1].text, "middle");
    assert!(crate::agent::history::rewind(&w.store, &w.agents, "middle", true).is_err());
    assert_eq!(w.shown(&t).runs.len(), 3);
    let returned = crate::agent::history::rewind(&w.store, &w.agents, "middle", false).unwrap();
    assert_eq!(returned.text, "middle");
    assert_eq!(w.shown(&t).runs.len(), 1);
    assert_eq!(w.shown(&copy.id).runs.len(), 2);
    assert_eq!(
        w.store
            .conn()
            .query_row(
                "SELECT count(*) FROM agent_runs WHERE session_id IS NOT NULL",
                [],
                |r| r.get::<_, u32>(0)
            )
            .unwrap(),
        0
    );
}
