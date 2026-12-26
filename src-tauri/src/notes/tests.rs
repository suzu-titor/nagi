use super::*;
use crate::store::Store;
use rusqlite::Connection;
use std::path::Path;

fn store_with(ids: &[&str]) -> Store {
    let store = Store::in_memory().unwrap();
    {
        let conn = store.conn();
        for id in ids {
            conn.execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES (?1, ?1, NULL, 0, 1, 1)",
                [id],
            )
            .unwrap();
        }
    }
    store
}

fn source(url: &str, title: &str) -> PageSource {
    PageSource {
        url: url.into(),
        title: title.into(),
        captured_at: 1_704_067_200_000,
        id: "source1".into(),
        excerpt: None,
    }
}

fn page(store: &Store, workspace: &str, title: &str, body: &str) -> Note {
    create(store, workspace, None, title, body, vec![]).unwrap()
}

fn positions(store: &Store, workspace: &str, notebook_id: &str) -> Vec<i64> {
    list(store, workspace, Some(notebook_id))
        .unwrap()
        .into_iter()
        .map(|note| note.position)
        .collect()
}

#[test]
fn keeps_multiline_unicode_text() {
    let store = store_with(&["w"]);
    let body = "Hello 👋\r\n漢字とかな\r\ncafe\u{0301} and e\u{0301}";
    let note = create(&store, "w", None, "タイトル 🎉", body, vec![]).unwrap();
    let listed = list(&store, "w", None).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].title, "タイトル 🎉");
    assert_eq!(listed[0].body, body);
    let found = search(&store, "w", None, "漢字").unwrap();
    assert_eq!(found[0].id, note.id);
    let found = search(&store, "w", None, "cafe\u{0301}").unwrap();
    assert_eq!(found[0].id, note.id);
}

#[test]
fn every_page_in_a_list_has_its_own_sources_in_order() {
    let store = store_with(&["w", "other"]);
    let from = |id: &str, title: &str| PageSource {
        id: id.into(),
        ..source("https://example.com/a", title)
    };
    let make = |workspace: &str, title: &str, sources: Vec<PageSource>| {
        create(&store, workspace, None, title, "", sources).unwrap()
    };
    // The ids are the same on purpose, and out of alphabetical order.
    let one = make(
        "w",
        "One",
        vec![from("zzzzzz", "First"), from("aaaaaa", "Second")],
    );
    let none = make("w", "None", vec![]);
    let two = make("w", "Two", vec![from("zzzzzz", "Another")]);
    make("other", "Elsewhere", vec![from("zzzzzz", "Not here")]);

    for notebook in [None, Some(one.notebook_id.as_str())] {
        let titles = |id: &str| -> Vec<String> {
            let all = list(&store, "w", notebook).unwrap();
            let note = all.into_iter().find(|note| note.id == id).unwrap();
            note.sources.into_iter().map(|s| s.title).collect()
        };
        assert_eq!(list(&store, "w", notebook).unwrap().len(), 3);
        assert_eq!(titles(&one.id), ["First", "Second"]);
        assert_eq!(titles(&two.id), ["Another"]);
        assert!(titles(&none.id).is_empty());
    }
}

#[test]
fn search_is_unicode_case_insensitive_and_literal() {
    let store = store_with(&["w"]);
    create(
        &store,
        "w",
        None,
        "Café Notes",
        "Price is 100% of the _total_",
        vec![source("https://example.com/a", "Σελίδα")],
    )
    .unwrap();
    create(&store, "w", None, "Other", "plain", vec![]).unwrap();

    let cafe = search(&store, "w", None, "CAFÉ").unwrap();
    assert_eq!(cafe.len(), 1);
    assert_eq!(cafe[0].title, "Café Notes");

    let greek = search(&store, "w", None, "σελίδα").unwrap();
    assert_eq!(greek.len(), 1);

    let percent = search(&store, "w", None, "100%").unwrap();
    assert_eq!(percent.len(), 1);
    let underscore = search(&store, "w", None, "_total_").unwrap();
    assert_eq!(underscore.len(), 1);
    let wildcard = search(&store, "w", None, "%").unwrap();
    assert_eq!(wildcard.len(), 1);
    let under = search(&store, "w", None, "_").unwrap();
    assert_eq!(under.len(), 1);
}

#[test]
fn search_covers_excerpts_and_can_stay_in_one_notebook() {
    let store = store_with(&["w"]);
    let first = notebook_create_one(&store, "w", "Sea", Cover::cloth("blue", "wave")).unwrap();
    let second = notebook_create_one(&store, "w", "Land", Cover::cloth("green", "leaf")).unwrap();
    create(
        &store,
        "w",
        Some(&first.id),
        "Tide",
        "body",
        vec![PageSource {
            excerpt: Some("harbour wall".into()),
            ..source("https://example.com/tide", "Tide table")
        }],
    )
    .unwrap();
    create(
        &store,
        "w",
        Some(&second.id),
        "Soil",
        "harbour wall",
        vec![],
    )
    .unwrap();

    let excerpt = search(&store, "w", None, "HARBOUR").unwrap();
    assert_eq!(excerpt.len(), 2);
    let only_sea = search(&store, "w", Some(&first.id), "harbour").unwrap();
    assert_eq!(only_sea.len(), 1);
    assert_eq!(only_sea[0].title, "Tide");
}

