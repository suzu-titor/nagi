use super::*;
use crate::{
    browser::{BlockKind, PageBlock, PageOmitted},
    notes::{self, Cover, Note},
    store::{Store, MIGRATIONS},
};

fn store_with(ids: &[&str]) -> Store {
    let store = Store::in_memory().unwrap();
    for id in ids {
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES (?1, ?1, NULL, 0, 1, 1)",
                [id],
            )
            .unwrap();
    }
    store
}

fn research(store: &Store, workspace: &str, title: &str) -> Research {
    create(store, workspace, title, "", Cover::cloth("teal", "wave")).unwrap()
}

fn kept(texts: &[&str]) -> SourceText {
    let block = |(at, text): (usize, &&str)| PageBlock {
        id: format!("p{}", at + 1),
        kind: BlockKind::Paragraph,
        level: None,
        text: text.to_string(),
    };
    SourceText {
        captured_at: 7,
        blocks: texts.iter().enumerate().map(block).collect(),
        omitted: PageOmitted {
            truncated: false,
            frames: 0,
            fields: 0,
            scans: None,
            transcript: None,
        },
    }
}

fn web(url: &str, title: &str, texts: &[&str]) -> NewSource {
    NewSource {
        kind: SourceKind::Page,
        url: Some(url.into()),
        path: None,
        note_id: None,
        title: title.into(),
        text: kept(texts),
    }
}

fn add(store: &Store, research: &str, name: &str, texts: &[&str]) -> ResearchSource {
    let url = format!("https://example.com/{name}");
    add_source(store, "w", research, web(&url, name, texts))
        .unwrap()
        .source
}

fn place(block: &str, start: usize, end_block: &str, end: usize) -> Place {
    Place {
        block_id: block.into(),
        start,
        end_block_id: end_block.into(),
        end,
    }
}

fn names(store: &Store, research: &str) -> Vec<String> {
    let all = sources(store, "w", Some(research)).unwrap();
    all.into_iter().map(|s| s.title).collect()
}

fn page(store: &Store, notebook: &str) -> Note {
    notes::create(store, "w", Some(notebook), "Page", "Text", vec![]).unwrap()
}

#[test]
fn research_comes_with_a_notebook_that_follows_its_name_until_it_gets_its_own() {
    let store = store_with(&["w"]);
    let made = create(
        &store,
        "w",
        "  Tides ",
        "Why twice a day?",
        Cover::cloth("teal", "wave"),
    )
    .unwrap();
    assert_eq!((made.title.as_str(), made.sources), ("Tides", 0));
    let title = || notebook(&store, "w", &made.id).unwrap().title;
    assert_eq!(title(), "Tides");

    let rename = |to: &str| {
        update(
            &store,
            "w",
            &made.id,
            to,
            "",
            ResearchStatus::Ongoing,
            false,
        )
        .unwrap()
    };
    rename("Tides at home");
    assert_eq!(title(), "Tides at home");
    let book = notebook(&store, "w", &made.id).unwrap();
    notes::notebook_update_one(
        &store,
        "w",
        &book.id,
        "Field notes",
        Cover::cloth("sand", "book"),
    )
    .unwrap();
    rename("Tides away");
    assert_eq!(title(), "Field notes");
    assert!(update(&store, "w", &made.id, " ", "", ResearchStatus::Done, false).is_err());
}

#[test]
fn deleted_research_comes_back_whole_and_its_notebook_never_leaves() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let source = add(&store, &made.id, "one", &["The sea rises."]);
    add_highlight(
        &store,
        "w",
        &source.id,
        &place("p1", 4, "p1", 7),
        "amber",
        "",
    )
    .unwrap();
    delete(&store, "w", &made.id).unwrap();
    assert!(list(&store, "w").unwrap().is_empty());
    assert!(sources(&store, "w", None).unwrap().is_empty());
    assert!(text(&store, "w", &source.id, false).is_err());
    assert_eq!(notes::notebook_list_all(&store, "w").unwrap().len(), 1);
    assert!(delete(&store, "w", &made.id).is_err(), "only once");

    let back = restore(&store, "w", &made.id).unwrap();
    assert_eq!((back.sources, back.highlights), (1, 1));
    assert_eq!(back.notebook_id, made.notebook_id);
}

