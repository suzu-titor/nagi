use super::*;

#[test]
fn stop_and_restart_hold_waiting_messages() {
    let w = World::new();
    let thread = w.thread();
    w.running("turn", &thread);
    for text in ["one", "two"] {
        queue::add(&w.store, &thread, text, &[], "build").unwrap();
    }
    let waiting = || queue::list(&w.store.conn(), &thread).unwrap();
    assert!(!waiting().held);
    w.agents.cancel(&w.store, "turn");
    w.end("turn", "cancelled", "none");
    assert!(waiting().held);
    w.sql("UPDATE threads SET queue_held=0");
    recover(&w.store).unwrap();
    let q = waiting();
    assert!(q.held);
    assert_eq!(q.messages.len(), 2);
    let next = &q.messages[0];
    assert_eq!(next.text, "one");
    assert!(queue::claim(&w.store.conn(), &thread, &next.id, 0).is_err());
    w.sql("UPDATE threads SET queue_held=0");
    queue::claim(&w.store.conn(), &thread, &next.id, 0).unwrap();
    assert!(queue::claim(&w.store.conn(), &thread, &next.id, 0).is_err());
    assert_eq!(waiting().messages[0].text, "two");
}

#[test]
fn queue_cannot_turn_a_reading_conversation_into_a_build() {
    let w = World::new();
    let t = threads::create_thread(&w.store, &w.project, Origin::Browse).unwrap();
    assert!(queue::add(&w.store, &t.id, "build", &[], "build").is_err());
}