#[test]
fn cleans_secrets_and_tracking_from_source_urls() {
    let cleaned = clean_source_url(
        "https://user:secret@example.com/path?page=2&utm_source=news&token=abc&keep=yes&fbclid=zz#frag",
    )
    .unwrap();
    assert_eq!(cleaned, "https://example.com/path?page=2&keep=yes");

    let aws = clean_source_url(
        "https://bucket.s3.amazonaws.com/obj?X-Amz-Signature=abcd&X-Amz-Credential=x&page=2",
    )
    .unwrap();
    assert_eq!(aws, "https://bucket.s3.amazonaws.com/obj?page=2");

    assert!(clean_source_url("javascript:alert(1)").is_err());
    assert!(clean_source_url("file:///C:/secret.txt").is_err());
    assert!(clean_source_url("ftp://example.com/a").is_err());
}

#[test]
fn create_always_cleans_the_source_url() {
    let store = store_with(&["w"]);
    let note = create(
        &store,
        "w",
        None,
        "Kept",
        "passage",
        vec![source(
            "https://name:pass@example.com/a?access_token=s3cret&q=nagi#section",
            "Example",
        )],
    )
    .unwrap();
    let source = &note.sources[0];
    assert_eq!(source.url, "https://example.com/a?q=nagi");
    assert!(!source.url.contains("s3cret"));
    assert!(!source.url.contains("pass"));
}

#[test]
fn isolates_every_command_by_workspace() {
    let store = store_with(&["a", "b"]);
    let note_a = page(&store, "a", "Alpha", "from a");
    let note_b = page(&store, "b", "Beta", "from b");
    let book_a = notebook_list_all(&store, "a").unwrap()[0].id.clone();
    let book_b = notebook_list_all(&store, "b").unwrap()[0].id.clone();

    let listed = list(&store, "a", None).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, note_a.id);

    let found = search(&store, "a", None, "from").unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].id, note_a.id);

    assert!(update(&store, "a", &note_b.id, "Hacked", "no", vec![]).is_err());
    assert_eq!(list(&store, "b", None).unwrap()[0].title, "Beta");

    assert!(delete(&store, "a", &note_b.id).is_err());
    assert_eq!(list(&store, "b", None).unwrap().len(), 1);

    delete(&store, "b", &note_b.id).unwrap();
    assert!(restore(&store, "a", &note_b.id).is_err());
    restore(&store, "b", &note_b.id).unwrap();
    assert_eq!(list(&store, "b", None).unwrap().len(), 1);

    assert!(
        notebook_update_one(&store, "a", &book_b, "Nope", Cover::cloth("sand", "book")).is_err()
    );
    assert!(notebook_delete_one(&store, "a", &book_b).is_err());
    notebook_delete_one(&store, "b", &book_b).unwrap();
    assert!(notebook_restore_one(&store, "a", &book_b).is_err());
    notebook_restore_one(&store, "b", &book_b).unwrap();

    assert!(list(&store, "a", Some(&book_b)).is_err());
    assert!(search(&store, "a", Some(&book_b), "from").is_err());
    assert!(create(&store, "a", Some(&book_b), "Nope", "no", vec![]).is_err());
    assert!(move_note(&store, "a", &note_a.id, &book_b, None).is_err());
    assert!(move_note(&store, "b", &note_a.id, &book_b, None).is_err());
    assert!(remove_source(&store, "a", &note_b.id, "source1").is_err());
    assert_eq!(list(&store, "a", Some(&book_a)).unwrap().len(), 1);

    let dir = tempfile::tempdir().unwrap();
    let count = export(
        &store,
        "a",
        None,
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    assert_eq!(count, 1);
    let text = fs::read_to_string(dir.path().join("Notes").join("Alpha.md")).unwrap();
    assert!(text.contains("from a"));
    assert!(!text.contains("from b"));
}

#[test]
fn soft_deletes_and_restores() {
    let store = store_with(&["w"]);
    let note = page(&store, "w", "Keep", "body");
    delete(&store, "w", &note.id).unwrap();
    assert!(list(&store, "w", None).unwrap().is_empty());
    assert!(search(&store, "w", None, "Keep").unwrap().is_empty());
    let restored = restore(&store, "w", &note.id).unwrap();
    assert_eq!(restored.body, "body");
    assert_eq!(list(&store, "w", None).unwrap().len(), 1);
}

