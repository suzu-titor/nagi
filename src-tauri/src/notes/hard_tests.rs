//! Hard cases for links, mentions, properties, import, export and migration 0018.
use super::linked::{Choice, Field, FieldKind};
use super::*;
use serde_json::json;
use std::fs;
use std::path::Path;
use std::time::Instant;

fn project() -> Store {
    let store = Store::in_memory().unwrap();
    for id in ["w", "other"] {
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

fn page(store: &Store, title: &str, body: &str) -> Note {
    create(store, "w", None, title, body, vec![]).unwrap()
}

fn card(store: &Store, id: &str) -> PageCard {
    cards(store, "w")
        .unwrap()
        .into_iter()
        .find(|c| c.id == id)
        .unwrap()
}

fn write(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn body_of(store: &Store, title: &str) -> Note {
    list(store, "w", None)
        .unwrap()
        .into_iter()
        .find(|n| n.title == title)
        .unwrap()
}

fn utf16_at(text: &str, needle: &str) -> usize {
    let at = text.find(needle).unwrap();
    text[..at].encode_utf16().count()
}

#[test]
fn mention_positions_are_utf16_with_emoji_turkish_and_combined_letters() {
    let store = project();
    let tide = page(&store, "High tide", "");
    // Wave is two UTF-16 units; ş is one; e + combining acute is two.
    let body = "🌊 şe\u{0301} High tide comes";
    page(&store, "Notes", body);
    let found = mentions(&store, "w", &tide.id).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].at, utf16_at(body, "High tide"));
    assert_eq!(found[0].text, "High tide");
    assert!(!found[0].linked);
}

#[test]
fn turkish_dotted_i_matches_and_keeps_utf16_place() {
    let store = project();
    let page_i = page(&store, "İstanbul", "");
    let body = "See istanbul by the sea";
    page(&store, "Notes", body);
    let found = mentions(&store, "w", &page_i.id).unwrap();
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].text.to_lowercase(), "istanbul");
    assert_eq!(found[0].at, utf16_at(body, "istanbul"));
}

