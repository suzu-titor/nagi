use super::*;
use crate::{
    browser::{BlockKind, PageBlock, PageOmitted},
    research::{self, NewSource, Place, SourceKind, SourceText},
};

/// A hidden notebook with a page, a research, a source and a highlight, and a visible page.
struct Made {
    store: Store,
    book: String,
    page: String,
    open: String,
    study: String,
    source: String,
    mark: String,
}

fn made() -> Made {
    let store = Store::in_memory().unwrap();
    store
        .conn()
        .execute(
            "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
             VALUES ('w', 'w', NULL, 0, 1, 1)",
            [],
        )
        .unwrap();
    let cover = Cover::cloth("sand", "book");
    let book = notebook_create_one(&store, "w", "Diary", cover).unwrap().id;
    let other = notebook_create_one(&store, "w", "Recipes", cover)
        .unwrap()
        .id;
    let page = create(&store, "w", Some(&book), "Secret", "a secret", vec![])
        .unwrap()
        .id;
    let open = create(&store, "w", Some(&other), "Soup", "salt", vec![])
        .unwrap()
        .id;
    let study = research::create_in(&store, "w", "Study", "", cover, Some(&book))
        .unwrap()
        .id;
    let source = research::add_source(&store, "w", &study, web()).unwrap();
    let place = Place {
        block_id: "p1".into(),
        start: 0,
        end_block_id: "p1".into(),
        end: 3,
    };
    let mark =
        research::add_highlight(&store, "w", &source.source.id, &place, "amber", "").unwrap();
    set_hidden(&store, "w", &book, true).unwrap();
    Made {
        store,
        book,
        page,
        open,
        study,
        source: source.source.id,
        mark: mark.id,
    }
}

fn web() -> NewSource {
    NewSource {
        kind: SourceKind::Page,
        url: Some("https://example.com/a".into()),
        path: None,
        note_id: None,
        title: "Read".into(),
        text: SourceText {
            captured_at: 1,
            blocks: vec![PageBlock {
                id: "p1".into(),
                kind: BlockKind::Paragraph,
                level: None,
                text: "Words".into(),
            }],
            omitted: PageOmitted {
                truncated: false,
                frames: 0,
                fields: 0,
                scans: None,
                transcript: None,
            },
        },
    }
}

fn note(id: &str) -> ContextAttachment {
    ContextAttachment::Note {
        id: id.into(),
        title: "Secret".into(),
        content: "a secret".into(),
        sources: vec![],
        part: None,
    }
}

fn kept_text(id: &str, url: &str) -> ContextAttachment {
    serde_json::from_value(serde_json::json!({
        "kind": "page", "id": id, "title": "Read", "label": "S1", "tabId": "",
        "source": { "url": url, "title": "Read", "capturedAt": 1 },
        "blocks": [], "omitted": { "truncated": false, "frames": 0, "fields": 0 },
    }))
    .unwrap()
}

#[test]
fn everything_of_a_hidden_notebook_is_refused_and_nothing_else() {
    let m = made();
    let refused = |item: ContextAttachment| check_context(&m.store, &[item]);
    for id in [
        m.page.clone(),
        format!("{}:k3x9", m.page),
        format!("notebook:{}", m.book),
        format!("research:{}", m.study),
        format!("highlight:{}", m.mark),
    ] {
        let said = refused(note(&id)).unwrap_err().to_string();
        assert!(said.contains("Let AI see it"), "{id}: {said}");
    }
    assert!(refused(kept_text(&m.source, "https://example.com/a")).is_err());
    assert!(refused(kept_text("x", &format!("nagi:source/{}", m.source))).is_err());
    refused(note(&m.open)).unwrap();
    refused(note(&format!("thread:{}", m.page))).unwrap();
    // The page in the browser is not the notebook's copy of it.
    refused(kept_text("new-reading", "https://example.com/a")).unwrap();

    let ids = unseen_ids(&m.store).unwrap();
    for id in [&m.book, &m.page, &m.study, &m.source, &m.mark] {
        assert!(ids.contains(id));
    }
    assert!(!ids.contains(&m.open));

    set_hidden(&m.store, "w", &m.book, false).unwrap();
    refused(note(&m.page)).unwrap();
    assert!(unseen_ids(&m.store).unwrap().is_empty());
}

#[test]
fn a_hidden_page_is_not_copied_into_a_research_that_is_seen() {
    let m = made();
    let cover = Cover::cloth("sand", "book");
    let seen = research::create(&m.store, "w", "Open", "", cover)
        .unwrap()
        .id;
    let copy = || NewSource {
        kind: SourceKind::Note,
        url: None,
        note_id: Some(m.page.clone()),
        ..web()
    };
    assert!(research::add_source(&m.store, "w", &seen, copy()).is_err());
    // Its own research is hidden with it, so keeping it there gives nothing away.
    research::add_source(&m.store, "w", &m.study, copy()).unwrap();
    // One that was copied before is hidden from then on.
    set_hidden(&m.store, "w", &m.book, false).unwrap();
    let early = research::add_source(&m.store, "w", &seen, copy()).unwrap();
    set_hidden(&m.store, "w", &m.book, true).unwrap();
    assert!(unseen(&m.store.conn(), &early.source.id).unwrap());
}

#[test]
fn a_copy_of_a_hidden_notebook_stays_hidden_and_a_new_one_is_seen() {
    let m = made();
    let copy = transfer(&m.store, "w", &m.book, "w", TransferMode::Copy).unwrap();
    assert!(copy.hidden_from_ai);
    let new = notebook_create_one(&m.store, "w", "New", Cover::cloth("sand", "book")).unwrap();
    assert!(!new.hidden_from_ai);
}