#[test]
fn export_handles_duplicate_titles_reserved_names_and_existing_files() {
    let store = store_with(&["w"]);
    page(&store, "w", "Same", "one");
    page(&store, "w", "Same", "two");
    page(&store, "w", "CON", "reserved");
    page(&store, "w", "NUL", "reserved");
    page(&store, "w", "trail.", "dots");
    page(&store, "w", r#"a<b>:c|d?.md"#, "illegal");
    create(
        &store,
        "w",
        None,
        "Sourced",
        "quoted",
        vec![source("https://example.com/p?page=2", "Page title")],
    )
    .unwrap();

    let notebook_id = notebook_list_all(&store, "w").unwrap()[0].id.clone();
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("Same.md"), "already here").unwrap();
    let count = export(
        &store,
        "w",
        Some(&notebook_id),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    assert_eq!(count, 7);
    assert_eq!(
        fs::read_to_string(dir.path().join("Same.md")).unwrap(),
        "already here"
    );

    let mut names: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert!(names
        .iter()
        .any(|n| n == "Same (2).md" || n == "Same (3).md"));
    assert!(dir.path().join("Note CON.md").exists());
    assert!(dir.path().join("Note NUL.md").exists());
    assert!(dir.path().join("trail.md").exists());
    assert!(!dir.path().join("CON.md").exists());
    assert!(!dir.path().join("NUL.md").exists());

    let sourced = fs::read_to_string(dir.path().join("Sourced.md")).unwrap();
    assert!(sourced.contains("Page title"));
    assert!(sourced.contains("https://example.com/p?page=2"));
    assert!(sourced.contains("Captured:"));
    assert!(sourced.contains("quoted"));
}

#[test]
fn refuses_oversized_fields() {
    let store = store_with(&["w"]);
    let title = "x".repeat(MAX_TITLE + 1);
    assert!(matches!(
        create(&store, "w", None, &title, "body", vec![]),
        Err(AppError::Invalid(_))
    ));
    let body = "y".repeat(MAX_BODY + 1);
    assert!(matches!(
        create(&store, "w", None, "t", &body, vec![]),
        Err(AppError::Invalid(_))
    ));
}

#[test]
fn strips_secret_names_in_any_spelling_but_keeps_ordinary_ones() {
    for name in [
        "authToken",
        "refresh-token",
        "JWT",
        "X-Amz-Credential",
        "sessionKey",
        "code",
    ] {
        let url = format!("https://example.invalid/?{name}=hidden&page=2");
        let clean = clean_source_url(&url).unwrap();
        assert_eq!(clean, "https://example.invalid/?page=2", "{name}");
    }
    let plain = "https://example.invalid/?author=ann&keyword=tea&monkey=1&page=2";
    assert_eq!(clean_source_url(plain).unwrap(), plain);
}

#[test]
fn sanitize_filename_catches_reserved_names_after_truncation_and_spaces() {
    let padded = format!("CON{}x", " ".repeat(MAX_FILENAME));
    assert_eq!(sanitize_filename(&padded), "Note CON");
    assert_eq!(sanitize_filename("CON .txt"), "Note CON .txt");
    assert!(char_len(&sanitize_filename(&format!("CON.{}", "a".repeat(120)))) <= MAX_FILENAME);
}

#[test]
fn a_page_with_a_very_long_title_can_still_be_kept() {
    let source = PageSource {
        url: "https://example.invalid/".into(),
        title: "é".repeat(512),
        captured_at: 1,
        id: "source1".into(),
        excerpt: None,
    };
    let kept = clean_page_source(source).unwrap();
    assert_eq!(kept.title.chars().count(), 500);
}

#[test]
fn cuts_long_excerpts_and_rejects_bad_source_ids() {
    let store = store_with(&["w"]);
    let note = create(
        &store,
        "w",
        None,
        "Cut",
        "body",
        vec![PageSource {
            excerpt: Some("é".repeat(2_100)),
            ..source("https://example.com/a", "A")
        }],
    )
    .unwrap();
    assert_eq!(
        note.sources[0].excerpt.as_ref().unwrap().chars().count(),
        2_000
    );

    let bad = PageSource {
        id: "NOPE".into(),
        ..source("https://example.com/a", "A")
    };
    assert!(create(&store, "w", None, "Bad", "body", vec![bad]).is_err());
}

#[test]
fn adding_the_same_source_again_is_safe_and_a_changed_one_is_not() {
    let store = store_with(&["w"]);
    let note = page(&store, "w", "Cite", "See [^source1]");
    let first = source("https://example.com/a", "A");
    update(
        &store,
        "w",
        &note.id,
        "Cite",
        "See [^source1]",
        vec![first.clone()],
    )
    .unwrap();
    let again = update(&store, "w", &note.id, "Cite", "See [^source1]", vec![first]).unwrap();
    assert_eq!(again.sources.len(), 1);

    let changed = source("https://example.com/b", "B");
    assert!(update(
        &store,
        "w",
        &note.id,
        "Cite",
        "See [^source1]",
        vec![changed]
    )
    .is_err());
    assert_eq!(
        list(&store, "w", None).unwrap()[0].sources[0].url,
        "https://example.com/a"
    );
}

#[test]
fn note_create_uses_the_last_changed_notebook_or_makes_notes() {
    let store = store_with(&["w"]);
    let first = page(&store, "w", "One", "a");
    let books = notebook_list_all(&store, "w").unwrap();
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].title, "Notes");
    assert_eq!(first.notebook_id, books[0].id);

    std::thread::sleep(std::time::Duration::from_millis(2));
    let later = notebook_create_one(&store, "w", "Later", Cover::cloth("rose", "star")).unwrap();
    let second = page(&store, "w", "Two", "b");
    assert_eq!(second.notebook_id, later.id);
}

