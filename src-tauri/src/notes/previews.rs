//! What a notebook looks like from outside: the start of the page changed last, and
//! whether it is a favourite.
use super::*;

/// As much as fits on a page drawn small.
const PREVIEW_CHARS: i64 = 600;

/// The page of a notebook that changed last, as far as it shows on a small page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookPreview {
    pub notebook_id: String,
    pub note_id: String,
    pub title: String,
    pub text: String,
}

/// One for each notebook with something written in it. Blank ones have none.
pub fn previews(store: &Store, workspace_id: &str) -> Result<Vec<NotebookPreview>> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let mut stmt = conn.prepare(
        "SELECT b.id, n.id, n.title, substr(n.body, 1, ?2)
         FROM notebooks b
         JOIN notes n ON n.id = (
            SELECT p.id FROM notes p
             WHERE p.notebook_id = b.id AND p.deleted_at IS NULL
               AND (p.title <> '' OR p.body <> '')
             ORDER BY p.updated_at DESC LIMIT 1)
         WHERE b.workspace_id = ?1 AND b.deleted_at IS NULL AND b.sticky = 0
         ORDER BY b.updated_at DESC, b.id DESC",
    )?;
    let found = stmt
        .query_map(params![workspace_id, PREVIEW_CHARS], |row| {
            Ok(NotebookPreview {
                notebook_id: row.get(0)?,
                note_id: row.get(1)?,
                title: row.get(2)?,
                text: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

/// Not a change to the notebook, so the time it was edited stays.
pub fn set_favorite(store: &Store, workspace_id: &str, id: &str, favorite: bool) -> Result<()> {
    let conn = store.conn();
    load_notebook(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notebooks SET favorite = ?1, pinned = ?1 WHERE id = ?2",
        params![favorite, id],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn notebook_previews(
    store: State<'_, Store>,
    workspace_id: String,
) -> Result<Vec<NotebookPreview>> {
    previews(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn notebook_set_favorite(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    favorite: bool,
) -> Result<()> {
    set_favorite(&store, &workspace_id, &id, favorite)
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
                 VALUES ('w', 'Sea', 0, 1, 1), ('other', 'Hills', 0, 1, 1);",
            )
            .unwrap();
        store
    }
    fn book(store: &Store, workspace: &str, title: &str) -> Notebook {
        notebook_create_one(store, workspace, title, Cover::cloth("blue", "wave")).unwrap()
    }
    fn page(store: &Store, book: &Notebook, title: &str, body: &str, changed: i64) -> Note {
        let made = create(
            store,
            &book.workspace_id,
            Some(&book.id),
            title,
            body,
            vec![],
        )
        .unwrap();
        store
            .conn()
            .execute(
                "UPDATE notes SET updated_at = ?1 WHERE id = ?2",
                params![changed, made.id],
            )
            .unwrap();
        made
    }

    #[test]
    fn a_preview_is_the_start_of_the_page_changed_last() {
        let store = store();
        let tides = book(&store, "w", "Tides");
        let blank = book(&store, "w", "Blank");
        let long = "é".repeat(5_000);
        let last = page(&store, &tides, "Harmonics", &long, 30);
        page(&store, &tides, "Older", "Before.", 10);
        // A page that was only just made says nothing yet.
        page(&store, &tides, "", "", 40);
        page(&store, &blank, "", "", 40);
        page(
            &store,
            &book(&store, "other", "Elsewhere"),
            "Not here",
            "",
            50,
        );
        let found = previews(&store, "w").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].notebook_id, tides.id);
        assert_eq!(found[0].note_id, last.id);
        assert_eq!(found[0].title, "Harmonics");
        assert_eq!(found[0].text, "é".repeat(600));
        delete(&store, "w", &last.id).unwrap();
        assert_eq!(previews(&store, "w").unwrap()[0].title, "Older");
        notebook_delete_one(&store, "w", &tides.id).unwrap();
        assert!(previews(&store, "w").unwrap().is_empty());
        assert!(previews(&store, "nowhere").is_err());
    }

    #[test]
    fn a_favourite_stays_one_and_was_not_edited_by_it() {
        let store = store();
        let tides = book(&store, "w", "Tides");
        assert!(!tides.favorite);
        set_favorite(&store, "w", &tides.id, true).unwrap();
        let cover = Cover::cloth("rose", "leaf");
        let kept = &notebook_list_all(&store, "w").unwrap()[0];
        assert!(kept.favorite);
        assert_eq!(kept.updated_at, tides.updated_at);
        assert!(
            notebook_update_one(&store, "w", &tides.id, "Tides", cover)
                .unwrap()
                .favorite
        );
        assert!(set_favorite(&store, "other", &tides.id, false).is_err());
        set_favorite(&store, "w", &tides.id, false).unwrap();
        assert!(!notebook_list_all(&store, "w").unwrap()[0].favorite);
    }

    #[test]
    fn two_hundred_notebooks_are_previewed_at_once() {
        let store = store();
        {
            let mut conn = store.conn();
            let tx = conn.transaction().unwrap();
            let body = "The sea rises and falls as a sum of simple waves. ".repeat(80);
            for b in 0..200 {
                tx.execute(
                    "INSERT INTO notebooks (id, workspace_id, title, color, symbol, created_at, updated_at)
                     VALUES (?1, 'w', ?1, 'blue', 'wave', 1, ?2)",
                    params![format!("b{b}"), b],
                )
                .unwrap();
                for n in 0..10 {
                    tx.execute(
                        "INSERT INTO notes (id, workspace_id, notebook_id, title, body, position, created_at, updated_at)
                         VALUES (?1, 'w', ?2, ?1, ?3, ?4, 1, ?5)",
                        params![format!("b{b}n{n}"), format!("b{b}"), body, n, (n * 7) % 10],
                    )
                    .unwrap();
                }
            }
            tx.commit().unwrap();
        }
        previews(&store, "w").unwrap();
        let started = std::time::Instant::now();
        let found = previews(&store, "w").unwrap();
        let elapsed = started.elapsed();
        assert_eq!(found.len(), 200);
        assert_eq!(found[0].title, "b199n7");
        assert!(
            elapsed.as_millis() < crate::store::within_ms(10),
            "took {elapsed:?}"
        );
        println!("200 previews took {elapsed:?}");
    }
}