#[test]
fn titles_with_brackets_quotes_slashes_dollars_and_one_letter() {
    let store = project();
    let odd = page(&store, r#"Plan [one] "two" \ $x"#, "");
    let one = page(&store, "A", "");
    let inner = page(&store, "tide", "");
    page(
        &store,
        "Links",
        &format!(
            r#"[Plan [one] "two" \ $x](nagi:note/{}) and [A](nagi:note/{})"#,
            odd.id, one.id
        ),
    );
    page(
        &store,
        "Words",
        r#"See Plan [one] "two" \ $x and A tidepool."#,
    );
    page(&store, "Inside", "tides and tidepool");

    let odd_m = mentions(&store, "w", &odd.id).unwrap();
    let odd_titles: Vec<_> = odd_m.iter().map(|m| (&*m.title, m.linked)).collect();
    assert!(
        odd_titles.contains(&("Links", true)),
        "link with brackets in the title: {odd_titles:?}"
    );
    assert!(
        odd_titles
            .iter()
            .any(|(t, linked)| *t == "Words" && !*linked),
        "bare name with special letters: {odd_titles:?}"
    );

    let one_m = mentions(&store, "w", &one.id).unwrap();
    assert_eq!(
        one_m
            .iter()
            .map(|m| (&*m.title, m.linked))
            .collect::<Vec<_>>(),
        [("Links", true)],
        "a one-letter title is a link, never a bare word"
    );

    let inner_m = mentions(&store, "w", &inner.id).unwrap();
    assert!(
        inner_m.iter().all(|m| m.title != "Inside"),
        "tide inside tides is not a mention: {inner_m:?}"
    );
}

#[test]
fn links_in_code_and_a_page_that_links_to_itself() {
    let store = project();
    let tide = page(&store, "Tides", "");
    let body = format!(
        "See [Tides](nagi:note/{0}).\n`[Tides](nagi:note/{0})`\n```\n[Tides](nagi:note/{0})\n```\n",
        tide.id
    );
    let notes = page(&store, "Notes", &body);
    assert_eq!(card(&store, &notes.id).links, [tide.id.as_str()]);

    update(
        &store,
        "w",
        &tide.id,
        "Tides",
        &format!("Self [Tides](nagi:note/{})", tide.id),
        vec![],
    )
    .unwrap();
    assert_eq!(card(&store, &tide.id).links, [tide.id.as_str()]);
    let found = mentions(&store, "w", &tide.id).unwrap();
    assert!(found.iter().all(|m| m.note_id != tide.id));
    assert_eq!(found.iter().filter(|m| m.linked).count(), 1);
}

#[test]
fn import_resolves_wiki_and_markdown_links_of_every_shape() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "folder/Page.md", "The page.");
    write(root, "My Page.md", "Spaces.");
    write(root, "Plan (one).md", "Parens.");
    write(root, "a/Same.md", "First same.");
    write(root, "b/Same.md", "Second same.");
    write(
        root,
        "From.md",
        "\
[[folder/Page]] [[My Page]] [[Plan (one)]] [[a/Same]] [[b/Same]]\n\
[[Same]] [[#part]] [[a|b|c]] [[From]]\n\
[gone](folder/Page.md#Oars) [enc](My%20Page.md) [up](<Plan (one).md>)\n\
| [[folder/Page\\|cell]] |\n\
See [[folder/Page]] in `[[My Page]]`.\n\
```\n[[My Page]]\n```\n",
    );
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
    assert!(got.pages >= 6, "{got:?}");
    let from = body_of(&store, "From");
    let folder_page = body_of(&store, "Page");
    let spaced = body_of(&store, "My Page");
    let parens = body_of(&store, "Plan (one)");
    let same_a = list(&store, "w", None)
        .unwrap()
        .into_iter()
        .find(|n| n.title == "Same" && n.body.contains("First"))
        .unwrap();
    let same_b = list(&store, "w", None)
        .unwrap()
        .into_iter()
        .find(|n| n.title == "Same" && n.body.contains("Second"))
        .unwrap();

    assert!(
        from.body.contains(&format!("nagi:note/{}", folder_page.id)),
        "{}",
        from.body
    );
    assert!(
        from.body.contains(&format!("nagi:note/{}", spaced.id)),
        "{}",
        from.body
    );
    assert!(
        from.body.contains(&format!("nagi:note/{}", parens.id)),
        "parentheses in a name: {}",
        from.body
    );
    assert!(
        from.body.contains("[up](nagi:note/") && !from.body.contains("[up](<Plan (one).md>)"),
        "a markdown link whose name has parentheses: {}",
        from.body
    );
    assert!(
        from.body.contains("\"own\""),
        "chosen words are kept with own: {}",
        from.body
    );
    assert!(
        from.body.contains(&format!("nagi:note/{}", same_a.id)),
        "{}",
        from.body
    );
    assert!(
        from.body.contains(&format!("nagi:note/{}", same_b.id)),
        "two pages of one name, by folder: {}",
        from.body
    );
    assert!(
        from.body.contains(&format!("nagi:note/{}", from.id)),
        "a page that links to itself: {}",
        from.body
    );
    assert!(from.body.contains("[[#part]]"), "{}", from.body);
    assert!(
        from.body.contains("`[[My Page]]`") && from.body.contains("```\n[[My Page]]\n```"),
        "links in code stay: {}",
        from.body
    );
    assert!(
        from.body.contains("[b|c]") || from.body.contains("b|c"),
        "[[a|b|c]] keeps the words after the first bar: {}",
        from.body
    );
}

#[test]
fn a_task_before_a_link_stays_a_task() {
    let store = project();
    let tide = page(&store, "Tides", "");
    let list = page(
        &store,
        "List",
        &format!(
            "- [ ] read [Tides](nagi:note/{0})\n- [x] [old] and [Tides](nagi:note/{0})\n",
            tide.id
        ),
    );
    let made = card(&store, &list.id);
    assert_eq!(made.links, [tide.id.as_str()]);
    assert_eq!(made.tasks, (1, 2));

    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "Tides.md", "Water.");
    write(
        dir.path(),
        "List.md",
        "- [ ] read [Tides](Tides.md)\n- [x] [a] [b [c]](<Tides.md>) [Tides](Tides.md \n",
    );
    let fresh = project();
    import(&fresh, "w", dir.path().to_str().unwrap(), false, false).unwrap();
    let to = body_of(&fresh, "Tides").id;
    assert_eq!(
        body_of(&fresh, "List").body.trim_end(),
        format!(
            "- [ ] read [Tides](nagi:note/{to})\n- [x] [a] [b  c](nagi:note/{to} \"own\") [Tides](Tides.md"
        )
    );
}