#[test]
fn notebook_delete_hides_pages_and_restore_leaves_earlier_deletes_alone() {
    let store = store_with(&["w"]);
    let keep = page(&store, "w", "Keep", "live");
    let gone = page(&store, "w", "Gone", "old");
    delete(&store, "w", &gone.id).unwrap();
    let notebook_id = keep.notebook_id.clone();
    notebook_delete_one(&store, "w", &notebook_id).unwrap();
    assert!(notebook_list_all(&store, "w").unwrap().is_empty());
    assert!(list(&store, "w", None).unwrap().is_empty());

    notebook_restore_one(&store, "w", &notebook_id).unwrap();
    let live = list(&store, "w", Some(&notebook_id)).unwrap();
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].id, keep.id);
    assert!(restore(&store, "w", &gone.id).is_ok());
}

#[test]
fn restoring_a_page_also_restores_its_deleted_notebook() {
    let store = store_with(&["w"]);
    let page = page(&store, "w", "Hidden", "text");
    notebook_delete_one(&store, "w", &page.notebook_id).unwrap();
    let restored = restore(&store, "w", &page.id).unwrap();
    assert_eq!(restored.body, "text");
    assert_eq!(notebook_list_all(&store, "w").unwrap().len(), 1);
    assert_eq!(list(&store, "w", None).unwrap().len(), 1);
}

#[test]
fn positions_stay_compact_after_create_move_delete_and_restore() {
    let store = store_with(&["w"]);
    let book = notebook_create_one(&store, "w", "Pages", Cover::cloth("sand", "book")).unwrap();
    let a = create(&store, "w", Some(&book.id), "A", "a", vec![]).unwrap();
    let b = create(&store, "w", Some(&book.id), "B", "b", vec![]).unwrap();
    let c = create(&store, "w", Some(&book.id), "C", "c", vec![]).unwrap();
    assert_eq!(positions(&store, "w", &book.id), vec![0, 1, 2]);

    let moved = move_note(&store, "w", &c.id, &book.id, Some(0)).unwrap();
    assert_eq!(moved.updated_at, c.updated_at);
    let titles: Vec<_> = list(&store, "w", Some(&book.id))
        .unwrap()
        .into_iter()
        .map(|note| note.title)
        .collect();
    assert_eq!(titles, ["C", "A", "B"]);
    assert_eq!(positions(&store, "w", &book.id), vec![0, 1, 2]);

    delete(&store, "w", &a.id).unwrap();
    assert_eq!(positions(&store, "w", &book.id), vec![0, 1]);
    restore(&store, "w", &a.id).unwrap();
    assert_eq!(positions(&store, "w", &book.id), vec![0, 1, 2]);

    let other = notebook_create_one(&store, "w", "Other", Cover::cloth("teal", "compass")).unwrap();
    let before_from = notebook_list_all(&store, "w")
        .unwrap()
        .into_iter()
        .find(|n| n.id == book.id)
        .unwrap()
        .updated_at;
    std::thread::sleep(std::time::Duration::from_millis(2));
    move_note(&store, "w", &b.id, &other.id, None).unwrap();
    assert_eq!(positions(&store, "w", &book.id), vec![0, 1]);
    assert_eq!(positions(&store, "w", &other.id), vec![0]);
    let books = notebook_list_all(&store, "w").unwrap();
    let from = books.iter().find(|n| n.id == book.id).unwrap();
    let to = books.iter().find(|n| n.id == other.id).unwrap();
    assert!(from.updated_at > before_from);
    assert_eq!(from.updated_at, to.updated_at);
}

#[test]
fn rejects_unknown_cover_choices() {
    let store = store_with(&["w"]);
    assert!(notebook_create_one(&store, "w", "X", Cover::cloth("pink", "book")).is_err());
    assert!(notebook_create_one(&store, "w", "X", Cover::cloth("sand", "dragon")).is_err());
}

#[test]
fn export_rewrites_citations_and_note_links_but_leaves_code_alone() {
    let store = store_with(&["w"]);
    let book = notebook_create_one(&store, "w", "Field", Cover::cloth("sand", "book")).unwrap();
    let other = create(&store, "w", Some(&book.id), "Other page", "there", vec![]).unwrap();
    let body = format!(
        "See [^source1] and [^missing] and [Other page](nagi:note/{}) and [Gone](nagi:note/missingid).\n\n`[^source1]`\n\n```\n[^source1]\n[Other page](nagi:note/{})\n```\n",
        other.id, other.id
    );
    create(
        &store,
        "w",
        Some(&book.id),
        "Cited",
        &body,
        vec![
            PageSource {
                excerpt: Some("quoted line".into()),
                ..source("https://example.com/a", "Alpha")
            },
            PageSource {
                id: "source2".into(),
                excerpt: None,
                ..source("https://example.com/b", "Beta")
            },
        ],
    )
    .unwrap();

    let dir = tempfile::tempdir().unwrap();
    export(
        &store,
        "w",
        Some(&book.id),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let cited = fs::read_to_string(dir.path().join("Cited.md")).unwrap();
    assert!(cited.contains("See [^1]"));
    assert!(cited.contains("[^missing]"));
    assert!(cited.contains("[Other page](<Other%20page.md>)"));
    assert!(cited.contains("Gone"));
    assert!(!cited.contains("nagi:note/missingid"));
    assert!(cited.contains("`[^source1]`"));
    assert!(cited.contains("```\n[^source1]\n[Other page](nagi:note/"));
    assert!(cited
        .contains("[^1]: Alpha. \"quoted line.\" <https://example.com/a> Captured 2024-01-01."));
    assert!(cited.contains("Sources"));
    assert!(cited.contains("Beta."));
}

fn apply_schema4(path: &Path) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(include_str!("../../migrations/0001_core.sql"))
        .unwrap();
    conn.execute_batch(include_str!("../../migrations/0002_recovery.sql"))
        .unwrap();
    conn.execute_batch(include_str!("../../migrations/0003_agent_runs.sql"))
        .unwrap();
    conn.execute_batch(include_str!("../../migrations/0004_preview_tabs.sql"))
        .unwrap();
    conn.pragma_update(None, "user_version", 4).unwrap();
    conn
}

