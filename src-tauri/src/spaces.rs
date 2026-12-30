//! Modes, which the code calls spaces: Study, Work and the person's own. Each keeps tabs, notes
//! and conversations of its own in a workspace without a folder, its home, and holds projects.
//! All of them share the person's sign-ins. Other accounts are for another user of Nagi.
use crate::{
    agent::Agents,
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
    terminal::Terminals,
    workspace::{self, Workspace},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

/// Browsing as usual. It holds no projects and keeps no conversations.
const INTERNET: &str = "internet";
/// Where a project is that was put nowhere else.
const WORK: &str = "work";
const MOST: i64 = 24;
const LONGEST_NAME: usize = 40;
/// How long a removed mode can be brought back.
const KEPT_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// What new projects are given in turn, so that they are told apart.
const TINTS: [&str; 6] = ["lamp", "moss", "clay", "dusk", "mist", "slate"];

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub icon: String,
    pub tint: String,
    /// Its tabs are out of sight in the sidebar while another project is open.
    pub folded: bool,
    pub archived_at: Option<i64>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub tint: String,
    /// Null until it is opened for the first time.
    pub home_id: Option<String>,
    /// Its home or the project that was open last, where going there leads back to.
    pub last_id: Option<String>,
    pub archived_at: Option<i64>,
    pub removed_at: Option<i64>,
    /// In the order the person gave them.
    pub projects: Vec<Project>,
}

/// Gives every project that is new a place and a colour, whichever way it came.
fn settle(conn: &Connection) -> Result<()> {
    let new: Vec<String> = conn
        .prepare(
            "SELECT id FROM workspaces WHERE path IS NOT NULL
             AND id NOT IN (SELECT project_id FROM space_projects)
             ORDER BY last_opened_at DESC, rowid",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in new {
        let (count, last): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(MAX(position), 0) FROM space_projects",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        conn.execute(
            "INSERT INTO space_projects (project_id, space_id, position, tint)
             VALUES (?1, ?2, ?3, ?4)",
            params![id, WORK, last + 1, TINTS[count as usize % TINTS.len()]],
        )?;
    }
    Ok(())
}

