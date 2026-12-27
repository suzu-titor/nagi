//! Named thread groups with an icon for organizing Build conversations.
use super::{schedule::Agents, threads};
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_GROUPS: usize = 60;
const MAX_NAME: usize = 60;
const MAX_ICON: usize = 32;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadGroup {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub collapsed: bool,
    pub sort_order: f64,
}

fn clean_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME {
        return Err(AppError::Invalid(
            "Enter a group name under 60 characters.".into(),
        ));
    }
    Ok(name.into())
}

fn clean_icon(raw: &str) -> String {
    let icon = raw.trim();
    if icon.is_empty() || icon.chars().count() > MAX_ICON {
        return "folder".into();
    }
    icon.into()
}

pub(crate) fn list(conn: &Connection) -> Result<Vec<ThreadGroup>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, icon, collapsed, sort_order
         FROM thread_groups
         ORDER BY sort_order ASC, created_at ASC",
    )?;
    let groups = stmt
        .query_map([], |r| {
            Ok(ThreadGroup {
                id: r.get(0)?,
                name: r.get(1)?,
                icon: r.get(2)?,
                collapsed: r.get::<_, i64>(3)? != 0,
                sort_order: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(groups)
}

pub fn create(store: &Store, name: &str, icon: &str) -> Result<ThreadGroup> {
    let name = clean_name(name)?;
    let icon = clean_icon(icon);
    let conn = store.conn();
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM thread_groups", [], |r| r.get(0))?;
    if count as usize >= MAX_GROUPS {
        return Err(AppError::Invalid(format!(
            "You can have at most {MAX_GROUPS} conversation groups."
        )));
    }
    let next_order: f64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), -100.0) + 100.0 FROM thread_groups",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0.0);
    let group = ThreadGroup {
        id: new_id(),
        name,
        icon,
        collapsed: false,
        sort_order: next_order,
    };
    conn.execute(
        "INSERT INTO thread_groups (id, name, icon, collapsed, sort_order, created_at)
         VALUES (?1, ?2, ?3, 0, ?4, ?5)",
        params![group.id, group.name, group.icon, group.sort_order, now_ms()],
    )?;
    Ok(group)
}

pub fn update(
    store: &Store,
    group_id: &str,
    name: Option<&str>,
    icon: Option<&str>,
    collapsed: Option<bool>,
) -> Result<ThreadGroup> {
    let conn = store.conn();
    let mut group: ThreadGroup = conn
        .query_row(
            "SELECT id, name, icon, collapsed, sort_order FROM thread_groups WHERE id = ?1",
            [group_id],
            |r| {
                Ok(ThreadGroup {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    icon: r.get(2)?,
                    collapsed: r.get::<_, i64>(3)? != 0,
                    sort_order: r.get(4)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("That group no longer exists.".into()))?;
    if let Some(n) = name {
        group.name = clean_name(n)?;
    }
    if let Some(i) = icon {
        group.icon = clean_icon(i);
    }
    if let Some(c) = collapsed {
        group.collapsed = c;
    }
    conn.execute(
        "UPDATE thread_groups SET name = ?2, icon = ?3, collapsed = ?4 WHERE id = ?1",
        params![group.id, group.name, group.icon, i64::from(group.collapsed)],
    )?;
    Ok(group)
}

pub fn delete(store: &Store, group_id: &str) -> Result<Vec<(String, String)>> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let affected: Vec<(String, String)> = tx
        .prepare("SELECT workspace_id, id FROM threads WHERE group_id = ?1")?
        .query_map([group_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    tx.execute(
        "UPDATE threads SET group_id = NULL WHERE group_id = ?1",
        [group_id],
    )?;
    let removed = tx.execute("DELETE FROM thread_groups WHERE id = ?1", [group_id])?;
    if removed == 0 {
        return Err(AppError::NotFound("That group no longer exists.".into()));
    }
    tx.commit()?;
    Ok(affected)
}

pub fn assign(store: &Store, thread_id: &str, group_id: Option<&str>) -> Result<String> {
    let conn = store.conn();
    let thread = threads::find(&conn, thread_id)?;
    if thread.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation.".into(),
        ));
    }
    if let Some(gid) = group_id {
        let exists: Option<i64> = conn
            .query_row("SELECT 1 FROM thread_groups WHERE id = ?1", [gid], |r| {
                r.get(0)
            })
            .optional()?;
        if exists.is_none() {
            return Err(AppError::NotFound("That group no longer exists.".into()));
        }
    }
    conn.execute(
        "UPDATE threads SET group_id = ?2 WHERE id = ?1",
        params![thread_id, group_id],
    )?;
    Ok(thread.workspace_id)
}

#[tauri::command(async)]
pub fn thread_group_create(
    store: State<'_, Store>,
    name: String,
    icon: String,
) -> Result<ThreadGroup> {
    create(&store, &name, &icon)
}

#[tauri::command(async)]
pub fn thread_group_update(
    store: State<'_, Store>,
    group_id: String,
    name: Option<String>,
    icon: Option<String>,
    collapsed: Option<bool>,
) -> Result<ThreadGroup> {
    update(
        &store,
        &group_id,
        name.as_deref(),
        icon.as_deref(),
        collapsed,
    )
}

#[tauri::command(async)]
pub fn thread_group_delete(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    group_id: String,
) -> Result<()> {
    for (workspace_id, thread_id) in delete(&store, &group_id)? {
        agents.changed(&workspace_id, &thread_id);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn thread_set_group(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    group_id: Option<String>,
) -> Result<()> {
    let workspace_id = assign(&store, &thread_id, group_id.as_deref())?;
    agents.changed(&workspace_id, &thread_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_updates_assigns_and_deletes_groups_without_deleting_threads() {
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES ('w1', 'Tide', '/tmp/tide', 1, 1, 1)",
                [],
            )
            .unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO threads (id, workspace_id, title, draft, created_at, updated_at, seen_at, origin)
                 VALUES ('t1', 'w1', 'Test thread', '{}', 1, 1, 1, 'build')",
                [],
            )
            .unwrap();

        let group = create(&store, "  Release 1.0  ", "sparkles").unwrap();
        assert_eq!(group.name, "Release 1.0");
        assert_eq!(group.icon, "sparkles");
        assert!(!group.collapsed);

        assign(&store, "t1", Some(&group.id)).unwrap();
        let updated = update(
            &store,
            &group.id,
            Some("Release"),
            Some("layers"),
            Some(true),
        )
        .unwrap();
        assert_eq!(updated.name, "Release");
        assert_eq!(updated.icon, "layers");
        assert!(updated.collapsed);

        let all = list(&store.conn()).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0], updated);

        let affected = delete(&store, &group.id).unwrap();
        assert_eq!(affected, vec![("w1".to_string(), "t1".to_string())]);
        assert!(list(&store.conn()).unwrap().is_empty());
        // Thread remains intact with group_id cleared.
        let gid: Option<String> = store
            .conn()
            .query_row("SELECT group_id FROM threads WHERE id = 't1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(gid.is_none());

        // Project icon and GitHub owner/repo clone shorthand
        super::super::rail::set_icon(&store, "w1", Some("icon:sparkles")).unwrap();
        assert_eq!(
            super::super::rail::validate_clone_url("harbour/tide-tables").unwrap(),
            "https://github.com/harbour/tide-tables.git"
        );
    }
}
