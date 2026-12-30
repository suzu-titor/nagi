use super::linked::{Choice, FieldKind};
use super::*;
use serde_json::json;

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
    let all = cards(store, "w").unwrap();
    all.into_iter().find(|c| c.id == id).unwrap()
}

fn status() -> Vec<Field> {
    let option = |id: &str, name: &str| Choice {
        id: id.into(),
        name: name.into(),
        color: "green".into(),
    };
    vec![
        Field {
            id: "status1".into(),
            name: "Status".into(),
            kind: FieldKind::Choice,
            options: vec![option("todo01", "To do"), option("done01", "Done: all")],
        },
        Field {
            id: "due001".into(),
            name: "Due".into(),
            kind: FieldKind::Date,
            options: vec![],
        },
    ]
}

#[test]
fn a_card_has_the_tags_links_and_tasks_of_the_text() {
    let store = project();
    let tide = page(&store, "Tides", "");
    let body = format!(
        "# Heading\n#Harbour and (#moon/full), not a#b, #12 or `#code`. #harbour again\n\
         - [x] Look\n- [ ] Ask\n> - [ ] In a quote\n- [y] no\n\
         See [Tides](nagi:note/{0}) and [Tides](nagi:note/{0}) #after-link-.\n\
         ```\n#fenced\n- [ ] sample\n```\n",
        tide.id
    );
    let note = page(&store, "Notes", &body);
    let card = card(&store, &note.id);
    assert_eq!(card.tags, ["Harbour", "moon/full", "after-link"]);
    assert_eq!(card.links, [tide.id]);
    assert_eq!(card.tasks, (1, 3));
    assert!(cards(&store, "other").unwrap().is_empty());
}

#[test]
fn mentions_find_links_and_bare_names_where_javascript_would() {
    let store = project();
    let tide = page(&store, "High tide", "High tide itself");
    page(
        &store,
        "Links",
        &format!("🌊 a [High tide](nagi:note/{}) b", tide.id),
    );
    page(&store, "Names", "🌊é The HIGH TIDE comes. High tide again");
    page(
        &store,
        "Inside",
        "Highest tides, high tides and `High tide`",
    );
    let found = mentions(&store, "w", &tide.id).unwrap();
    let seen: Vec<_> = found.iter().map(|m| (&*m.title, m.linked)).collect();
    assert_eq!(seen, [("Links", true), ("Names", false)]);
    // Two units for the wave, one for the é, a space and "The ".
    assert_eq!((found[1].at, &*found[1].text), (8, "HIGH TIDE"));
    assert_eq!(found[1].passage, "🌊é The HIGH TIDE comes. High tide again");
    assert!(mentions(&store, "other", &tide.id).is_err());
}

#[test]
fn a_name_inside_an_address_a_link_or_a_tag_is_no_mention() {
    let store = project();
    let tide = page(&store, "Tide", "");
    let taken = [
        "https://a.example/tide",
        "<https://a.example/tide>",
        "[the tide](https://a.example)",
        "![x](pictures/tide.png)",
        "[[Tide]]",
        "#tide and #sea/tide",
    ];
    for (n, text) in taken.iter().enumerate() {
        page(&store, &format!("Taken {n}"), text);
    }
    assert_eq!(mentions(&store, "w", &tide.id).unwrap(), []);
    // The first place that is free is found after them.
    page(&store, "Free", "#tide [a](b) [ ] (tide) https://a.example");
    page(&store, "Heading", "# Tide");
    let found = mentions(&store, "w", &tide.id).unwrap();
    let mut at: Vec<_> = found.iter().map(|m| (&*m.title, m.at)).collect();
    at.sort_unstable();
    assert_eq!(at, [("Free", 18), ("Heading", 2)]);
}

#[test]
fn a_long_line_is_cut_around_the_mention() {
    let store = project();
    let tide = page(&store, "Low tide", "");
    let filler = "ünder the pier ".repeat(60);
    page(&store, "Long", &format!("{filler}low tide {filler}"));
    let found = mentions(&store, "w", &tide.id).unwrap();
    let passage = &found[0].passage;
    assert!(
        passage.starts_with('…') && passage.ends_with('…'),
        "{passage}"
    );
    assert!(passage.contains("low tide") && char_len(passage) <= 242);
}