#[test]
fn a_page_keeps_the_name_of_its_file_and_its_own_words() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "Meeting.md", "# Agenda\n\nTea.");
    write(dir.path(), "What- (2).md", "# What?\n\nWhy.");
    for (name, answer) in [("One", "Yes"), ("Two", "No"), ("Three", "Maybe")] {
        write(
            dir.path(),
            &format!("{name}.md"),
            &format!("---\nanswer: {answer}\n---\n"),
        );
    }
    let store = project();
    import(&store, "w", dir.path().to_str().unwrap(), false, false).unwrap();
    assert_eq!(body_of(&store, "Meeting").body.trim(), "# Agenda\n\nTea.");
    assert_eq!(body_of(&store, "What?").body.trim(), "Why.");
    let fields = &notebook_list_all(&store, "w").unwrap()[0].fields;
    let two = card(&store, &body_of(&store, "Two").id).props;
    assert_eq!(two[&fields[0].id], json!("No"));
}

#[test]
fn frontmatter_keeps_colons_lists_empty_dates_and_odd_scalars() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        "Win.md",
        "---\r\ntitle: Hello: world\r\ncode: 007\r\nflag: yes\r\nempty:\r\n# a comment\r\nwhen: 2026-12-26\r\ntags:\r\n  - sea\r\n  - \"full moon\"\r\n---\r\nBody\r\n",
    );
    write(root, "Open.md", "---\nstatus: Reading\nNo closing fence\n");
    write(root, "Bare.md", "---\nflag: no\ncode: 008\n---");
    let store = project();
    import(&store, "w", root.to_str().unwrap(), false, false).unwrap();

    let win = body_of(&store, "Win");
    assert_eq!(win.body.trim(), "Body\n\n#sea #full-moon");
    let books = notebook_list_all(&store, "w").unwrap();
    let fields = &books[0].fields;
    let props = card(&store, &win.id).props;
    let value = |name: &str| {
        fields
            .iter()
            .find(|f| f.name == name)
            .map(|f| props.get(&f.id).cloned().unwrap_or(json!(null)))
    };
    assert_eq!(value("title"), Some(json!("Hello: world")));
    assert_eq!(
        value("code"),
        Some(json!("007")),
        "leading zeros stay text, fields={fields:?} props={props}"
    );
    assert_eq!(
        value("flag"),
        Some(json!(true)),
        "yes is a check, fields={fields:?} props={props}"
    );
    assert_eq!(value("when"), Some(json!("2026-12-26")));

    let open = body_of(&store, "Open");
    assert!(
        open.body.contains("---") && open.body.contains("status: Reading"),
        "frontmatter with no end stays in the page: {}",
        open.body
    );

    let bare = body_of(&store, "Bare");
    let bare_props = card(&store, &bare.id).props;
    let bare_val = |name: &str| {
        fields
            .iter()
            .find(|f| f.name == name)
            .map(|f| bare_props.get(&f.id).cloned().unwrap_or(json!(null)))
    };
    assert_eq!(bare_val("flag"), Some(json!(false)));
    assert_eq!(bare_val("code"), Some(json!("008")));
}