fn insert_workspace(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
         VALUES (?1, ?1, NULL, 0, 1, 1)",
        [id],
    )
    .unwrap();
}

#[allow(clippy::too_many_arguments)]
fn insert_old_note(
    conn: &Connection,
    id: &str,
    workspace: &str,
    title: &str,
    body: &str,
    source: Option<(&str, &str, i64)>,
    created: i64,
    updated: i64,
    deleted: Option<i64>,
) {
    conn.execute(
        "INSERT INTO notes (
            id, workspace_id, title, body, source_url, source_title, captured_at,
            created_at, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            workspace,
            title,
            body,
            source.map(|s| s.0),
            source.map(|s| s.1),
            source.map(|s| s.2),
            created,
            updated,
            deleted,
        ],
    )
    .unwrap();
}

#[test]
fn migrates_a_populated_schema_4_database_without_losing_notes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    let body = "x".repeat(1_000_000);
    {
        let conn = apply_schema4(&path);
        insert_workspace(&conn, "sea");
        insert_workspace(&conn, "land");
        insert_workspace(&conn, "empty");
        insert_old_note(
            &conn,
            "n1",
            "sea",
            "First",
            "alpha body",
            Some(("https://example.com/a", "Alpha", 10)),
            10,
            11,
            None,
        );
        insert_old_note(&conn, "n2", "sea", "", "untitled", None, 20, 21, None);
        insert_old_note(
            &conn,
            "n3",
            "sea",
            "漢字",
            "unicode",
            Some(("https://example.com/u", "題", 30)),
            30,
            31,
            Some(40),
        );
        insert_old_note(&conn, "n4", "land", "Big", &body, None, 50, 51, None);
        insert_old_note(
            &conn,
            "n5",
            "land",
            "Gone",
            "deleted land",
            None,
            60,
            61,
            Some(70),
        );
        conn.execute(
            "INSERT INTO notes (
                id, workspace_id, title, body, source_url, source_title, captured_at,
                created_at, updated_at, deleted_at
             ) VALUES ('n6', 'land', 'Titled only', 'kept title', NULL, 'Harbour board', 80, 80, 81, NULL)",
            [],
        )
        .unwrap();
    }

    let before = {
        let conn = Connection::open(&path).unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, title, body, source_url, source_title, captured_at,
                        created_at, updated_at, deleted_at
                 FROM notes ORDER BY id",
            )
            .unwrap();
        stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, Option<i64>>(9)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap()
    };

    let store = Store::open(&path).unwrap();
    assert!(path.with_added_extension("backup").exists());
    let version: i64 = store
        .conn()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version as usize, crate::store::MIGRATIONS.len());

    let sea_books = notebook_list_all(&store, "sea").unwrap();
    assert_eq!(sea_books.len(), 1);
    assert_eq!(sea_books[0].title, "Notes");
    assert_eq!(sea_books[0].color, "sand");
    assert_eq!(sea_books[0].symbol, "book");
    assert_eq!(sea_books[0].pages, 2);
    assert!(notebook_list_all(&store, "empty").unwrap().is_empty());

    let sea = list(&store, "sea", None).unwrap();
    assert_eq!(sea.len(), 2);
    let first = sea.iter().find(|n| n.id == "n1").unwrap();
    assert_eq!(first.body, "alpha body");
    assert_eq!(first.updated_at, 11);
    assert_eq!(first.created_at, 10);
    assert_eq!(first.sources.len(), 1);
    assert_eq!(first.sources[0].id, "source1");
    assert_eq!(first.sources[0].url, "https://example.com/a");
    assert_eq!(first.sources[0].title, "Alpha");
    assert_eq!(first.sources[0].captured_at, 10);
    assert_eq!(first.sources[0].excerpt, None);
    assert!(!first.body.contains("[^"));

    let untitled = sea.iter().find(|n| n.id == "n2").unwrap();
    assert_eq!(untitled.title, "");
    assert_eq!(untitled.updated_at, 21);
    assert!(untitled.sources.is_empty());

    let ordered = list(&store, "sea", Some(&sea_books[0].id)).unwrap();
    assert_eq!(ordered[0].id, "n1");
    assert_eq!(ordered[1].id, "n2");
    assert_eq!(ordered[0].position, 0);
    assert_eq!(ordered[1].position, 1);

    {
        let conn = store.conn();
        for (id, workspace, title, body, url, source_title, captured, created, updated, deleted) in
            &before
        {
            let row = conn
                .query_row(
                    "SELECT workspace_id, title, body, created_at, updated_at, deleted_at
                     FROM notes WHERE id = ?1",
                    [id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, Option<i64>>(5)?,
                        ))
                    },
                )
                .unwrap();
            assert_eq!(&row.0, workspace);
            assert_eq!(&row.1, title);
            assert_eq!(&row.2, body);
            assert_eq!(row.3, *created);
            assert_eq!(row.4, *updated);
            assert_eq!(row.5, *deleted);
            if url.is_some() || source_title.as_deref().is_some_and(|t| !t.is_empty()) {
                let source = conn
                    .query_row(
                        "SELECT url, title, captured_at, excerpt FROM note_sources
                         WHERE note_id = ?1 AND id = 'source1'",
                        [id],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, i64>(2)?,
                                r.get::<_, Option<String>>(3)?,
                            ))
                        },
                    )
                    .unwrap();
                assert_eq!(source.0, url.clone().unwrap_or_default());
                assert_eq!(source.1, source_title.clone().unwrap_or_default());
                assert_eq!(source.2, captured.unwrap_or(0));
                assert_eq!(source.3, None);
            }
        }
    }

    let restored = restore(&store, "sea", "n3").unwrap();
    assert_eq!(restored.title, "漢字");
    assert_eq!(restored.body, "unicode");
    assert_eq!(restored.sources[0].title, "題");

    let land = list(&store, "land", None).unwrap();
    assert_eq!(land.len(), 2);
    assert_eq!(land.iter().find(|n| n.id == "n4").unwrap().body, body);
    assert_eq!(land.iter().find(|n| n.id == "n4").unwrap().updated_at, 51);
    let titled = land.iter().find(|n| n.id == "n6").unwrap();
    assert_eq!(titled.sources.len(), 1);
    assert_eq!(titled.sources[0].title, "Harbour board");
    assert_eq!(titled.sources[0].captured_at, 80);
    assert_eq!(titled.sources[0].url, "");
    restore(&store, "land", "n5").unwrap();
    assert_eq!(list(&store, "land", None).unwrap().len(), 3);

    drop(store);
    let again = Store::open(&path).unwrap();
    assert_eq!(list(&again, "sea", None).unwrap().len(), 3);
}