#[test]
fn values_are_checked_and_leave_the_text_and_its_date_alone() {
    let store = project();
    let note = page(&store, "Plan", "text");
    let book = set_fields(&store, "w", &note.notebook_id, &status()).unwrap();
    assert_eq!(book.fields, status());
    set_prop(&store, "w", &note.id, "status1", json!("todo01")).unwrap();
    let props = set_prop(&store, "w", &note.id, "due001", json!("2026-12-26")).unwrap();
    assert_eq!(props, json!({"status1": "todo01", "due001": "2026-12-26"}));
    let props = set_prop(&store, "w", &note.id, "due001", json!(null)).unwrap();
    assert_eq!(props, json!({"status1": "todo01"}));
    let card = card(&store, &note.id);
    assert_eq!((card.props, card.updated_at), (props, note.updated_at));

    for bad in [json!({"a": 1}), json!([1]), json!("x".repeat(40_000))] {
        assert!(set_prop(&store, "w", &note.id, "due001", bad).is_err());
    }
    assert!(set_prop(&store, "w", &note.id, "../x", json!(1)).is_err());
    assert!(set_prop(&store, "other", &note.id, "due001", json!(1)).is_err());
    let mut twice = status();
    twice[1].id = "status1".into();
    assert!(set_fields(&store, "w", &note.notebook_id, &twice).is_err());
    let shown = json!({"view": "board", "group": "status1"});
    let book = set_arrangement(&store, "w", &note.notebook_id, &shown).unwrap();
    assert_eq!(book.arrangement, shown);
    assert!(set_arrangement(&store, "w", &note.notebook_id, &json!([])).is_err());
}

#[test]
fn a_day_has_one_page_and_the_newest_is_first() {
    let store = project();
    let first = daily(&store, "w", "2026-12-25", "Friday", "").unwrap();
    let next = daily(&store, "w", "2026-12-26", "Saturday", "- [ ] ").unwrap();
    let again = daily(&store, "w", "2026-12-26", "Other", "Other").unwrap();
    assert_eq!((&again.id, &*again.title), (&next.id, "Saturday"));
    assert_eq!(first.notebook_id, next.notebook_id);
    let order: Vec<_> = list(&store, "w", Some(&next.notebook_id)).unwrap();
    assert_eq!(order[0].id, next.id);
    let books = notebook_list_all(&store, "w").unwrap();
    assert!(books.len() == 1 && books[0].daily);
    delete(&store, "w", &next.id).unwrap();
    let fresh = daily(&store, "w", "2026-12-26", "Saturday", "").unwrap();
    assert_ne!(fresh.id, next.id);
    assert!(daily(&store, "w", "26.12.2026", "x", "").is_err());
    let elsewhere = daily(&store, "other", "2026-12-26", "Saturday", "").unwrap();
    assert_ne!(elsewhere.notebook_id, fresh.notebook_id);
}

#[test]
fn a_template_is_marked_on_its_card() {
    let store = project();
    let note = page(&store, "Meeting", "");
    set_template(&store, "w", &note.id, true).unwrap();
    assert!(card(&store, &note.id).template);
    assert!(set_template(&store, "other", &note.id, true).is_err());
}