#[test]
fn a_notion_export_reads_ids_dates_lists_and_property_lines() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, b) = (
        "0123456789abcdef0123456789abcdef",
        "fedcba9876543210fedcba9876543210",
    );
    write(
        root,
        &format!("Home {a}.md"),
        &format!("# Home\n\nSee [Task](Tasks%20{a}/First%20task%20{b}.md)\n"),
    );
    write(
        root,
        &format!("Tasks {a}/First task {b}.md"),
        "# First task\n\nDone: Yes\nDue: January 3, 2027\nTags: sea, harbour\nPeople: Ada, Lin\n\nCall.",
    );
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
    assert_eq!((got.pages, got.links), (2, 1));
    let task = body_of(&store, "First task");
    assert!(task.body.contains("Call."), "{}", task.body);
    let books = notebook_list_all(&store, "w").unwrap();
    let tasks = books.iter().find(|b| b.title == "Tasks").unwrap();
    let props = card(&store, &task.id).props;
    let field = |name: &str| tasks.fields.iter().find(|f| f.name == name).unwrap();
    assert_eq!(props[&field("Done").id], json!(true));
    assert_eq!(props[&field("Due").id], json!("2027-01-03"));
}

#[test]
fn long_lines_and_a_one_megabyte_page_still_card() {
    let store = project();
    let tide = page(&store, "Low tide", "");
    let long = format!("{} low tide {}", "x".repeat(20_000), "y".repeat(20_000));
    let note = page(&store, "Long", &long);
    let found = mentions(&store, "w", &tide.id).unwrap();
    assert_eq!(found[0].note_id, note.id);
    assert!(found[0].passage.contains("low tide"));

    let huge = "z".repeat(1_000_000);
    let big = page(&store, "Huge", &huge);
    let card = card(&store, &big.id);
    assert_eq!(card.title, "Huge");
}

#[test]
fn import_skips_unreadable_files_and_leaves_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "Keep.md", "Kept.");
    write(root, "Gone.md", "Will vanish.");
    fs::remove_file(root.join("Gone.md")).unwrap();
    write(root, "Bad.md", "x");
    fs::write(root.join("Bad.md"), [0xff, 0xfe, 0x00]).unwrap();
    #[cfg(windows)]
    let locked = {
        write(root, "Locked.md", "Secret.");
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(root.join("Locked.md"))
            .unwrap()
    };
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
    assert!(got.pages >= 1);
    assert_eq!(body_of(&store, "Keep").body, "Kept.");
    assert!(got.left_out.iter().any(|n| n.contains("Bad.md")));
    #[cfg(windows)]
    {
        drop(locked);
        assert!(
            got.left_out.iter().any(|n| n.contains("Locked.md"))
                || list(&store, "w", None)
                    .unwrap()
                    .iter()
                    .all(|n| n.title != "Locked"),
            "{got:?}"
        );
    }
}

#[test]
fn a_read_only_folder_still_imports() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "Page.md", "Hello.");
    let before = fs::metadata(root).unwrap().permissions();
    let mut perms = before.clone();
    perms.set_readonly(true);
    fs::set_permissions(root, perms).unwrap();
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false);
    fs::set_permissions(root, before).unwrap();
    let got = got.unwrap();
    assert_eq!(got.pages, 1);
}

#[test]
fn a_folder_that_links_in_a_circle_does_not_hang() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "Page.md", "Hello.");
    let nested = root.join("loop");
    fs::create_dir(&nested).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J", "loop\\back", root.to_str().unwrap()])
            .current_dir(root)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
        if made.ok().is_some_and(|s| s.success()) {
            let store = project();
            let start = Instant::now();
            let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
            assert!(start.elapsed().as_secs() < 10, "import walked a circle");
            assert_eq!(got.pages, 1);
            return;
        }
    }
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
    assert_eq!(got.pages, 1);
}

#[test]
fn an_import_that_fails_halfway_leaves_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "One.md", "A");
    write(root, "Two.md", "B");
    write(root, "Three.md", "C");
    let store = project();
    store
        .conn()
        .execute_batch(
            "CREATE TRIGGER fail_import AFTER INSERT ON notes
             WHEN (SELECT COUNT(*) FROM notes WHERE workspace_id = 'w') > 1
             BEGIN SELECT RAISE(ABORT, 'stop'); END;",
        )
        .unwrap();
    let err = import(&store, "w", root.to_str().unwrap(), false, false);
    assert!(err.is_err(), "{err:?}");
    assert!(notebook_list_all(&store, "w").unwrap().is_empty());
    assert!(list(&store, "w", None).unwrap().is_empty());
}