/// Every mode, those that are put away or removed as well. The projects of a removed one are
/// in Work until it is brought back.
pub fn list(store: &Store) -> Result<Vec<Space>> {
    let conn = store.conn();
    settle(&conn)?;
    let projects: Vec<(String, Project)> = conn
        .prepare(
            "SELECT CASE WHEN s.removed_at IS NULL THEN s.id ELSE ?1 END,
                    p.project_id, p.icon, p.tint, p.folded, p.archived_at
             FROM space_projects p JOIN spaces s ON s.id = p.space_id
             ORDER BY p.position, p.project_id",
        )?
        .query_map([WORK], |r| {
            let project = Project {
                id: r.get(1)?,
                icon: r.get(2)?,
                tint: r.get(3)?,
                folded: r.get(4)?,
                archived_at: r.get(5)?,
            };
            Ok((r.get(0)?, project))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let usual: Option<String> = usual_home(&conn)?;
    let spaces = conn
        .prepare(
            "SELECT id, name, icon, tint, home_id, last_id, archived_at, removed_at
             FROM spaces ORDER BY position, rowid",
        )?
        .query_map([], |r| {
            let id: String = r.get(0)?;
            let home_id = if id == INTERNET {
                usual.clone()
            } else {
                r.get(4)?
            };
            let projects: Vec<Project> = projects
                .iter()
                .filter(|(space, _)| *space == id)
                .map(|(_, project)| project.clone())
                .collect();
            let last_id: Option<String> = r.get(5)?;
            Ok(Space {
                // It may have been moved to another mode, or put away, since.
                last_id: last_id.filter(|last| {
                    let open = |p: &&Project| p.id == *last && p.archived_at.is_none();
                    home_id.as_ref() == Some(last) || projects.iter().any(|p| open(&p))
                }),
                home_id,
                id,
                name: r.get(1)?,
                icon: r.get(2)?,
                tint: r.get(3)?,
                archived_at: r.get(6)?,
                removed_at: r.get(7)?,
                projects,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(spaces)
}

/// Remembers that a home or a project was opened. What is opened is no longer put away.
pub fn entered(conn: &Connection, workspace_id: &str) -> Result<()> {
    settle(conn)?;
    let space: Option<String> = conn
        .query_row(
            "SELECT id FROM spaces WHERE home_id = ?1
             UNION ALL
             SELECT CASE WHEN s.removed_at IS NULL THEN s.id ELSE ?2 END
             FROM space_projects p JOIN spaces s ON s.id = p.space_id WHERE p.project_id = ?1",
            params![workspace_id, WORK],
            |r| r.get(0),
        )
        .optional()?;
    conn.execute(
        "UPDATE spaces SET last_id = ?2, archived_at = NULL WHERE id = ?1",
        params![space, workspace_id],
    )?;
    conn.execute(
        "UPDATE space_projects SET archived_at = NULL WHERE project_id = ?1",
        [workspace_id],
    )?;
    Ok(())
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

/// Whether what is said there is kept: in a project, and in every mode but the internet.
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
    AppError::NotFound("That mode no longer exists.".into())
}

/// The home of a mode, made the first time it is asked for.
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
                 VALUES (?1, ?2, NULL, 0, ?3, 0)",
                // Made is not yet opened: nobody was in it last.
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

/// A name as it is kept, without the spaces nobody sees.
fn named(name: &str, what: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(AppError::Invalid(format!("Give the {what} a name.")));
    }
    if name.chars().count() > LONGEST_NAME {
        return Err(AppError::Invalid(format!(
            "Keep the name under {LONGEST_NAME} characters."
        )));
    }
    Ok(name)
}

/// Makes a mode, or changes the one with this id. Returns its id.
pub fn save(store: &Store, id: Option<&str>, name: &str, icon: &str, tint: &str) -> Result<String> {
    let name = named(name, "mode")?;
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
                "SELECT COUNT(*) FILTER (WHERE removed_at IS NULL), COALESCE(MAX(position), 0)
                 FROM spaces",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if count >= MOST {
                return Err(AppError::Invalid(format!(
                    "There is room for {MOST} modes. Remove one first."
                )));
            }
            let id = new_id();
            tx.execute(
                "INSERT INTO spaces (id, name, icon, tint, position) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, name, icon, tint, last + 1],
            )?;
            id
        }
    };
    tx.commit()?;
    Ok(id)
}

/// Moves a project into a mode, after the ones that are there.
pub fn put(store: &Store, space_id: &str, project_id: &str) -> Result<()> {
    let conn = store.conn();
    if space_id == INTERNET {
        return Err(AppError::Invalid(
            "This mode is for browsing and holds no projects.".into(),
        ));
    }
    settle(&conn)?;
    let changed = conn.execute(
        "UPDATE space_projects SET space_id = ?1,
             position = (SELECT MAX(position) + 1 FROM space_projects)
         WHERE project_id = ?2
         AND EXISTS (SELECT 1 FROM spaces WHERE id = ?1 AND removed_at IS NULL)",
        params![space_id, project_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(
            "That mode or project no longer exists.".into(),
        ));
    }
    // The one that is open goes on being what its mode was left with.
    conn.execute(
        "UPDATE spaces SET last_id = ?2 WHERE id = ?1
         AND ?2 = (SELECT id FROM workspaces ORDER BY last_opened_at DESC LIMIT 1)",
        params![space_id, project_id],
    )?;
    Ok(())
}

/// Gives rows new places among each other. The ones that are not named keep theirs.
fn reorder(store: &Store, table: &str, key: &str, ids: &[String]) -> Result<()> {
    let mut conn = store.conn();
    settle(&conn)?;
    let tx = conn.transaction()?;
    let mut places: Vec<i64> = Vec::new();
    for id in ids {
        places.push(
            tx.query_row(
                &format!("SELECT position FROM {table} WHERE {key} = ?1"),
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(gone)?,
        );
    }
    places.sort_unstable();
    // Two that stood at the same place would stay there together.
    for i in 1..places.len() {
        places[i] = places[i].max(places[i - 1] + 1);
    }
    for (id, place) in ids.iter().zip(places) {
        tx.execute(
            &format!("UPDATE {table} SET position = ?2 WHERE {key} = ?1"),
            params![id, place],
        )?;
    }
    tx.commit()?;
    Ok(())
}
pub fn order(store: &Store, ids: &[String]) -> Result<()> {
    reorder(store, "spaces", "id", ids)
}
pub fn order_projects(store: &Store, ids: &[String]) -> Result<()> {
    reorder(store, "space_projects", "project_id", ids)
}

/// The name of a project is Nagi's own. Its folder keeps the one it has.
pub fn save_project(store: &Store, id: &str, name: &str, icon: &str, tint: &str) -> Result<()> {
    let name = named(name, "project")?;
    let (icon, tint) = (word(icon)?, word(tint)?);
    let mut conn = store.conn();
    settle(&conn)?;
    let tx = conn.transaction()?;
    let changed = tx.execute(
        "UPDATE space_projects SET icon = ?2, tint = ?3 WHERE project_id = ?1",
        params![id, icon, tint],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("That project no longer exists.".into()));
    }
    tx.execute(
        "UPDATE workspaces SET name = ?2 WHERE id = ?1",
        params![id, name],
    )?;
    tx.commit()?;
    Ok(())
}

/// Internet is browsing as usual, and Work has every project that is nowhere else.
fn may_go(id: &str) -> Result<()> {
    if id == INTERNET || id == WORK {
        return Err(AppError::Invalid(
            "This mode stays, but you can change its name and look.".into(),
        ));
    }
    Ok(())
}
fn mark(store: &Store, id: &str, archived: Option<i64>, removed: Option<i64>) -> Result<()> {
    let changed = store.conn().execute(
        "UPDATE spaces SET archived_at = ?2, removed_at = ?3 WHERE id = ?1",
        params![id, archived, removed],
    )?;
    if changed == 0 {
        return Err(gone());
    }
    Ok(())
}
fn home_id(store: &Store, id: &str) -> Result<Option<String>> {
    let conn = store.conn();
    conn.query_row("SELECT home_id FROM spaces WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(gone)
}
/// The modes whose time to be brought back is over.
fn overdue(store: &Store, now: i64) -> Result<Vec<String>> {
    let conn = store.conn();
    let mut query = conn.prepare("SELECT id FROM spaces WHERE removed_at < ?1")?;
    let rows = query.query_map([now - KEPT_MS], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
/// Deletes a removed mode with its own tabs, notes and conversations. Its projects are in Work.
fn erase(app: &AppHandle, id: &str) -> Result<()> {
    let store = app.state::<Store>();
    if let Some(home) = home_id(&store, id)? {
        let (agents, terminals) = (app.state::<Agents>(), app.state::<Terminals>());
        workspace::workspace_forget(app.clone(), store.clone(), agents, terminals, home)?;
    }
    store.conn().execute(
        "DELETE FROM spaces WHERE id = ?1 AND removed_at IS NOT NULL",
        [id],
    )?;
    Ok(())
}
/// Runs when Nagi starts, out of its way. One that cannot go yet goes another time.
pub fn sweep(app: AppHandle) {
    std::thread::spawn(move || {
        for id in overdue(&app.state::<Store>(), now_ms()).unwrap_or_default() {
            let _ = erase(&app, &id);
        }
    });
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
pub fn space_order(store: State<'_, Store>, ids: Vec<String>) -> Result<()> {
    order(&store, &ids)
}
#[tauri::command(async)]
pub fn space_put(store: State<'_, Store>, id: String, project_id: String) -> Result<()> {
    put(&store, &id, &project_id)
}
/// Puts a mode away with everything in it.
#[tauri::command(async)]
pub fn space_archive(store: State<'_, Store>, id: String) -> Result<()> {
    may_go(&id)?;
    mark(&store, &id, Some(now_ms()), None)
}
/// Takes a mode out. Everything of its own is kept for thirty days, and its projects stay.
#[tauri::command(async)]
pub fn space_remove(store: State<'_, Store>, agents: State<'_, Agents>, id: String) -> Result<()> {
    may_go(&id)?;
    if let Some(home) = home_id(&store, &id)? {
        crate::agent::require_idle(&agents, &home)?;
    }
    mark(&store, &id, None, Some(now_ms()))
}
/// Brings a mode back that was put away or removed.
#[tauri::command(async)]
pub fn space_restore(store: State<'_, Store>, id: String) -> Result<()> {
    mark(&store, &id, None, None)
}
/// Deletes a removed mode before its time.
#[tauri::command(async)]
pub fn space_erase(app: AppHandle, id: String) -> Result<()> {
    may_go(&id)?;
    erase(&app, &id)
}
#[tauri::command(async)]
pub fn space_project_save(
    store: State<'_, Store>,
    id: String,
    name: String,
    icon: String,
    tint: String,
) -> Result<()> {
    save_project(&store, &id, &name, &icon, &tint)
}
#[tauri::command(async)]
pub fn space_project_fold(store: State<'_, Store>, id: String, folded: bool) -> Result<()> {
    store.conn().execute(
        "UPDATE space_projects SET folded = ?2 WHERE project_id = ?1",
        params![id, folded],
    )?;
    Ok(())
}
#[tauri::command(async)]
pub fn space_project_order(store: State<'_, Store>, ids: Vec<String>) -> Result<()> {
    order_projects(&store, &ids)
}
/// Puts a project away or brings it back. What it has stays as it is.
#[tauri::command(async)]
pub fn space_project_archive(store: State<'_, Store>, id: String, archived: bool) -> Result<()> {
    store.conn().execute(
        "UPDATE space_projects SET archived_at = ?2 WHERE project_id = ?1",
        params![id, archived.then(now_ms)],
    )?;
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
    fn inside(store: &Store, id: &str) -> Vec<String> {
        let projects = space(store, id).projects;
        projects.into_iter().map(|p| p.id).collect()
    }
    fn enter(store: &Store, workspace_id: &str) {
        entered(&store.conn(), workspace_id).unwrap();
    }

    #[test]
    fn there_are_three_to_begin_with_and_projects_are_at_work() {
        let (_dir, store, project) = world();
        let all = list(&store).unwrap();
        let names: Vec<_> = all.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["Internet", "Study", "Work"]);
        assert!(all.iter().all(|s| s.home_id.is_none()));
        assert_eq!(inside(&store, WORK), [project.id]);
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
    fn a_mode_is_made_changed_and_filled() {
        let (_dir, store, project) = world();
        let id = save(&store, None, "  Band   practice ", "sound", "moss").unwrap();
        assert_eq!(space(&store, &id).name, "Band practice");
        let place = home(&store, &id).unwrap();
        put(&store, &id, &project.id).unwrap();
        assert_eq!(inside(&store, &id), std::slice::from_ref(&project.id));
        assert!(inside(&store, WORK).is_empty());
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
    fn a_mode_comes_back_to_what_was_open_in_it() {
        let (_dir, store, project) = world();
        let study = home(&store, "study").unwrap();
        assert_eq!(space(&store, WORK).last_id, None);
        enter(&store, &project.id);
        enter(&store, &study.id);
        assert_eq!(space(&store, WORK).last_id, Some(project.id.clone()));
        assert_eq!(space(&store, "study").last_id, Some(study.id.clone()));
        let opened = |id: &str, at: i64| {
            let sql = "UPDATE workspaces SET last_opened_at = ?2 WHERE id = ?1";
            store.conn().execute(sql, params![id, at]).unwrap();
        };
        // Moved away, it is not where Work was left any more. Study was left at its own tabs.
        opened(&project.id, 1);
        opened(&study.id, 2);
        put(&store, "study", &project.id).unwrap();
        assert_eq!(space(&store, WORK).last_id, None);
        assert_eq!(space(&store, "study").last_id, Some(study.id));
        // Moved while it is open, it is what the mode comes back to.
        put(&store, WORK, &project.id).unwrap();
        opened(&project.id, 3);
        put(&store, "study", &project.id).unwrap();
        assert_eq!(space(&store, "study").last_id, Some(project.id));
    }

    #[test]
    fn a_removed_mode_is_kept_whole_until_its_time_is_over() {
        let (_dir, store, project) = world();
        let study = home(&store, "study").unwrap();
        put(&store, "study", &project.id).unwrap();
        assert!(may_go(WORK).is_err() && may_go(INTERNET).is_err());

        mark(&store, "study", None, Some(now_ms())).unwrap();
        assert_eq!(inside(&store, WORK), std::slice::from_ref(&project.id));
        assert!(put(&store, "study", &project.id).is_err());
        assert!(keeps(&store.conn(), &study.id).unwrap());
        assert_ne!(workspace::browsing(&store).unwrap().id, study.id);
        assert!(overdue(&store, now_ms()).unwrap().is_empty());
        assert_eq!(overdue(&store, now_ms() + KEPT_MS + 1).unwrap(), ["study"]);

        mark(&store, "study", None, None).unwrap();
        assert_eq!(inside(&store, "study"), std::slice::from_ref(&project.id));
        assert_eq!(home(&store, "study").unwrap().id, study.id);

        // Once it is gone for good, its projects still have a place.
        let sql = "DELETE FROM spaces WHERE id = 'study'";
        store.conn().execute(sql, []).unwrap();
        assert_eq!(inside(&store, WORK), [project.id]);
    }

    #[test]
    fn what_is_opened_is_no_longer_put_away() {
        let (_dir, store, project) = world();
        put(&store, "study", &project.id).unwrap();
        mark(&store, "study", Some(1), None).unwrap();
        let sql = "UPDATE space_projects SET archived_at = 1";
        store.conn().execute(sql, []).unwrap();
        assert!(space(&store, "study").projects[0].archived_at.is_some());
        enter(&store, &project.id);
        let study = space(&store, "study");
        assert_eq!(
            (study.archived_at, study.projects[0].archived_at),
            (None, None)
        );
    }

    #[test]
    fn modes_and_projects_stand_where_they_are_put() {
        let (dir, store, first) = world();
        list(&store).unwrap();
        let mut ids = vec![first.id];
        for name in ["b", "c"] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
            let made = workspace::open(&store, &dir.path().join(name), false).unwrap();
            list(&store).unwrap();
            ids.push(made.id);
        }
        assert_eq!(inside(&store, WORK), ids);
        let tints: std::collections::HashSet<_> = space(&store, WORK)
            .projects
            .into_iter()
            .map(|p| p.tint)
            .collect();
        assert_eq!(tints.len(), 3, "they are told apart");
        ids.reverse();
        order_projects(&store, &ids).unwrap();
        assert_eq!(inside(&store, WORK), ids);
        order(&store, &["work", "internet", "study"].map(String::from)).unwrap();
        assert_eq!(list(&store).unwrap()[0].id, WORK);
        assert!(order(&store, &["none".into()]).is_err());

        save_project(&store, &ids[0], " Sea  charts ", "star", "moss").unwrap();
        assert_eq!(space(&store, WORK).projects[0].icon, "star");
        // Opened from its folder again, it keeps the name it was given.
        let again = workspace::open(&store, &dir.path().join("c"), false).unwrap();
        assert_eq!(
            (again.id.as_str(), again.name.as_str()),
            (&*ids[0], "Sea charts")
        );
        assert!(save_project(&store, &ids[0], "", "star", "moss").is_err());
        assert!(save_project(&store, "none", "Fine", "star", "moss").is_err());
    }

    /// What 0.9.0 had saved while You Time was open over a project.
    #[test]
    fn you_time_becomes_browsing_as_usual_and_work_comes_back_to_its_project() {
        use crate::store::MIGRATIONS;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nagi.db");
        let released = 26; // 0.9.0 came with the migrations up to 0026.
        let raw = Connection::open(&path).unwrap();
        for sql in &MIGRATIONS[..released] {
            raw.execute_batch(sql).unwrap();
        }
        raw.pragma_update(None, "user_version", released as i64)
            .unwrap();
        raw.execute_batch(
            r#"INSERT INTO workspaces VALUES ('loose','Browsing',NULL,0,1,9),
                 ('harbour','Harbour','C:/harbour',1,1,5),('lights','Lights','C:/lights',1,1,7);
               INSERT INTO sessions VALUES
                 ('loose','{"version":1,"layout":"browse","activeTabId":"t","youTime":{"from":"harbour"}}',9),
                 ('harbour','{"version":1,"layout":"build","youTime":null}',5),
                 ('lights','{ broken',7);
               INSERT INTO tabs (id,workspace_id,url,position,last_active_at) VALUES
                 ('t','loose','https://ferry.invalid/',0,9),('own','harbour','https://tides.invalid/',0,5);
               INSERT INTO notebooks (id,workspace_id,title,color,symbol,created_at,updated_at)
                 VALUES ('book','loose','Notes','slate','book',1,1);
               INSERT INTO notes (id,workspace_id,notebook_id,title,body,position,created_at,updated_at)
                 VALUES ('n','loose','book','Ferry','At seven',0,1,1);"#,
        )
        .unwrap();
        drop(raw);

        let store = Store::open(&path).unwrap();
        let saved = |id: &str| -> String {
            let sql = "SELECT state FROM sessions WHERE workspace_id = ?1";
            store.conn().query_row(sql, [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(
            saved("loose"),
            r#"{"version":1,"layout":"browse","activeTabId":"t"}"#
        );
        assert_eq!(saved("harbour"), r#"{"version":1,"layout":"build"}"#);
        assert_eq!(saved("lights"), "{ broken", "left for the usual repair");
        let internet = space(&store, INTERNET);
        assert_eq!(internet.home_id.as_deref(), Some("loose"));
        assert_eq!(space(&store, WORK).last_id.as_deref(), Some("harbour"));
        assert_eq!(inside(&store, WORK), ["lights", "harbour"]);
        let place = |table: &str, id: &str| -> String {
            let sql = format!("SELECT workspace_id FROM {table} WHERE id = ?1");
            store.conn().query_row(&sql, [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(place("tabs", "t"), "loose");
        assert_eq!(place("tabs", "own"), "harbour");
        assert_eq!(place("notes", "n"), "loose");
        let kept = store
            .conn()
            .query_row("SELECT count(*) FROM tabs", [], |r| r.get(0));
        assert_eq!(kept, Ok(2));
    }
}
