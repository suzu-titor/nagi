use super::*;
use crate::{agent::usage, store::now_ms};

#[test]
fn what_was_used_is_counted_once_and_only_when_nagi_did_it() {
    let w = World::new();
    let thread = w.thread();
    for id in ["a", "b"] {
        w.past(id, &thread);
    }
    let now = now_ms();
    w.sql(&format!(
        r#"UPDATE agent_runs SET started_at = {now} - 5000, ended_at = {now}, model = 'opus';
        UPDATE agent_runs SET queued_at = 1, tokens = '{{"input":10,"output":5,"cached":100}}' WHERE id = 'a';
        UPDATE agent_runs SET queued_at = 2 WHERE id = 'b';"#
    ));
    let one = |found: Vec<usage::Used>| {
        assert_eq!(found.len(), 1);
        found.into_iter().next().unwrap()
    };
    let counted = one(usage::used(&w.store, 30, now).unwrap());
    assert_eq!((counted.messages, counted.unknown), (2, 1));
    assert_eq!(
        (counted.input, counted.output, counted.cached),
        (10, 5, 100)
    );
    assert_eq!(counted.took, 10_000);
    assert_eq!(counted.workspace_id, w.project);

    // The same messages in a copy of the conversation.
    threads::copy_thread(&w.store, &thread, Origin::Build, None).unwrap();
    assert_eq!(one(usage::used(&w.store, 30, now).unwrap()), counted);

    // From another program, before Nagi had it.
    w.sql(&format!(
        "UPDATE threads SET brought_from = 't3:' || id, created_at = {now}"
    ));
    assert!(usage::used(&w.store, 30, now).unwrap().is_empty());
    w.sql("UPDATE threads SET brought_from = NULL");
    w.sql(&format!(
        "UPDATE agent_runs SET started_at = {now} - 40 * 86400000"
    ));
    assert!(usage::used(&w.store, 30, now).unwrap().is_empty());
}