#[test]
fn export_then_import_gives_the_same_pages_back() {
    let store = project();
    let a = page(&store, r#"Plan [one] "two""#, "See below.");
    let b = page(
        &store,
        "Second",
        &format!(
            "[{0}](nagi:note/{1}), [kept words](nagi:note/{1} \"own\")\n",
            a.title, a.id
        ),
    );
    let fields = vec![
        Field {
            id: "status1".into(),
            name: "Status".into(),
            kind: FieldKind::Choice,
            options: vec![Choice {
                id: "done01".into(),
                name: "Done: all".into(),
                color: "green".into(),
            }],
        },
        Field {
            id: "code01".into(),
            name: "Code".into(),
            kind: FieldKind::Text,
            options: vec![],
        },
        Field {
            id: "flag01".into(),
            name: "Flag".into(),
            kind: FieldKind::Check,
            options: vec![],
        },
    ];
    set_fields(&store, "w", &a.notebook_id, &fields).unwrap();
    // A choice is inferred only when the same words appear on more than one page.
    set_prop(&store, "w", &a.id, "status1", json!("done01")).unwrap();
    set_prop(&store, "w", &b.id, "status1", json!("done01")).unwrap();
    set_prop(&store, "w", &b.id, "code01", json!("007")).unwrap();
    set_prop(&store, "w", &b.id, "flag01", json!(true)).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let to = dir.path().to_str().unwrap();
    export(&store, "w", None, to, ExportSources::None).unwrap();
    let fresh = project();
    let got = import(&fresh, "w", to, false, false).unwrap();
    assert_eq!((got.pages, got.links), (2, 2));
    let plan = body_of(&fresh, r#"Plan [one] "two""#);
    let second = body_of(&fresh, "Second");
    assert!(
        second.body.contains(&format!("nagi:note/{}", plan.id)),
        "{}",
        second.body
    );
    assert!(
        second.body.contains("[kept words](nagi:note/") && second.body.contains("\"own\""),
        "chosen words survive export and import: {}",
        second.body
    );
    let books = notebook_list_all(&fresh, "w").unwrap();
    let props = card(&fresh, &second.id).props;
    let field = |name: &str| books[0].fields.iter().find(|f| f.name == name).unwrap();
    assert_eq!(
        props[&field("Code").id],
        json!("007"),
        "fields={:?} props={props}",
        books[0].fields
    );
    assert_eq!(props[&field("Flag").id], json!(true));
    let status = field("Status");
    let done = status
        .options
        .iter()
        .find(|o| o.name == "Done: all")
        .unwrap();
    assert_eq!(props[&status.id], json!(done.id));
}

#[test]
fn delete_restore_and_move_keep_values_templates_and_days() {
    let store = project();
    let note = page(&store, "Plan", "text");
    set_fields(
        &store,
        "w",
        &note.notebook_id,
        &[Field {
            id: "due001".into(),
            name: "Due".into(),
            kind: FieldKind::Date,
            options: vec![],
        }],
    )
    .unwrap();
    set_prop(&store, "w", &note.id, "due001", json!("2026-12-26")).unwrap();
    set_template(&store, "w", &note.id, true).unwrap();
    let other = notebook_create_one(&store, "w", "Other", Cover::cloth("green", "leaf")).unwrap();
    move_note(&store, "w", &note.id, &other.id, Some(0)).unwrap();
    let moved = card(&store, &note.id);
    assert_eq!(moved.notebook_id, other.id);
    assert_eq!(moved.props, json!({"due001": "2026-12-26"}));
    assert!(moved.template);

    delete(&store, "w", &note.id).unwrap();
    assert!(cards(&store, "w").unwrap().iter().all(|c| c.id != note.id));
    restore(&store, "w", &note.id).unwrap();
    let back = card(&store, &note.id);
    assert_eq!(back.props, json!({"due001": "2026-12-26"}));
    assert!(back.template);

    let day = daily(&store, "w", "2026-12-26", "Saturday", "today").unwrap();
    delete(&store, "w", &day.id).unwrap();
    restore(&store, "w", &day.id).unwrap();
    let again = daily(&store, "w", "2026-12-26", "Other", "x").unwrap();
    assert_eq!(again.id, day.id);
    assert_eq!(card(&store, &day.id).day.as_deref(), Some("2026-12-26"));
}

#[test]
fn two_projects_never_see_each_others_pages() {
    let store = project();
    let tide = page(&store, "Tides", "See Tides");
    create(&store, "other", None, "Tides", "Tides elsewhere", vec![]).unwrap();
    set_template(&store, "w", &tide.id, true).unwrap();
    assert!(cards(&store, "other")
        .unwrap()
        .iter()
        .all(|c| c.id != tide.id));
    assert!(mentions(&store, "other", &tide.id).is_err());
    assert!(set_prop(&store, "other", &tide.id, "due001", json!("2026-01-01")).is_err());
    assert!(set_template(&store, "other", &tide.id, false).is_err());
    let day = daily(&store, "w", "2026-12-26", "Saturday", "").unwrap();
    let other_day = daily(&store, "other", "2026-12-26", "Saturday", "").unwrap();
    assert_ne!(day.id, other_day.id);
    assert!(cards(&store, "w")
        .unwrap()
        .iter()
        .all(|c| c.id != other_day.id));
}

#[test]
fn upgrading_schema_17_keeps_every_page() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nagi.db");
    {
        let old = rusqlite::Connection::open(&path).unwrap();
        old.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for sql in &crate::store::MIGRATIONS[..17] {
            old.execute_batch(sql).unwrap();
        }
        old.pragma_update(None, "user_version", 17).unwrap();
        old.execute_batch(
            "INSERT INTO workspaces VALUES ('w', 'Sea', NULL, 0, 1, 1);
             INSERT INTO notebooks (id, workspace_id, title, color, symbol, texture, created_at, updated_at, deleted_at, favorite)
             VALUES ('b1', 'w', 'Tides', 'sand', 'book', 'cloth', 1, 5, NULL, 0);
             INSERT INTO notes (id, workspace_id, notebook_id, title, body, position, created_at, updated_at, deleted_at)
             VALUES ('n1', 'w', 'b1', 'Page', 'Said.', 0, 1, 5, NULL);
             INSERT INTO notes (id, workspace_id, notebook_id, title, body, position, created_at, updated_at, deleted_at)
             VALUES ('n2', 'w', 'b1', 'Gone', 'Hidden.', 1, 1, 6, 7);",
        )
        .unwrap();
    }
    let store = Store::open(&path).unwrap();
    let version: i64 = store
        .conn()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version as usize, crate::store::MIGRATIONS.len());
    let live = list(&store, "w", None).unwrap();
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].body, "Said.");
    let card = cards(&store, "w").unwrap();
    assert_eq!(card.len(), 1);
    assert_eq!(card[0].props, json!({}));
    assert!(!card[0].template);
    assert_eq!(card[0].day, None);
    let books = notebook_list_all(&store, "w").unwrap();
    assert_eq!(books[0].fields, Vec::<Field>::new());
    assert_eq!(books[0].arrangement, json!({}));
    assert!(!books[0].daily);
    restore(&store, "w", "n2").unwrap();
    assert_eq!(list(&store, "w", None).unwrap().len(), 2);
}

