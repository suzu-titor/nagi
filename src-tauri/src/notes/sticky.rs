//! Sticky notes: something short, written over a page or over work. Each is a page of the one
//! notebook for them that a project has, so search, links and export know it as any other page.
//! The wall shows those of every project, because it is the person who wrote them that looks.
use super::*;

const TINTS: &[&str] = &["straw", "sage", "rose", "lilac", "clay", "plain"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sticky {
    #[serde(flatten)]
    pub note: Note,
    pub tint: String,
    pub pinned: bool,
}

fn check_tint(tint: &str) -> Result<()> {
    if !TINTS.contains(&tint) {
        return Err(AppError::Invalid("Choose a colour from the list.".into()));
    }
    Ok(())
}

/// The notebook for them. It is made with the first note.
fn book_of(conn: &mut Connection, workspace_id: &str) -> Result<String> {
    let there: Option<String> = conn
        .query_row(
            "SELECT id FROM notebooks WHERE workspace_id = ?1 AND sticky = 1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = there {
        return Ok(id);
    }
    let tx = conn.transaction()?;
    let cover = Cover::cloth("sand", "note");
    let made = insert_notebook(&tx, workspace_id, "Notes", cover, now_ms())?;
    tx.execute("UPDATE notebooks SET sticky = 1 WHERE id = ?1", [&made.id])?;
    tx.commit()?;
    Ok(made.id)
}

/// Fails for a page of an ordinary notebook, which has no colour and is not on the wall.
fn require_sticky(conn: &Connection, workspace_id: &str, id: &str) -> Result<()> {
    conn.query_row(
        "SELECT 1 FROM notes n JOIN notebooks b ON b.id = n.notebook_id
         WHERE n.id = ?1 AND n.workspace_id = ?2 AND n.deleted_at IS NULL AND b.sticky = 1",
        [id, workspace_id],
        |_| Ok(()),
    )
    .optional()?
    .ok_or_else(missing_note)
}

/// Every sticky note of every project, changed last first.
pub fn stickies(store: &Store) -> Result<Vec<Sticky>> {
    let conn = store.conn();
    let mut stmt = conn.prepare(&format!(
        "SELECT {NOTE_COLUMNS}, n.tint, n.pinned FROM notes n
         JOIN notebooks b ON b.id = n.notebook_id
         WHERE b.sticky = 1 AND n.deleted_at IS NULL AND b.deleted_at IS NULL
         ORDER BY n.updated_at DESC, n.id DESC"
    ))?;
    let mut all = stmt
        .query_map([], |row| {
            Ok(Sticky {
                note: read_note_row(row)?,
                tint: row.get(8)?,
                pinned: row.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for sticky in &mut all {
        sticky.note.sources = load_sources(&conn, &sticky.note.id)?;
    }
    Ok(all)
}

pub fn stick(
    store: &Store,
    workspace_id: &str,
    title: &str,
    body: &str,
    sources: Vec<PageSource>,
    tint: &str,
) -> Result<Sticky> {
    check_tint(tint)?;
    let book = {
        let mut conn = store.conn();
        require_workspace(&conn, workspace_id)?;
        book_of(&mut conn, workspace_id)?
    };
    let note = create(store, workspace_id, Some(&book), title, body, sources)?;
    store.conn().execute(
        "UPDATE notes SET tint = ?1 WHERE id = ?2",
        params![tint, note.id],
    )?;
    Ok(Sticky {
        note,
        tint: tint.into(),
        pinned: false,
    })
}

/// How a note looks is no change to what it says, so the time it was edited stays.
pub fn set_look(
    store: &Store,
    workspace_id: &str,
    id: &str,
    tint: &str,
    pinned: bool,
) -> Result<()> {
    check_tint(tint)?;
    let conn = store.conn();
    require_sticky(&conn, workspace_id, id)?;
    conn.execute(
        "UPDATE notes SET tint = ?1, pinned = ?2 WHERE id = ?3 AND workspace_id = ?4",
        params![tint, pinned, id, workspace_id],
    )?;
    Ok(())
}

/// Makes a note the last page of a notebook, which may be one of another project: a thought that
/// came up while browsing often belongs to one. Without a notebook it goes into the usual one.
pub fn unstick(
    store: &Store,
    workspace_id: &str,
    id: &str,
    to_workspace_id: &str,
    notebook_id: Option<&str>,
) -> Result<Note> {
    let mut conn = store.conn();
    require_workspace(&conn, to_workspace_id)?;
    require_sticky(&conn, workspace_id, id)?;
    let now = now_ms();
    let tx = conn.transaction()?;
    let from = load_note(&tx, workspace_id, id, false)?.notebook_id;
    let into = resolve_notebook(&tx, to_workspace_id, notebook_id, now)?;
    if into == from {
        return Err(AppError::Invalid("Choose a notebook for the note.".into()));
    }
    tx.execute(
        "UPDATE notes SET workspace_id = ?1, notebook_id = ?2, position = ?3, tint = '', pinned = 0
         WHERE id = ?4",
        params![
            to_workspace_id,
            into,
            live_ids(&tx, &into)?.len() as i64,
            id
        ],
    )?;
    compact_positions(&tx, &from)?;
    touch_notebook(&tx, &into, now)?;
    tx.commit()?;
    load_note(&conn, to_workspace_id, id, false)
}

#[tauri::command(async)]
pub fn sticky_list(store: State<'_, Store>) -> Result<Vec<Sticky>> {
    stickies(&store)
}

#[tauri::command(async)]
pub fn sticky_create(
    store: State<'_, Store>,
    workspace_id: String,
    title: String,
    body: String,
    sources: Vec<PageSource>,
    tint: String,
) -> Result<Sticky> {
    stick(&store, &workspace_id, &title, &body, sources, &tint)
}

#[tauri::command(async)]
pub fn sticky_look(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    tint: String,
    pinned: bool,
) -> Result<()> {
    set_look(&store, &workspace_id, &id, &tint, pinned)
}

#[tauri::command(async)]
pub fn sticky_to_notebook(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    to_workspace_id: String,
    notebook_id: Option<String>,
) -> Result<Note> {
    unstick(
        &store,
        &workspace_id,
        &id,
        &to_workspace_id,
        notebook_id.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute_batch(
                "INSERT INTO workspaces (id, name, trusted, created_at, last_opened_at)
                 VALUES ('sea', 'Sea', 0, 1, 1), ('hills', 'Hills', 0, 1, 1);",
            )
            .unwrap();
        store
    }
    fn on(url: &str) -> PageSource {
        PageSource {
            id: "source01".into(),
            url: url.into(),
            title: "Tide tables".into(),
            captured_at: 5,
            excerpt: None,
        }
    }
    fn note(store: &Store, workspace: &str, title: &str) -> Sticky {
        stick(store, workspace, title, "", vec![], "straw").unwrap()
    }

    #[test]
    fn notes_of_every_project_are_on_one_wall_and_their_notebook_is_not_on_the_shelf() {
        let store = store();
        let first = note(&store, "sea", "Ask about the gauge");
        note(&store, "sea", "Milk");
        note(&store, "hills", "Boots");
        let wall = stickies(&store).unwrap();
        assert_eq!(wall.len(), 3);
        assert!(notebook_list_all(&store, "sea").unwrap().is_empty());
        assert!(previews(&store, "sea").unwrap().is_empty());
        // One notebook for all of a project, and none shared by two.
        let books: HashSet<_> = wall.iter().map(|s| s.note.notebook_id.clone()).collect();
        assert_eq!(books.len(), 2);
        assert_eq!(
            search(&store, "sea", None, "gauge").unwrap()[0].id,
            first.note.id
        );
        assert!(search(&store, "hills", None, "gauge").unwrap().is_empty());
    }

    #[test]
    fn a_page_never_lands_among_the_notes_by_itself() {
        let store = store();
        let sticky = note(&store, "sea", "Milk");
        let page = create(&store, "sea", None, "A page", "", vec![]).unwrap();
        assert_ne!(page.notebook_id, sticky.note.notebook_id);
        assert_eq!(stickies(&store).unwrap().len(), 1);
    }

    #[test]
    fn where_it_was_written_is_kept_without_what_signs_in() {
        let store = store();
        let url = "https://me:pw@tides.example/table?day=3&access_token=abc#top";
        let made = stick(&store, "sea", "High water", "", vec![on(url)], "sage").unwrap();
        assert_eq!(
            made.note.sources[0].url,
            "https://tides.example/table?day=3"
        );
        assert_eq!(stickies(&store).unwrap(), [made]);
    }

    #[test]
    fn colour_and_pin_leave_the_text_and_its_time_alone() {
        let store = store();
        let made = note(&store, "sea", "Milk");
        set_look(&store, "sea", &made.note.id, "rose", true).unwrap();
        let now = &stickies(&store).unwrap()[0];
        assert_eq!((now.tint.as_str(), now.pinned), ("rose", true));
        assert_eq!(now.note, made.note);
        assert!(set_look(&store, "sea", &made.note.id, "blue", true).is_err());
        assert!(set_look(&store, "hills", &made.note.id, "rose", true).is_err());
    }

    #[test]
    fn a_note_becomes_a_page_of_a_notebook_in_its_own_or_another_project() {
        let store = store();
        let book = notebook_create_one(&store, "hills", "Walks", Cover::cloth("green", "leaf"));
        let book = book.unwrap();
        let link = vec![on("https://tides.example/")];
        let made = stick(&store, "sea", "Boots", "Two pairs", link, "clay").unwrap();
        let id = &made.note.id;
        // The notebook has to be one of the project that was named.
        assert!(unstick(&store, "sea", id, "sea", Some(&book.id)).is_err());
        assert_eq!(stickies(&store).unwrap().len(), 1);

        let page = unstick(&store, "sea", id, "hills", Some(&book.id)).unwrap();
        assert_eq!(
            (page.workspace_id.as_str(), &page.notebook_id),
            ("hills", &book.id)
        );
        assert_eq!((page.body.as_str(), page.sources.len()), ("Two pairs", 1));
        assert!(stickies(&store).unwrap().is_empty());
        assert_eq!(list(&store, "hills", Some(&book.id)).unwrap().len(), 1);
        // It is a page now, so none of this is for it any more.
        assert!(set_look(&store, "hills", id, "rose", true).is_err());
        assert!(unstick(&store, "hills", id, "hills", None).is_err());

        // Without a notebook one is made, as for any page.
        let other = note(&store, "sea", "Milk");
        let page = unstick(&store, "sea", &other.note.id, "sea", None).unwrap();
        assert_eq!(
            notebook_list_all(&store, "sea").unwrap()[0].id,
            page.notebook_id
        );
    }

    #[test]
    fn a_deleted_note_comes_back_as_it_was() {
        let store = store();
        let made = note(&store, "sea", "Milk");
        set_look(&store, "sea", &made.note.id, "lilac", true).unwrap();
        delete(&store, "sea", &made.note.id).unwrap();
        assert!(stickies(&store).unwrap().is_empty());
        restore(&store, "sea", &made.note.id).unwrap();
        let back = &stickies(&store).unwrap()[0];
        assert_eq!((back.tint.as_str(), back.pinned), ("lilac", true));
    }
}
