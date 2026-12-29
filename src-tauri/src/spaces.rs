//! Spaces: what the start screen offers. Each keeps tabs, notes and conversations of its own in
//! a workspace without a folder, its home, and holds projects.
use crate::{
    agent::Agents,
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
    terminal::Terminals,
    workspace::{self, Workspace},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, State};

/// Browsing as usual. It holds no projects and keeps no conversations.
const INTERNET: &str = "internet";
/// Where a project is that was put nowhere else.
const WORK: &str = "work";
const MOST: i64 = 24;
const LONGEST_NAME: usize = 40;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub tint: String,
    /// Null until it is opened for the first time.
    pub home_id: Option<String>,
    pub project_ids: Vec<String>,
}

pub fn list(store: &Store) -> Result<Vec<Space>> {
    let conn = store.conn();
    let projects: Vec<(String, String)> = conn
        .prepare(
            "SELECT w.id, COALESCE(p.space_id, ?1) FROM workspaces w
             LEFT JOIN space_projects p ON p.project_id = w.id
             WHERE w.path IS NOT NULL ORDER BY w.last_opened_at DESC",
        )?
        .query_map([WORK], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let usual: Option<String> = usual_home(&conn)?;
    let spaces = conn
        .prepare("SELECT id, name, icon, tint, home_id FROM spaces ORDER BY position, rowid")?
        .query_map([], |r| {
            let id: String = r.get(0)?;
            Ok(Space {
                project_ids: projects
                    .iter()
                    .filter(|(_, space)| *space == id)
                    .map(|(project, _)| project.clone())
                    .collect(),
                home_id: if id == INTERNET {
                    usual.clone()
                } else {
                    r.get(4)?
                },
                id,
                name: r.get(1)?,
                icon: r.get(2)?,
                tint: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(spaces)
}

/// The workspace of browsing as usual: the one without a folder that is no space's home.
pub fn usual_home(conn: &Connection) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM workspaces WHERE path IS NULL
             AND id NOT IN (SELECT home_id FROM spaces WHERE home_id IS NOT NULL)
             ORDER BY created_at LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?)
}

/// Whether what is said there is kept: in a project, and in every space but the internet.
pub fn keeps(conn: &Connection, workspace_id: &str) -> Result<bool> {
    conn.query_row(
        "SELECT path IS NOT NULL OR id IN (SELECT home_id FROM spaces WHERE home_id IS NOT NULL)
         FROM workspaces WHERE id = ?1",
        [workspace_id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("That project no longer exists.".into()))
}

fn gone() -> AppError {
    AppError::NotFound("That space no longer exists.".into())
}

/// The home of a space, made the first time it is asked for.
pub fn home(store: &Store, id: &str) -> Result<Workspace> {
    if id == INTERNET {
        return workspace::browsing(store);
    }
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let (name, home): (String, Option<String>) = tx
        .query_row(
            "SELECT name, home_id FROM spaces WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(gone)?;
    let home = match home {
        Some(home) => home,
        None => {
            let made = new_id();
            tx.execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES (?1, ?2, NULL, 0, ?3, ?3)",
                params![made, name, now_ms()],
            )?;
            tx.execute(
                "UPDATE spaces SET home_id = ?2 WHERE id = ?1",
                params![id, made],
            )?;
            made
        }
    };
    let found = tx.query_row(
        "SELECT * FROM workspaces WHERE id = ?1",
        [home],
        workspace::row,
    )?;
    tx.commit()?;
    Ok(found)
}

/// A word of the interface, such as the name of an icon. Which ones there are is its business.
fn word(text: &str) -> Result<&str> {
    let fine = (1..=24).contains(&text.len()) && text.chars().all(|c| c.is_ascii_alphanumeric());
    fine.then_some(text)
        .ok_or_else(|| AppError::Invalid("Choose one of the icons and colours.".into()))
}

/// Makes a space, or changes the one with this id. Returns its id.
pub fn save(store: &Store, id: Option<&str>, name: &str, icon: &str, tint: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(AppError::Invalid("Give the space a name.".into()));
    }
    if name.chars().count() > LONGEST_NAME {
        return Err(AppError::Invalid(format!(
            "Keep the name under {LONGEST_NAME} characters."
        )));
    }
    let (icon, tint) = (word(icon)?, word(tint)?);
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let id = match id {
        Some(id) => {
            let changed = tx.execute(
                "UPDATE spaces SET name = ?2, icon = ?3, tint = ?4 WHERE id = ?1",
                params![id, name, icon, tint],
            )?;
            if changed == 0 {
                return Err(gone());
            }
            let home = if id == INTERNET {
                usual_home(&tx)?
            } else {
                tx.query_row("SELECT home_id FROM spaces WHERE id = ?1", [id], |r| {
                    r.get(0)
                })?
            };
            tx.execute(
                "UPDATE workspaces SET name = ?2 WHERE id = ?1",
                params![home, name],
            )?;
            id.to_owned()
        }
        None => {
            let (count, last): (i64, i64) = tx.query_row(
                "SELECT COUNT(*), COALESCE(MAX(position), 0) FROM spaces",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if count >= MOST {
                return Err(AppError::Invalid(format!(
                    "There is room for {MOST} spaces. Remove one first."
                )));
            }
            let id = new_id();
            tx.execute(
                "INSERT INTO spaces VALUES (?1, ?2, ?3, ?4, ?5, NULL)",
                params![id, name, icon, tint, last + 1],
            )?;
            id
        }
    };
    tx.commit()?;
    Ok(id)
}

pub fn put(store: &Store, space_id: &str, project_id: &str) -> Result<()> {
    let conn = store.conn();
    if space_id == INTERNET {
        return Err(AppError::Invalid(
            "This space is for browsing and holds no projects.".into(),
        ));
    }
    let changed = conn.execute(
        "INSERT INTO space_projects
         SELECT w.id, s.id FROM workspaces w, spaces s
         WHERE w.id = ?1 AND w.path IS NOT NULL AND s.id = ?2
         ON CONFLICT(project_id) DO UPDATE SET space_id = excluded.space_id",
        params![project_id, space_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(
            "That space or project no longer exists.".into(),
        ));
    }
    Ok(())
}

/// The home of a space that may be removed. The projects in it go back to Work by themselves.
fn removable(store: &Store, id: &str) -> Result<Option<String>> {
    if id == INTERNET || id == WORK {
        return Err(AppError::Invalid(
            "This space stays, but you can change its name and look.".into(),
        ));
    }
    store
        .conn()
        .query_row("SELECT home_id FROM spaces WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?
        .ok_or_else(gone)
}

#[tauri::command(async)]
pub fn space_list(store: State<'_, Store>) -> Result<Vec<Space>> {
    list(&store)
}
#[tauri::command(async)]
pub fn space_open(store: State<'_, Store>, id: String) -> Result<Workspace> {
    home(&store, &id)
}
#[tauri::command(async)]
pub fn space_save(
    store: State<'_, Store>,
    id: Option<String>,
    name: String,
    icon: String,
    tint: String,
) -> Result<String> {
    save(&store, id.as_deref(), &name, &icon, &tint)
}
#[tauri::command(async)]
pub fn space_put(store: State<'_, Store>, id: String, project_id: String) -> Result<()> {
    put(&store, &id, &project_id)
}
/// Removes a space with its own tabs, notes and conversations. Its projects stay.
#[tauri::command(async)]
pub fn space_remove(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    terminals: State<'_, Terminals>,
    id: String,
) -> Result<()> {
    if let Some(home) = removable(&store, &id)? {
        workspace::workspace_forget(app, store.clone(), agents, terminals, home)?;
    }
    store
        .conn()
        .execute("DELETE FROM spaces WHERE id = ?1", [&id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn world() -> (tempfile::TempDir, Store, Workspace) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::in_memory().unwrap();
        let project = workspace::open(&store, dir.path(), false).unwrap();
        (dir, store, project)
    }
    fn space(store: &Store, id: &str) -> Space {
        let all = list(store).unwrap();
        all.into_iter().find(|s| s.id == id).unwrap()
    }

    #[test]
    fn there_are_three_to_begin_with_and_projects_are_at_work() {
        let (_dir, store, project) = world();
        let all = list(&store).unwrap();
        let names: Vec<_> = all.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["Internet", "Study", "Work"]);
        assert!(all.iter().all(|s| s.home_id.is_none()));
        assert_eq!(space(&store, WORK).project_ids, [project.id]);
    }

    #[test]
    fn a_home_is_made_once_and_is_never_the_one_for_browsing() {
        let (_dir, store, _) = world();
        let study = home(&store, "study").unwrap();
        assert_eq!((study.name.as_str(), study.path), ("Study", None));
        assert_eq!(home(&store, "study").unwrap().id, study.id);
        let internet = home(&store, INTERNET).unwrap();
        assert_ne!(internet.id, study.id);
        assert_eq!(workspace::browsing(&store).unwrap().id, internet.id);
        assert_eq!(space(&store, INTERNET).home_id, Some(internet.id.clone()));
        assert!(keeps(&store.conn(), &study.id).unwrap());
        assert!(!keeps(&store.conn(), &internet.id).unwrap());
        assert!(home(&store, "none").is_err());
    }

    #[test]
    fn a_space_is_made_changed_and_filled() {
        let (_dir, store, project) = world();
        let id = save(&store, None, "  Band   practice ", "sound", "moss").unwrap();
        assert_eq!(space(&store, &id).name, "Band practice");
        let place = home(&store, &id).unwrap();
        put(&store, &id, &project.id).unwrap();
        assert_eq!(
            space(&store, &id).project_ids,
            std::slice::from_ref(&project.id)
        );
        assert!(space(&store, WORK).project_ids.is_empty());
        save(&store, Some(&id), "Band", "sound", "clay").unwrap();
        assert_eq!(home(&store, &id).unwrap().name, "Band");
        assert_eq!(home(&store, &id).unwrap().id, place.id);

        assert!(save(&store, None, " ", "sound", "moss").is_err());
        assert!(save(&store, None, &"a".repeat(41), "sound", "moss").is_err());
        assert!(save(&store, None, "Fine", "url(x)", "moss").is_err());
        assert!(save(&store, Some("none"), "Fine", "sound", "moss").is_err());
        assert!(put(&store, INTERNET, &project.id).is_err());
        assert!(put(&store, "none", &project.id).is_err());
        assert!(
            put(&store, "study", &place.id).is_err(),
            "a home is no project"
        );
    }

    #[test]
    fn projects_of_a_removed_space_go_back_to_work() {
        let (_dir, store, project) = world();
        put(&store, "study", &project.id).unwrap();
        assert!(removable(&store, WORK).is_err() && removable(&store, INTERNET).is_err());
        assert_eq!(removable(&store, "study").unwrap(), None);
        store
            .conn()
            .execute("DELETE FROM spaces WHERE id = 'study'", [])
            .unwrap();
        assert_eq!(space(&store, WORK).project_ids, [project.id]);
    }
}