#[test]
fn store_open_rolls_back_when_the_notebook_migration_fails_partway() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    {
        let conn = apply_schema4(&path);
        insert_workspace(&conn, "sea");
        insert_old_note(
            &conn,
            "n1",
            "sea",
            "Keep",
            "original body",
            Some(("https://example.com/a", "Alpha", 10)),
            10,
            11,
            None,
        );
        conn.execute_batch(include_str!("../../migrations/0005_threads.sql"))
            .unwrap();
        conn.pragma_update(None, "user_version", 5).unwrap();
        conn.execute_batch("CREATE TABLE notes_migrated (id TEXT);")
            .unwrap();
    }

    assert!(Store::open(&path).is_err());
    {
        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 5);
        let body: String = conn
            .query_row("SELECT body FROM notes WHERE id = 'n1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(body, "original body");
        let url: String = conn
            .query_row("SELECT source_url FROM notes WHERE id = 'n1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(url, "https://example.com/a");
        let notebooks: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'notebooks'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(notebooks, 0);
        conn.execute_batch("DROP TABLE notes_migrated;").unwrap();
    }

    let store = Store::open(&path).unwrap();
    assert!(path.with_added_extension("backup").exists());
    let notes = list(&store, "sea", None).unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].body, "original body");
    assert_eq!(notes[0].sources[0].url, "https://example.com/a");
}

#[test]
fn a_failed_notebook_migration_rolls_back_and_the_next_open_works() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    {
        let conn = apply_schema4(&path);
        insert_workspace(&conn, "sea");
        insert_old_note(
            &conn,
            "n1",
            "sea",
            "Keep",
            "original body",
            Some(("https://example.com/a", "Alpha", 10)),
            10,
            11,
            None,
        );
        conn.execute_batch(include_str!("../../migrations/0005_threads.sql"))
            .unwrap();
        conn.pragma_update(None, "user_version", 5).unwrap();
        conn.execute_batch("BEGIN").unwrap();
        conn.execute_batch(include_str!("../../migrations/0006_notebooks.sql"))
            .unwrap();
        let failed = conn.execute_batch("INSERT INTO notebooks (id) VALUES ('x')");
        assert!(failed.is_err());
        conn.execute_batch("ROLLBACK").unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 5);
        let body: String = conn
            .query_row("SELECT body FROM notes WHERE id = 'n1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(body, "original body");
        let url: String = conn
            .query_row("SELECT source_url FROM notes WHERE id = 'n1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(url, "https://example.com/a");
        let notebooks: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'notebooks'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(notebooks, 0);
    }

    let store = Store::open(&path).unwrap();
    assert!(path.with_added_extension("backup").exists());
    let notes = list(&store, "sea", None).unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].body, "original body");
    assert_eq!(notes[0].sources[0].url, "https://example.com/a");
    drop(store);
    let again = Store::open(&path).unwrap();
    assert_eq!(list(&again, "sea", None).unwrap()[0].updated_at, 11);
}