fn write(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn body_of(store: &Store, title: &str) -> Note {
    let all = list(store, "w", None).unwrap();
    all.into_iter().find(|n| n.title == title).unwrap()
}

#[test]
fn a_vault_comes_in_with_its_folders_links_and_values() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".obsidian/workspace.md", "[[Tides]]");
    write(
        root,
        "Tides.md",
        "\u{feff}---\r\ntags: [sea, \"full moon\"]\r\nstatus: Reading\r\nrating: 4\r\nempty:\r\n---\r\n# Tides\r\n\r\nSee [[boats/Punt#Oars|the punt]], [[Nowhere]] and ![[map.png]].\r\n`[[Tides]]`\r\n",
    );
    write(
        root,
        "Moon.md",
        "---\nstatus: Reading\nrating: 5.5\n---\n![[Tides]] | [[punt\\|P]]",
    );
    write(root, "Sun.md", "---\na:\n  b: 1\n---\nHot");
    write(
        root,
        "boats/Punt.md",
        "[up](../Tides.md#x) [web](https://a.example/b.md) [no](gone.md)",
    );
    write(root, "boats/broken.md", "ok");
    fs::write(root.join("boats/broken.md"), [0xff, 0xfe, 0x00]).unwrap();
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
    assert_eq!(
        (got.pages, got.notebooks, got.links, got.files),
        (4, 2, 4, 1)
    );
    assert_eq!(got.left_out, ["boats/broken.md"]);

    let (tides, punt) = (body_of(&store, "Tides"), body_of(&store, "Punt"));
    assert_eq!(
        tides.body,
        format!(
            "See [the punt](nagi:note/{} \"own\"), [[Nowhere]] and ![[map.png]].\n`[[Tides]]`\n\n#full-moon\n",
            punt.id
        )
        .replace("\n\n#full-moon", "\n\n#sea #full-moon")
    );
    assert_eq!(
        punt.body,
        format!(
            "[up](nagi:note/{} \"own\") [web](https://a.example/b.md) [no](gone.md)",
            tides.id
        )
    );
    assert_eq!(
        body_of(&store, "Moon").body,
        format!(
            "[Tides](nagi:note/{}) | [P](nagi:note/{} \"own\")",
            tides.id, punt.id
        )
    );
    assert_eq!(
        body_of(&store, "Sun").body,
        "```yaml\na:\n  b: 1\n```\n\nHot"
    );

    let books = notebook_list_all(&store, "w").unwrap();
    assert_eq!(books[1].title, "boats");
    let fields = &books[0].fields;
    let kinds: Vec<_> = fields.iter().map(|f| (&*f.name, f.kind)).collect();
    assert_eq!(
        kinds,
        [("rating", FieldKind::Number), ("status", FieldKind::Choice)]
    );
    let props = card(&store, &tides.id).props;
    assert_eq!(props[&fields[0].id], json!(4.0));
    assert_eq!(props[&fields[1].id], json!(fields[1].options[0].id));
}

#[test]
fn a_notion_export_loses_its_ids_and_keeps_its_values() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, b) = (
        "0123456789abcdef0123456789abcdef",
        "fedcba9876543210fedcba9876543210",
    );
    write(
        root,
        &format!("Home {a}.md"),
        &format!("# Home\n\nPlain: words here are text. No\n\n[First task](Tasks%20{a}/First%20task%20{b}.md)"),
    );
    write(
        root,
        &format!("Tasks {a}/First task {b}.md"),
        "# First task\n\nDone: Yes\nDue: January 3, 2027\n\nCall the harbour.",
    );
    let store = project();
    let got = import(&store, "w", root.to_str().unwrap(), false, false).unwrap();
    assert_eq!((got.pages, got.links), (2, 1));
    let task = body_of(&store, "First task");
    assert_eq!(task.body, "Call the harbour.");
    let books = notebook_list_all(&store, "w").unwrap();
    let tasks = books.iter().find(|b| b.title == "Tasks").unwrap();
    let props = card(&store, &task.id).props;
    let value = |name: &str| {
        let field = tasks.fields.iter().find(|f| f.name == name).unwrap();
        props[&field.id].clone()
    };
    assert_eq!(
        (value("Done"), value("Due")),
        (json!(true), json!("2027-01-03"))
    );
}

#[test]
fn what_is_exported_can_be_brought_in_again() {
    let store = project();
    let a = page(&store, "Plan (one)", "");
    let b = page(
        &store,
        "Second",
        &format!(
            "[Plan (one)](nagi:note/{0}), [later](nagi:note/{0} \"own\")\n",
            a.id
        ),
    );
    set_fields(&store, "w", &a.notebook_id, &status()).unwrap();
    set_prop(&store, "w", &b.id, "status1", json!("done01")).unwrap();
    set_prop(&store, "w", &b.id, "due001", json!("2026-12-26")).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let to = dir.path().to_str().unwrap();
    export(&store, "w", None, to, ExportSources::None).unwrap();
    let written = fs::read_to_string(dir.path().join("Notes/Second.md")).unwrap();
    assert!(
        written.starts_with("---\nStatus: \"Done: all\"\nDue: 2026-12-26\n---\n\n# Second\n"),
        "{written}"
    );
    let fresh = project();
    let got = import(&fresh, "w", to, false, false).unwrap();
    assert_eq!((got.pages, got.notebooks, got.links), (2, 1, 2));
    let plan = body_of(&fresh, "Plan (one)");
    let second = body_of(&fresh, "Second");
    assert_eq!(
        second.body,
        format!(
            "[Plan (one)](nagi:note/{0}), [later](nagi:note/{0} \"own\")\n",
            plan.id
        )
    );
    assert_eq!(notebook_list_all(&fresh, "w").unwrap()[0].fields.len(), 2);
}