fn fill_pages(store: &Store, n: usize, body: &str) -> String {
    let first = page(store, "Harbour", body);
    let conn = store.conn();
    let mut stmt = conn
        .prepare(
            "INSERT INTO notes (id, workspace_id, notebook_id, title, body, position,
               created_at, updated_at, deleted_at, props, template, day)
             VALUES (?1, 'w', ?2, ?3, ?4, ?5, 1, 1, NULL, '{}', 0, NULL)",
        )
        .unwrap();
    for i in 1..n {
        let id = format!("p{i:05}");
        let title = format!("Page {i}");
        let text = if i % 17 == 0 {
            format!("{body} [Harbour](nagi:note/{})", first.id)
        } else if i % 13 == 0 {
            format!("{body} Harbour")
        } else {
            body.to_string()
        };
        stmt.execute(rusqlite::params![
            id,
            first.notebook_id,
            title,
            text,
            i as i64
        ])
        .unwrap();
    }
    first.id
}

#[test]
fn chosen_words_stay_when_the_page_is_renamed() {
    let store = project();
    let tide = page(&store, "High tide", "");
    let notes = page(
        &store,
        "Notes",
        &format!(
            "[High tide](nagi:note/{0}), [the harbour](nagi:note/{0} \"own\"), [say \"hello\"](nagi:note/{0} \"own\")",
            tide.id
        ),
    );
    update(&store, "w", &tide.id, "Low tide", "", vec![]).unwrap();
    assert_eq!(card(&store, &notes.id).links, [tide.id.as_str()]);
    let found = mentions(&store, "w", &tide.id).unwrap();
    assert!(
        found.iter().any(|m| m.linked && m.note_id == notes.id),
        "{found:?}"
    );

    let dir = tempfile::tempdir().unwrap();
    export(
        &store,
        "w",
        None,
        dir.path().to_str().unwrap(),
        ExportSources::None,
    )
    .unwrap();
    let written = fs::read_to_string(dir.path().join("Notes").join("Notes.md")).unwrap();
    assert!(
        written.contains("[Low tide](<Low%20tide.md>)")
            || written.contains("[Low tide](<Low tide.md>)"),
        "plain links take the current title: {written}"
    );
    assert!(
        written.contains("[the harbour](") && written.contains("[say \"hello\"]("),
        "chosen words stay on export: {written}"
    );
}