#[test]
fn removing_a_source_keeps_the_page_and_the_other_sources() {
    let store = store_with(&["w"]);
    let note = create(
        &store,
        "w",
        None,
        "Two",
        "body",
        vec![
            source("https://example.com/a", "A"),
            PageSource {
                id: "source2".into(),
                ..source("https://example.com/b", "B")
            },
        ],
    )
    .unwrap();
    let updated = remove_source(&store, "w", &note.id, "source1").unwrap();
    assert_eq!(updated.sources.len(), 1);
    assert_eq!(updated.sources[0].id, "source2");
    assert!(remove_source(&store, "w", &note.id, "source1").is_err());
}

#[test]
fn export_keeps_a_multiline_passage_on_one_footnote_line() {
    let store = store_with(&["w"]);
    create(
        &store,
        "w",
        None,
        "Cited",
        "See [^source1]",
        vec![PageSource {
            excerpt: Some("first line\n\n# not a heading\n<script>".into()),
            ..source("https://example.com/a", "Alpha [draft]")
        }],
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let notebook = notebook_list_all(&store, "w").unwrap()[0].id.clone();
    export(
        &store,
        "w",
        Some(&notebook),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let text = fs::read_to_string(dir.path().join("Cited.md")).unwrap();
    assert!(text.contains("[^1]: Alpha \\[draft]. \"first line # not a heading \\<script>.\""));
    assert!(!text.contains("\n# not a heading"));
    assert!(text.contains("\\<script>"));
}

#[test]
fn export_writes_the_passage_of_a_single_uncited_source() {
    let store = store_with(&["w"]);
    create(
        &store,
        "w",
        None,
        "Kept",
        "body",
        vec![PageSource {
            excerpt: Some("the harbour wall".into()),
            ..source("https://example.com/p", "Page title")
        }],
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let notebook = notebook_list_all(&store, "w").unwrap()[0].id.clone();
    export(
        &store,
        "w",
        Some(&notebook),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let text = fs::read_to_string(dir.path().join("Kept.md")).unwrap();
    assert!(text.contains("Page title"));
    assert!(text.contains("Passage: the harbour wall"));
}

#[test]
fn export_skips_footnote_numbers_already_used_in_the_page() {
    let store = store_with(&["w"]);
    create(
        &store,
        "w",
        None,
        "Mixed",
        "A remark[^1]\n\nSee [^source1]\n\n[^1]: my remark\n",
        vec![source("https://example.com/a", "Alpha")],
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let notebook = notebook_list_all(&store, "w").unwrap()[0].id.clone();
    export(
        &store,
        "w",
        Some(&notebook),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let text = fs::read_to_string(dir.path().join("Mixed.md")).unwrap();
    assert!(text.contains("A remark[^1]"));
    assert!(text.contains("See [^2]"));
    assert!(text.contains("[^2]: Alpha."));
    assert!(!text.contains("[^1]: Alpha."));
}

#[test]
fn a_stray_backtick_does_not_hide_later_citations() {
    let store = store_with(&["w"]);
    create(
        &store,
        "w",
        None,
        "Tick",
        "An unmatched ` tick\n\nSee [^source1]\n",
        vec![source("https://example.com/a", "Alpha")],
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let notebook = notebook_list_all(&store, "w").unwrap()[0].id.clone();
    export(
        &store,
        "w",
        Some(&notebook),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let text = fs::read_to_string(dir.path().join("Tick.md")).unwrap();
    assert!(text.contains("See [^1]"));
    assert!(text.contains("[^1]: Alpha."));
}

#[test]
fn search_folds_turkish_greek_and_composed_letters() {
    let store = store_with(&["w"]);
    create(&store, "w", None, "İstanbul", "ışık", vec![]).unwrap();
    create(&store, "w", None, "IŞIK", "light", vec![]).unwrap();
    create(&store, "w", None, "ΟΔΟΣ", "route", vec![]).unwrap();
    create(&store, "w", None, "Cafe", "cafe\u{0301}", vec![]).unwrap();
    assert_eq!(search(&store, "w", None, "istanbul").unwrap().len(), 1);
    assert_eq!(search(&store, "w", None, "ışık").unwrap().len(), 2);
    assert_eq!(search(&store, "w", None, "IŞIK").unwrap().len(), 2);
    assert_eq!(search(&store, "w", None, "οδοσ").unwrap().len(), 1);
    assert_eq!(search(&store, "w", None, "café").unwrap().len(), 1);
}

#[test]
fn export_percent_encodes_hash_and_percent_in_page_links() {
    let store = store_with(&["w"]);
    let book = notebook_create_one(&store, "w", "Code", Cover::cloth("sand", "book")).unwrap();
    let target = create(&store, "w", Some(&book.id), "C# notes", "there", vec![]).unwrap();
    create(
        &store,
        "w",
        Some(&book.id),
        "From",
        &format!(
            "See [Old name](nagi:note/{0}), [later](nagi:note/{0} \"own\") and [](nagi:note/{0} \"own\")",
            target.id
        ),
        vec![],
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    export(
        &store,
        "w",
        Some(&book.id),
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let text = fs::read_to_string(dir.path().join("From.md")).unwrap();
    assert!(text.contains("[C# notes](<C%23%20notes.md>)"));
    // A link says what the page is called now, unless someone chose its words.
    assert!(text.contains(", [later](<C%23%20notes.md>) and [C# notes](<C%23%20notes.md>)"));
}

#[test]
fn a_repeated_save_with_known_sources_still_writes_the_text() {
    let store = store_with(&["w"]);
    let note = page(&store, "w", "Cite", "old");
    let kept = source("https://example.com/a", "A");
    update(&store, "w", &note.id, "Cite", "newer", vec![kept.clone()]).unwrap();
    let again = update(&store, "w", &note.id, "Cite", "retry", vec![kept]).unwrap();
    assert_eq!(again.body, "retry");
    assert_eq!(again.sources.len(), 1);
}

#[test]
fn export_links_pages_across_notebook_folders() {
    let store = store_with(&["w"]);
    let sea = notebook_create_one(&store, "w", "Sea", Cover::cloth("blue", "wave")).unwrap();
    let land = notebook_create_one(&store, "w", "Land", Cover::cloth("green", "leaf")).unwrap();
    let tide = create(&store, "w", Some(&sea.id), "Tide", "sea", vec![]).unwrap();
    create(
        &store,
        "w",
        Some(&land.id),
        "Soil",
        &format!("See [Tide](nagi:note/{})", tide.id),
        vec![],
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    export(
        &store,
        "w",
        None,
        dir.path().to_str().unwrap(),
        ExportSources::Footnotes,
    )
    .unwrap();
    let text = fs::read_to_string(dir.path().join("Land").join("Soil.md")).unwrap();
    assert!(text.contains("[Tide](<../Sea/Tide.md>)"));
}

#[test]
fn refuses_more_than_two_hundred_sources() {
    let store = store_with(&["w"]);
    let many: Vec<_> = (0..200)
        .map(|i| PageSource {
            id: format!("src{i:03}"),
            ..source("https://example.com/a", "A")
        })
        .collect();
    let note = create(&store, "w", None, "Full", "body", many).unwrap();
    assert_eq!(note.sources.len(), 200);
    let extra = PageSource {
        id: "src200".into(),
        ..source("https://example.com/b", "B")
    };
    assert!(update(&store, "w", &note.id, "Full", "body", vec![extra]).is_err());
    let too_many: Vec<_> = (0..201)
        .map(|i| PageSource {
            id: format!("id{i:04}"),
            ..source("https://example.com/a", "A")
        })
        .collect();
    assert!(create(&store, "w", None, "Too many", "body", too_many).is_err());
}

#[test]
fn a_kept_file_or_note_can_be_cited_and_nothing_else_of_nagis_own() {
    let id = "0b7d3f5e-6c1d-4a51-9a39-0f2f2b3f8a11";
    let kept = format!("nagi:source/{id}");
    assert_eq!(clean_kept_url(&kept).unwrap(), kept);
    assert_eq!(
        clean_kept_url("https://example.com/#a").unwrap(),
        "https://example.com/"
    );
    for wrong in ["nagi:source/../x", "nagi:note/1", "javascript:alert(1)"] {
        assert!(clean_kept_url(wrong).is_err(), "{wrong}");
    }
    assert!(clean_source_url(&kept).is_err(), "it is no web address");
}

#[test]
fn an_export_can_list_its_sources_or_leave_them_out() {
    let mut note = page(
        &store_with(&["w"]),
        "w",
        "Tides",
        "It rises [^bbbbbb]. It falls.[^aaaaaa]\n\n`[^aaaaaa]`",
    );
    let from = |id: &str, title: &str, url: &str| PageSource {
        id: id.into(),
        captured_at: 0,
        ..source(url, title)
    };
    note.sources = vec![
        from("aaaaaa", "Low", "https://example.com/low"),
        from("bbbbbb", "High", "nagi:source/0b7d3f5e"),
        from("cccccc", "Unused", "https://example.com/unused"),
    ];
    let write = |style| export_markdown(&note, &HashMap::new(), "Tides.md", style);
    assert_eq!(
        write(ExportSources::List),
        "# Tides\n\nIt rises [1]. It falls.[2]\n\n`[^aaaaaa]`\n\n## Sources\n\n\
         1. High.\n2. Low. <https://example.com/low>\n3. Unused. <https://example.com/unused>\n"
    );
    assert_eq!(
        write(ExportSources::None),
        "# Tides\n\nIt rises. It falls.\n\n`[^aaaaaa]`\n"
    );
    assert!(write(ExportSources::Footnotes).contains("[^1]: High.\n"));
}