#[test]
fn a_deleted_notebook_is_made_anew_when_it_is_needed() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    notes::notebook_delete_one(&store, "w", made.notebook_id.as_deref().unwrap()).unwrap();
    assert_eq!(list(&store, "w").unwrap()[0].notebook_id, None);
    let anew = notebook(&store, "w", &made.id).unwrap();
    assert_eq!(anew.title, "Tides");
    assert_ne!(Some(&anew.id), made.notebook_id.as_ref());
    assert_eq!(notebook(&store, "w", &made.id).unwrap().id, anew.id);
}

#[test]
fn archived_and_done_are_remembered_apart() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let set = |status, archived| {
        update(&store, "w", &made.id, "Tides", "", status, archived).unwrap();
        let now = list(&store, "w").unwrap().remove(0);
        (now.status, now.archived)
    };
    use ResearchStatus::*;
    assert_eq!(set(Done, true), (Done, true));
    assert_eq!(set(Done, false), (Done, false));
    assert_eq!(set(Ongoing, true), (Ongoing, true));
    add(&store, &made.id, "one", &["Text."]);
    assert!(
        sources(&store, "w", None).unwrap().is_empty(),
        "the home leaves out what was archived"
    );
}

#[test]
fn a_page_is_kept_once_with_its_text_and_a_clean_address() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let new = || {
        web(
            "https://me:pw@example.com/a?id=4&token=abc#part",
            "Tides",
            &["The sea rises.", "And falls."],
        )
    };
    let first = add_source(&store, "w", &made.id, new()).unwrap();
    assert!(first.added);
    let source = first.source;
    assert_eq!(source.url.as_deref(), Some("https://example.com/a?id=4"));
    assert_eq!((source.characters, source.captured_at), (24, 7));
    let again = add_source(&store, "w", &made.id, new()).unwrap();
    assert!(!again.added && again.source.id == source.id);
    // Two passages of one page are two sources.
    for _ in 0..2 {
        let mut passage = new();
        passage.kind = SourceKind::Selection;
        assert!(add_source(&store, "w", &made.id, passage).unwrap().added);
    }

    assert!(!source.read);
    text(&store, "w", &source.id, false).unwrap();
    assert_eq!(list(&store, "w").unwrap()[0].last_read, None);
    let blocks = text(&store, "w", &source.id, true).unwrap();
    assert_eq!(blocks[1].text, "And falls.");
    let now = list(&store, "w").unwrap().remove(0);
    assert_eq!(now.last_read.unwrap().title, "Tides");
    assert_eq!((now.sources, now.unread), (3, 2));
    let unread = update_source(&store, "w", &source.id, "Tides", &[], false).unwrap();
    assert!(!unread.read);
}

#[test]
fn files_stay_in_the_project_and_notes_in_the_workspace() {
    let store = store_with(&["w", "other"]);
    let made = research(&store, "w", "Tides");
    let from = |kind, path: Option<&str>, note: Option<&str>| {
        let new = NewSource {
            kind,
            url: None,
            path: path.map(Into::into),
            note_id: note.map(Into::into),
            title: "Kept".into(),
            text: kept(&["Text."]),
        };
        add_source(&store, "w", &made.id, new)
    };
    let file = from(SourceKind::File, Some("docs\\./tides.md"), None).unwrap();
    if cfg!(windows) {
        assert_eq!(file.source.path.as_deref(), Some("docs/tides.md"));
    }
    for path in ["../secret", "C:\\secret", "/secret", "a:b", ""] {
        assert!(from(SourceKind::File, Some(path), None).is_err(), "{path}");
    }
    assert!(from(SourceKind::Page, None, None).is_err());

    let mine = page(&store, made.notebook_id.as_deref().unwrap());
    assert!(from(SourceKind::Note, None, Some(&mine.id)).unwrap().added);
    let theirs = notes::create(&store, "other", None, "Theirs", "", vec![]).unwrap();
    assert!(from(SourceKind::Note, None, Some(&theirs.id)).is_err());
}

