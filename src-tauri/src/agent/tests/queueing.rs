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

#[test]
fn a_hidden_page_neither_waits_nor_is_asked_about() {
    use crate::notes;
    let w = World::new();
    let thread = w.thread();
    let page = notes::create(&w.store, &w.project, None, "Secret", "a secret", vec![]).unwrap();
    notes::set_hidden(&w.store, &w.project, &page.notebook_id, true).unwrap();
    let context = [ContextAttachment::Note {
        id: page.id.clone(),
        title: page.title.clone(),
        content: page.body.clone(),
        sources: vec![],
        part: None,
    }];
    let refused = |e: AppError| assert!(e.to_string().contains("Let AI see it"), "{e}");
    refused(queue::add(&w.store, &thread, "Look", &context, "build").unwrap_err());
    let mut request = w.ask(&w.thread(), w.at("never-run"));
    request.message.context = context.to_vec();
    refused(start_ask(&w.core, request).unwrap_err());
    // A question that would write into it is one about it.
    let mut request = w.ask(&w.thread(), w.at("never-run"));
    request.target = Some(NoteTarget {
        note_id: page.id,
        original: String::new(),
        action: "ask".into(),
        outcome: "open".into(),
    });
    refused(start_ask(&w.core, request).unwrap_err());
}
