//! Project scripts: named commands saved per project and run on request.
//! Scripts never run until the project is trusted.
use crate::{
    error::{AppError, Result},
    store::{new_id, Store},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_SCRIPTS: usize = 50;
const MAX_NAME: usize = 120;
const MAX_COMMAND: usize = 2_000;
const MAX_URL: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScript {
    pub id: String,
    pub name: String,
    pub command: String,
    pub on_worktree: bool,
    pub url: Option<String>,
}

fn require_workspace(store: &Store, workspace_id: &str) -> Result<()> {
    let exists: Option<String> = store
        .conn()
        .query_row(
            "SELECT id FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::NotFound(
            "That workspace no longer exists.".into(),
        ));
    }
    Ok(())
}

fn clean_url(raw: Option<&str>) -> Result<Option<String>> {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if text.len() > MAX_URL {
        return Err(AppError::Invalid("That script address is too long.".into()));
    }
    let parsed = url::Url::parse(text).map_err(|_| {
        AppError::Invalid("Script address must start with http:// or https://.".into())
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::Invalid(
            "Script address must start with http:// or https://.".into(),
        ));
    }
    Ok(Some(parsed.to_string()))
}

pub fn list(store: &Store, workspace_id: &str) -> Result<Vec<ProjectScript>> {
    require_workspace(store, workspace_id)?;
    let conn = store.conn();
    let mut stmt = conn.prepare(
        "SELECT id, name, command, on_worktree, url
         FROM project_scripts
         WHERE workspace_id = ?1
         ORDER BY position ASC, id ASC",
    )?;
    let rows = stmt
        .query_map([workspace_id], |r| {
            Ok(ProjectScript {
                id: r.get(0)?,
                name: r.get(1)?,
                command: r.get(2)?,
                on_worktree: r.get::<_, i64>(3)? != 0,
                url: r.get(4)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn save(
    store: &Store,
    workspace_id: &str,
    scripts: Vec<ProjectScript>,
) -> Result<Vec<ProjectScript>> {
    require_workspace(store, workspace_id)?;
    if scripts.len() > MAX_SCRIPTS {
        return Err(AppError::Invalid(format!(
            "A project can have at most {MAX_SCRIPTS} scripts."
        )));
    }
    let mut cleaned = Vec::with_capacity(scripts.len());
    for s in scripts {
        let name = s.name.trim().to_string();
        let command = s.command.trim().to_string();
        if name.is_empty() {
            return Err(AppError::Invalid("Give each script a name.".into()));
        }
        if name.len() > MAX_NAME {
            return Err(AppError::Invalid("That script name is too long.".into()));
        }
        if command.is_empty() {
            return Err(AppError::Invalid(format!(
                "Give “{name}” a command to run."
            )));
        }
        if command.len() > MAX_COMMAND {
            return Err(AppError::Invalid("That script command is too long.".into()));
        }
        let url = clean_url(s.url.as_deref())?;
        let id = if s.id.trim().is_empty() {
            new_id()
        } else {
            s.id.trim().to_string()
        };
        cleaned.push(ProjectScript {
            id,
            name,
            command,
            on_worktree: s.on_worktree,
            url,
        });
    }
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM project_scripts WHERE workspace_id = ?1",
        [workspace_id],
    )?;
    for (position, script) in cleaned.iter().enumerate() {
        tx.execute(
            "INSERT INTO project_scripts (id, workspace_id, name, command, on_worktree, url, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                script.id,
                workspace_id,
                script.name,
                script.command,
                i64::from(script.on_worktree),
                script.url,
                position as i64,
            ],
        )?;
    }
    tx.commit()?;
    Ok(cleaned)
}

#[tauri::command(async)]
pub fn script_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<ProjectScript>> {
    list(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn script_save(
    store: State<'_, Store>,
    workspace_id: String,
    scripts: Vec<ProjectScript>,
) -> Result<Vec<ProjectScript>> {
    save(&store, &workspace_id, scripts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(store: &Store) -> String {
        let id = "w1".to_string();
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES (?1, 'Tide', '/tmp/tide', 1, 1, 1)",
                [&id],
            )
            .unwrap();
        id
    }

    #[test]
    fn saves_lists_and_replaces_project_scripts() {
        let store = Store::in_memory().unwrap();
        let w = workspace(&store);
        assert!(list(&store, &w).unwrap().is_empty());

        let saved = save(
            &store,
            &w,
            vec![
                ProjectScript {
                    id: "".into(),
                    name: "  Dev server ".into(),
                    command: "npm run dev".into(),
                    on_worktree: false,
                    url: Some("http://localhost:5173".into()),
                },
                ProjectScript {
                    id: "s2".into(),
                    name: "Install".into(),
                    command: "npm install".into(),
                    on_worktree: true,
                    url: None,
                },
            ],
        )
        .unwrap();
        assert_eq!(saved.len(), 2);
        assert!(!saved[0].id.is_empty());
        assert_eq!(saved[0].name, "Dev server");
        assert_eq!(saved[0].url.as_deref(), Some("http://localhost:5173/"));
        assert_eq!(list(&store, &w).unwrap(), saved);
    }

    #[test]
    fn rejects_invalid_names_commands_and_urls() {
        let store = Store::in_memory().unwrap();
        let w = workspace(&store);
        assert!(save(
            &store,
            &w,
            vec![ProjectScript {
                id: "1".into(),
                name: " ".into(),
                command: "echo hi".into(),
                on_worktree: false,
                url: None,
            }]
        )
        .is_err());
        assert!(save(
            &store,
            &w,
            vec![ProjectScript {
                id: "1".into(),
                name: "Bad url".into(),
                command: "echo hi".into(),
                on_worktree: false,
                url: Some("javascript:alert(1)".into()),
            }]
        )
        .is_err());
    }
}