#[test]
fn sources_keep_the_order_and_folder_they_are_given() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let ids: Vec<String> = ["one", "two", "three"]
        .iter()
        .map(|name| add(&store, &made.id, name, &["Text."]).id)
        .collect();
    move_source(&store, "w", &ids[2], None, Some(0)).unwrap();
    assert_eq!(names(&store, &made.id), ["three", "one", "two"]);

    let folder = create_folder(&store, "w", &made.id, "Theory").unwrap();
    move_source(&store, "w", &ids[0], Some(&folder.id), None).unwrap();
    let folder_of = |id: &str| {
        let all = sources(&store, "w", Some(&made.id)).unwrap();
        all.into_iter().find(|s| s.id == id).unwrap().folder_id
    };
    assert_eq!(folder_of(&ids[0]).as_ref(), Some(&folder.id));
    delete_folder(&store, "w", &made.id, &folder.id, true).unwrap();
    assert!(folders(&store, "w", &made.id).unwrap().is_empty());
    assert_eq!(folder_of(&ids[0]), None);
    assert!(move_source(&store, "w", &ids[1], Some(&folder.id), None).is_err());
    delete_folder(&store, "w", &made.id, &folder.id, false).unwrap();
    assert_eq!(folder_of(&ids[0]).as_ref(), Some(&folder.id));

    let other = research(&store, "w", "Lamps");
    let foreign = create_folder(&store, "w", &other.id, "Elsewhere").unwrap();
    assert!(move_source(&store, "w", &ids[0], Some(&foreign.id), None).is_err());
}

#[test]
fn search_finds_titles_tags_and_words_with_what_is_around_them() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let long = format!(
        "{} The moon İ pulls the sea. {}",
        "a ".repeat(80),
        "b ".repeat(80)
    );
    let one = add(&store, &made.id, "one", &["Nothing here.", &long]);
    let two = add(&store, &made.id, "two", &["Nothing here."]);
    update_source(
        &store,
        "w",
        &two.id,
        "Two",
        &["Moon ".into(), "moon".into()],
        false,
    )
    .unwrap();

    let found = search(&store, "w", &made.id, "MOON").unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].source_id, one.id);
    assert_eq!(found[0].block_id.as_deref(), Some("p2"));
    let passage = found[0].passage.as_deref().unwrap();
    assert!(passage.starts_with('…') && passage.ends_with('…'));
    assert!(passage.contains("The moon İ pulls the sea."), "{passage}");
    assert_eq!(
        (found[1].source_id.as_str(), &found[1].passage),
        (two.id.as_str(), &None)
    );
    let tags = &sources(&store, "w", Some(&made.id)).unwrap()[1].tags;
    assert_eq!(tags, &["Moon"], "the same tag once");
}

#[test]
fn a_highlight_takes_its_words_from_the_kept_text() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let source = add(&store, &made.id, "one", &["High 🌊 water.", "Low water."]);
    let mark = |at: Place| add_highlight(&store, "w", &source.id, &at, "green", "Check");
    // The wave takes two units, as it does in the interface.
    let one = mark(place("p1", 5, "p1", 13)).unwrap();
    assert_eq!(one.text, "🌊 water");
    let across = mark(place("p1", 8, "p2", 3)).unwrap();
    assert_eq!(across.text, "water.\nLow");
    for wrong in [
        place("p1", 6, "p1", 9),
        place("p1", 0, "p1", 99),
        place("p2", 0, "p1", 4),
        place("p1", 4, "p1", 5),
        place("p9", 0, "p9", 4),
    ] {
        assert!(mark(wrong.clone()).is_err(), "{wrong:?}");
    }
    let all = place("p2", 0, "p2", 10);
    assert!(add_highlight(&store, "w", &source.id, &all, "blue", "").is_err());

    let changed = update_highlight(&store, "w", &one.id, "rose", "Checked").unwrap();
    assert_eq!(
        (changed.color.as_str(), changed.note.as_str()),
        ("rose", "Checked")
    );
    delete_highlight(&store, "w", &one.id).unwrap();
    assert_eq!(highlights(&store, "w", &made.id).unwrap().len(), 1);
    restore_highlight(&store, "w", &one.id).unwrap();
    assert_eq!(highlights(&store, "w", &made.id).unwrap()[0], changed);
}

