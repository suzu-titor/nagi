use super::*;
use crate::agent::side::{beside, create};

fn sides(w: &World, thread: &str) -> Vec<String> {
    let found = beside(&w.store.conn(), thread).unwrap();
    found.into_iter().map(|t| t.id).collect()
}

#[test]
fn a_side_chat_stands_beside_one_conversation_and_goes_with_it() {
    let w = World::new();
    let main = w.thread();
    let side = create(&w.store, &main).unwrap();
    assert_eq!(side.side_of.as_deref(), Some(&*main));
    assert_eq!(side.workspace_id, w.project);
    assert_eq!(w.shown(&side.id).draft.mode, "ask");
    // The unused one is given again, and one that was used is not.
    assert_eq!(create(&w.store, &main).unwrap().id, side.id);
    w.past("asked", &side.id);
    let next = create(&w.store, &main).unwrap();
    assert_ne!(next.id, side.id);
    assert_eq!(sides(&w, &main), [&*next.id, &*side.id]);
    // It has no side chats itself.
    assert!(create(&w.store, &side.id).is_err());

    let listed = threads::list_threads(&w.store, &w.agents, &w.project).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].thread.id, main);
    // What was said in it leads to the conversation it stands beside.
    w.sql("UPDATE agent_runs SET text = 'why tidal harmonics' WHERE id = 'asked'");
    let found = threads::find_threads(&w.store, "tidal harmonics").unwrap();
    assert_eq!(found, [&*main]);

    threads::delete_thread(&w.store, &w.agents, &main).unwrap();
    assert!(threads::get_thread(&w.store, &side.id).is_err());
}

#[test]
fn a_quoted_passage_is_not_the_title() {
    let title = |text| threads::auto_title(text).unwrap();
    assert_eq!(title("> The clamp\n> is new.\n\nWhy there?"), "Why there?");
    assert_eq!(title("\n> Only this"), "> Only this");
}

#[test]
fn a_side_chat_moves_with_its_conversation_and_never_alone() {
    let w = World::new();
    let main = w.thread();
    let side = create(&w.store, &main).unwrap();
    w.past("asked", &side.id);
    w.sql(
        "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
         VALUES ('other', 'Other', 'C:/other', 1, 1, 1)",
    );
    let alone = threads::move_thread(&w.store, &w.agents, &side.id, "other");
    assert!(alone.unwrap_err().to_string().contains("side chats"));
    threads::move_thread(&w.store, &w.agents, &main, "other").unwrap();
    let moved = threads::get_thread(&w.store, &side.id).unwrap();
    assert_eq!(moved.workspace_id, "other");
    let run: String = w
        .store
        .conn()
        .query_row("SELECT workspace_id FROM agent_runs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(run, "other");
}