#[test]
fn own_links_with_odd_titles_quotes_and_brackets_round_trip() {
    let store = project();
    let odd = page(&store, r#"Plan [one] "two" \ $x"#, "Target.");
    page(
        &store,
        "From",
        &format!(
            "[keep [these] \"words\"](nagi:note/{0} \"own\") and [Plan](nagi:note/{0})\n",
            odd.id
        ),
    );
    let dir = tempfile::tempdir().unwrap();
    let to = dir.path().to_str().unwrap();
    export(&store, "w", None, to, ExportSources::None).unwrap();
    let fresh = project();
    let got = import(&fresh, "w", to, false, false).unwrap();
    assert_eq!(got.pages, 2);
    let target = body_of(&fresh, r#"Plan [one] "two" \ $x"#);
    let from = body_of(&fresh, "From");
    assert!(
        from.body.contains(&format!("nagi:note/{}", target.id)),
        "{}",
        from.body
    );
    assert!(
        from.body.contains("\"own\""),
        "the chosen words stay marked: {}",
        from.body
    );
    assert!(
        from.body.contains("keep") && from.body.contains("words"),
        "{}",
        from.body
    );
}

#[test]
fn cards_and_mentions_of_five_thousand_pages_are_quick() {
    let store = project();
    // About 3 KB of ordinary page text, with a heading and a task.
    let body = format!("# Notes\n- [ ] keep\n{}", "word ".repeat(610));
    assert!(body.len() >= 3_000);
    let id = fill_pages(&store, 5_000, &body);
    // Warm the store the way a save would find it.
    let _ = cards(&store, "w").unwrap();
    let _ = mentions(&store, "w", &id).unwrap();
    // The best of three: other tests share the processor, and only slow it down.
    let (mut cards_ms, mut mentions_ms) = (u128::MAX, u128::MAX);
    for _ in 0..3 {
        let t = Instant::now();
        let all = cards(&store, "w").unwrap();
        cards_ms = cards_ms.min(t.elapsed().as_millis());
        assert_eq!(all.len(), 5_000);
        let t = Instant::now();
        let found = mentions(&store, "w", &id).unwrap();
        mentions_ms = mentions_ms.min(t.elapsed().as_millis());
        assert!(!found.is_empty());
    }
    eprintln!("cards {cards_ms} ms, mentions {mentions_ms} ms");
    // Debug builds are slower, on a busy or slow computer much more so. This catches
    // work that grows with the square of the pages; the goal is for a release-like build.
    let limit = if cfg!(debug_assertions) { 4_000 } else { 60 };
    assert!(
        cards_ms < limit && mentions_ms < limit,
        "cards {cards_ms} ms, mentions {mentions_ms} ms, limit {limit}"
    );
}