#[test]
fn highlights_follow_their_words_when_a_source_is_read_again() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let source = add(&store, &made.id, "one", &["High water.", "Low water."]);
    let mark = |at: Place| add_highlight(&store, "w", &source.id, &at, "amber", "").unwrap();
    let stays = mark(place("p2", 0, "p2", 3));
    let goes = mark(place("p1", 0, "p1", 4));
    let across = mark(place("p1", 5, "p2", 3));

    let anew = kept(&["News.", "At last: High water.", "Low water."]);
    set_text(&store, "w", &source.id, "", anew).unwrap();
    let now = |id: &str| {
        let all = highlights(&store, "w", &made.id).unwrap();
        all.into_iter().find(|h| h.id == id).unwrap()
    };
    assert_eq!(now(&stays.id).place, Some(place("p3", 0, "p3", 3)));
    assert_eq!(now(&goes.id).place, Some(place("p2", 9, "p2", 13)));
    assert_eq!(now(&across.id).place, Some(place("p2", 14, "p3", 3)));

    set_text(&store, "w", &source.id, "New title", kept(&["Low water."])).unwrap();
    let lost = now(&goes.id);
    assert_eq!((lost.place, lost.text.as_str()), (None, "High"));
    assert_eq!(now(&stays.id).place, Some(place("p1", 0, "p1", 3)));
    assert_eq!(names(&store, &made.id), ["New title"]);
    // The words are back, so the highlight is too.
    set_text(&store, "w", &source.id, "", kept(&["High water."])).unwrap();
    assert_eq!(now(&goes.id).place, Some(place("p1", 0, "p1", 4)));
}

#[test]
fn a_highlight_of_a_repeated_word_moves_with_its_sentence() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let source = add(
        &store,
        &made.id,
        "one",
        &["The harbour is quiet.", "The harbour is busy."],
    );
    // "harbour" in the second paragraph.
    let mark = add_highlight(
        &store,
        "w",
        &source.id,
        &place("p2", 4, "p2", 11),
        "amber",
        "",
    )
    .unwrap();
    assert_eq!(mark.text, "harbour");
    set_text(
        &store,
        "w",
        &source.id,
        "",
        kept(&["The harbour is busy.", "The harbour is quiet."]),
    )
    .unwrap();
    let now = highlights(&store, "w", &made.id).unwrap().remove(0);
    let blocks = text(&store, "w", &source.id, false).unwrap();
    let around = |place: &Place| {
        let block = blocks.iter().find(|b| b.id == place.block_id).unwrap();
        block.text.clone()
    };
    // The person marked "harbour" in "The harbour is busy." After the swap that
    // sentence is the first block, so the mark should move with those words.
    assert_eq!(
        now.place.as_ref().map(around).as_deref(),
        Some("The harbour is busy."),
        "highlight stayed at {:?}",
        now.place
    );
}

#[test]
fn another_workspace_can_not_see_or_change_any_of_it() {
    let store = store_with(&["w", "other"]);
    let made = research(&store, "w", "Tides");
    let source = add(&store, &made.id, "one", &["The sea rises."]);
    let folder = create_folder(&store, "w", &made.id, "Theory").unwrap();
    let all = place("p1", 0, "p1", 3);
    let mark = add_highlight(&store, "w", &source.id, &all, "amber", "").unwrap();
    let (r, s, h) = (&made.id, &source.id, &mark.id);
    let o = "other";

    assert!(list(&store, o).unwrap().is_empty());
    assert!(sources(&store, o, None).unwrap().is_empty());
    let refused = [
        open(&store, o, r).is_err(),
        update(&store, o, r, "X", "", ResearchStatus::Done, true).is_err(),
        notebook(&store, o, r).is_err(),
        delete(&store, o, r).is_err(),
        folders(&store, o, r).is_err(),
        create_folder(&store, o, r, "X").is_err(),
        rename_folder(&store, o, r, &folder.id, "X").is_err(),
        delete_folder(&store, o, r, &folder.id, true).is_err(),
        sources(&store, o, Some(r)).is_err(),
        add_source(&store, o, r, web("https://a.example/", "X", &["X"])).is_err(),
        set_text(&store, o, s, "X", kept(&["X"])).is_err(),
        text(&store, o, s, true).is_err(),
        update_source(&store, o, s, "X", &[], true).is_err(),
        move_source(&store, o, s, None, None).is_err(),
        delete_source(&store, o, s).is_err(),
        search(&store, o, r, "sea").is_err(),
        highlights(&store, o, r).is_err(),
        add_highlight(&store, o, s, &all, "amber", "").is_err(),
        update_highlight(&store, o, h, "rose", "X").is_err(),
        delete_highlight(&store, o, h).is_err(),
    ];
    assert_eq!(refused, [true; 20]);
    delete_highlight(&store, "w", h).unwrap();
    assert!(restore_highlight(&store, o, h).is_err());
    delete_source(&store, "w", s).unwrap();
    assert!(restore_source(&store, o, s).is_err());
    delete(&store, "w", r).unwrap();
    assert!(restore(&store, o, r).is_err());
}