#[test]
fn a_folder_without_pages_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let store = project();
    assert!(import(&store, "w", dir.path().to_str().unwrap(), false, false).is_err());
    assert!(import(&store, "w", "relative", false, false).is_err());
    assert!(notebook_list_all(&store, "w").unwrap().is_empty());
}

#[test]
fn a_notion_zip_comes_in_without_its_ids_and_not_twice_unasked() {
    let store = project();
    let dir = tempfile::tempdir().unwrap();
    let zip = dir.path().join("Export.zip");
    let (trip, day, table, row) = (
        "0123456789abcdef0123456789abcdef",
        "fedcba9876543210fedcba9876543210",
        "11111111111111111111111111111111",
        "22222222222222222222222222222222",
    );
    let top = format!(
        "# Trip\n\nSee [Day one](Trip%20{trip}/Day%20one%20{day}.md), [Costs](Costs%20{table}.csv) and ![map](Trip%20{trip}/map.png)."
    );
    std::fs::write(
        &zip,
        super::unpack::tests::zipped(&[
            (&format!("Export-a1/Trip {trip}.md"), top.as_bytes()),
            (
                &format!("Export-a1/Trip {trip}/Day one {day}.md"),
                b"# Day one\n\nWalk.",
            ),
            (&format!("Export-a1/Trip {trip}/map.png"), b"png"),
            (&format!("Export-a1/Costs {table}.csv"), b"a,b"),
            (&format!("Export-a1/Costs {table}_all.csv"), b"a,b"),
            (&format!("Export-a1/Food {row}.csv"), b"a,b"),
            (
                &format!("Export-a1/Food {row}/Bread {row}.md"),
                b"# Bread\n\nRye.",
            ),
        ]),
    )
    .unwrap();
    let from = zip.to_str().unwrap();

    let got = import(&store, "w", from, true, false).unwrap();
    assert_eq!((got.pages, got.notebooks, got.had), (3, 3, 0));
    // The table without pages of its own. The other one's rows came as pages.
    assert_eq!(got.tables, 1);
    let books = notebook_list_all(&store, "w").unwrap();
    let mut titles: Vec<&str> = books.iter().map(|b| b.title.as_str()).collect();
    titles.sort_unstable();
    assert_eq!(titles, ["Food", "Notion", "Trip"]);
    assert!(books.iter().all(|b| b.hidden_from_ai));
    let body: String = store
        .conn()
        .query_row("SELECT body FROM notes WHERE title = 'Trip'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(!body.contains(trip) && !body.contains(table), "{body}");
    assert!(body.contains("Costs and map."), "{body}");
    assert_eq!(got.links, 1);

    let twice = import(&store, "w", from, false, false).unwrap();
    assert_eq!((twice.pages, twice.had), (0, 3));
    assert!(twice.notebook_id.is_some());
    assert_eq!(notebook_list_all(&store, "w").unwrap().len(), 3);
    let again = import(&store, "w", from, false, true).unwrap();
    assert_eq!((again.pages, again.had), (3, 3));
    assert_eq!(notebook_list_all(&store, "w").unwrap().len(), 6);
}

#[test]
fn a_vault_that_was_brought_is_known_and_stays_as_it_is() {
    let store = project();
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("Vault");
    std::fs::create_dir_all(&vault).unwrap();
    std::fs::write(vault.join("One.md"), "one").unwrap();
    assert!(!brought_from_folder(&store, &vault).unwrap());
    let from = vault.to_str().unwrap();
    import(&store, "w", from, false, false).unwrap();
    assert!(brought_from_folder(&store, &vault).unwrap());
    assert!(!brought_from_folder(&store, dir.path().join("Vaul").as_path()).unwrap());
    let twice = import(&store, "w", from, false, false).unwrap();
    assert_eq!((twice.pages, twice.had), (0, 1));
    assert_eq!(
        std::fs::read_to_string(vault.join("One.md")).unwrap(),
        "one"
    );
}