#[test]
fn a_conversation_must_be_of_this_workspace_and_can_leave_without_the_research() {
    let store = store_with(&["w", "other"]);
    let made = research(&store, "w", "Tides");
    for (id, workspace) in [("mine", "w"), ("theirs", "other")] {
        store
            .conn()
            .execute(
                "INSERT INTO threads (id, workspace_id, title, created_at, updated_at)
                 VALUES (?1, ?2, 'Talk', 1, 1)",
                [id, workspace],
            )
            .unwrap();
    }
    assert!(set_thread(&store, "w", &made.id, "theirs").is_err());
    set_thread(&store, "w", &made.id, "mine").unwrap();
    let thread = || list(&store, "w").unwrap().remove(0).thread_id;
    assert_eq!(thread().as_deref(), Some("mine"));
    store.conn().execute("DELETE FROM threads", []).unwrap();
    assert_eq!(thread(), None);
}

#[test]
fn text_that_is_malformed_or_too_long_is_refused() {
    let store = store_with(&["w"]);
    let made = research(&store, "w", "Tides");
    let refused = |change: fn(&mut SourceText)| {
        let mut new = web("https://example.com/", "X", &["One.", "Two."]);
        change(&mut new.text);
        add_source(&store, "w", &made.id, new).is_err()
    };
    assert!(refused(|text| text.blocks[1].id = "p1".into()));
    assert!(refused(|text| text.blocks[1].id = "p 2".into()));
    assert!(refused(|text| text.blocks[1].text = "x".repeat(500_001)));
    assert!(refused(|text| text.captured_at = -1));
    assert!(
        !refused(|text| text.blocks.clear()),
        "an address can wait for its text"
    );
}

/// Notebooks from before this version look and read as they did.
#[test]
fn existing_notebooks_are_left_as_they_were() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    {
        let conn = Connection::open(&path).unwrap();
        for sql in &MIGRATIONS[..7] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 7).unwrap();
        conn.execute_batch(
            "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                VALUES ('w', 'Sea', NULL, 0, 1, 1);
             INSERT INTO notebooks VALUES
                ('b1', 'w', 'Tides', 'blue', 'wave', 1, 5, NULL),
                ('b2', 'w', 'Old', 'rose', 'star', 1, 6, 6);
             INSERT INTO notes VALUES ('n1', 'w', 'b1', 'Page', 'Said.[^abc123]', 0, 1, 5, NULL);
             INSERT INTO note_sources VALUES ('n1', 'abc123', 'https://a.example/', 'A', 3, 'Q', 0);",
        )
        .unwrap();
    }
    let store = Store::open(&path).unwrap();
    let books = notes::notebook_list_all(&store, "w").unwrap();
    assert_eq!(books.len(), 1);
    let book = &books[0];
    assert_eq!(
        (book.title.as_str(), book.color.as_str()),
        ("Tides", "blue")
    );
    assert_eq!(
        (book.texture.as_str(), &book.picture, book.updated_at),
        ("cloth", &None, 5)
    );
    let page = notes::list(&store, "w", Some("b1")).unwrap().remove(0);
    assert_eq!(
        (page.body.as_str(), page.sources.len()),
        ("Said.[^abc123]", 1)
    );
    assert!(list(&store, "w").unwrap().is_empty());
}

#[test]
fn a_favourite_stays_one_and_was_not_changed_by_it() {
    let store = store_with(&["w", "other"]);
    let tides = research(&store, "w", "Tides");
    assert!(!tides.favorite);
    set_favorite(&store, "w", &tides.id, true).unwrap();
    let kept = &list(&store, "w").unwrap()[0];
    assert!(kept.favorite);
    assert_eq!(kept.updated_at, tides.updated_at);
    assert!(set_favorite(&store, "other", &tides.id, false).is_err());
    assert!(open(&store, "w", &tides.id).unwrap().favorite);
}

#[test]
fn a_question_being_written_is_kept_for_its_project() {
    let store = store_with(&["w", "other"]);
    assert_eq!(draft(&store, "w").unwrap(), None);
    let first = serde_json::json!({ "text": "Why do tides differ?" });
    save_draft(&store, "w", Some(&first)).unwrap();
    let second = serde_json::json!({ "text": "When does it dry?", "chosen": [1] });
    save_draft(&store, "w", Some(&second)).unwrap();
    assert_eq!(draft(&store, "w").unwrap(), Some(second));
    assert_eq!(draft(&store, "other").unwrap(), None);
    let long = serde_json::json!("x".repeat(9_000_000));
    assert!(save_draft(&store, "w", Some(&long)).is_err());
    save_draft(&store, "w", None).unwrap();
    assert_eq!(draft(&store, "w").unwrap(), None);
    assert!(save_draft(&store, "nowhere", None).is_err());
}

mod handed {
    use super::*;

    fn asked(store: &Store) -> Handoff {
        let research = research(store, "w", "Tides");
        store
            .conn()
            .execute_batch(
                "INSERT INTO threads(id, workspace_id, title, created_at, updated_at)
                 VALUES('asks', 'w', 'Asks', 1, 1), ('works', 'w', 'Works', 1, 1);",
            )
            .unwrap();
        Handoff {
            id: "h".into(),
            kind: "research".into(),
            from_thread_id: Some("asks".into()),
            workspace_id: "w".into(),
            thread_id: Some("works".into()),
            research_id: Some(research.id),
            text: "Look into tides".into(),
            state: "working".into(),
            detail: serde_json::json!({ "step": "plan" }),
            created_at: 5,
        }
    }

    #[test]
    fn what_was_handed_on_is_kept_and_stops_with_nagi() {
        let store = store_with(&["w"]);
        let mut item = asked(&store);
        keep_handoff(&store, &item).unwrap();
        item.detail = serde_json::json!({ "step": "read" });
        // Only how far it is can change.
        let text = std::mem::replace(&mut item.text, "Something else".into());
        keep_handoff(&store, &item).unwrap();
        item.text = text;
        assert_eq!(handed_on(&store).unwrap(), [item.clone()]);

        stop_unfinished(&store).unwrap();
        item.state = "stopped".into();
        assert_eq!(handed_on(&store).unwrap(), [item.clone()]);
        item.state = "done".into();
        keep_handoff(&store, &item).unwrap();
        stop_unfinished(&store).unwrap();
        assert_eq!(handed_on(&store).unwrap()[0].state, "done");
    }

    #[test]
    fn it_belongs_to_one_project_and_goes_with_its_conversation() {
        let store = store_with(&["w", "other"]);
        let item = asked(&store);
        let elsewhere = Handoff {
            workspace_id: "other".into(),
            ..item.clone()
        };
        assert!(keep_handoff(&store, &elsewhere).is_err());
        let long = Handoff {
            text: "x".repeat(20_001),
            ..item.clone()
        };
        assert!(keep_handoff(&store, &long).is_err());
        let nowhere = Handoff {
            thread_id: None,
            ..item.clone()
        };
        assert!(keep_handoff(&store, &nowhere).is_err());
        assert!(handed_on(&store).unwrap().is_empty());

        keep_handoff(&store, &item).unwrap();
        let remove = |id: &str| {
            let sql = "DELETE FROM threads WHERE id = ?1";
            store.conn().execute(sql, [id]).unwrap();
        };
        remove("asks");
        assert_eq!(handed_on(&store).unwrap()[0].from_thread_id, None);
        remove("works");
        assert!(handed_on(&store).unwrap().is_empty());

        // The Build service keeps its conversations itself.
        let build = Handoff {
            kind: "build".into(),
            from_thread_id: None,
            thread_id: None,
            research_id: None,
            ..item
        };
        keep_handoff(&store, &build).unwrap();
        assert_eq!(handed_on(&store).unwrap(), [build]);
    }
}
