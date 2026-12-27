//! Real worktrees on a branch beside the project, named from the task.
use crate::{
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    git,
    store::Store,
};
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub threads: Vec<ThreadBit>,
    pub unsaved: bool,
    pub bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadBit {
    pub id: String,
    pub title: String,
}

/// A branch name from a task title. Empty titles become a short stamp.
pub fn branch_from(title: &str) -> String {
    let mut slug: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "work" } else { slug };
    let slug: String = slug.chars().take(40).collect();
    format!("nagi/{slug}")
}

fn beside(project: &Path) -> PathBuf {
    let name = project
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project".into());
    project
        .parent()
        .unwrap_or(project)
        .join(format!("{name}-worktrees"))
}

fn unique_branch(project: &Path, wanted: &str) -> Result<String> {
    let mut name = wanted.to_string();
    let mut n = 2;
    loop {
        let exists = git::command(project)
            .args([
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{name}"),
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !exists {
            return Ok(name);
        }
        name = format!("{wanted}-{n}");
        n += 1;
        if n > 50 {
            return Err(AppError::Unavailable(
                "Nagi could not find a free branch name. Choose one yourself.".into(),
            ));
        }
    }
}

/// Makes a worktree on a new branch. The project's own checkout stays as it is.
pub fn create(
    project: &Path,
    title: &str,
    branch: Option<&str>,
    base: Option<&str>,
) -> Result<(PathBuf, String)> {
    git::verify_repo(project)?;
    let wanted = match branch {
        Some(name) if !name.trim().is_empty() => name.trim().to_string(),
        _ => branch_from(title),
    };
    let branch = unique_branch(project, &wanted)?;
    let folder = beside(project);
    std::fs::create_dir_all(&folder)?;
    let leaf = branch.replace('/', "-");
    let at = folder.join(&leaf);
    if at.exists() {
        return Err(AppError::Invalid(
            "A worktree with that name is already there. Choose another branch name.".into(),
        ));
    }
    let start = base.filter(|b| !b.is_empty()).unwrap_or("HEAD");
    let target = plain(&at);
    git::git(
        project,
        &[
            "worktree",
            "add",
            "-b",
            &branch,
            "--",
            &target.to_string_lossy(),
            start,
        ],
    )?;
    Ok((at, branch))
}

fn unsaved(path: &Path) -> bool {
    let dirty = git::status(path)
        .map(|s| !s.files.is_empty())
        .unwrap_or(true);
    if dirty {
        return true;
    }
    let ahead = git::git_line(path, &["rev-list", "--count", "@{upstream}..HEAD"]);
    match ahead {
        Ok(n) => n != "0",
        Err(_) => git::git_line(path, &["rev-list", "--count", "HEAD"])
            .map(|n| n != "0")
            .unwrap_or(true),
    }
}

fn folder_bytes(path: &Path) -> Option<u64> {
    fn walk(path: &Path, total: &mut u64) {
        let Ok(entries) = std::fs::read_dir(path) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.file_name().is_some_and(|n| n == ".git") {
                continue;
            }
            if p.is_dir() {
                walk(&p, total);
            } else if let Ok(m) = p.metadata() {
                *total += m.len();
            }
        }
    }
    let mut total = 0;
    walk(path, &mut total);
    Some(total)
}

pub fn list(store: &Store, workspace_id: &str) -> Result<Vec<Worktree>> {
    let project = project_root(store, workspace_id)?;
    require_trusted(store, workspace_id)?;
    let raw = git::git_line(&project, &["worktree", "list", "--porcelain"]).unwrap_or_default();
    let mut out = Vec::new();
    let mut path = None;
    let mut branch = None;
    let flush = |path: &mut Option<PathBuf>,
                 branch: &mut Option<String>,
                 out: &mut Vec<Worktree>,
                 store: &Store,
                 workspace_id: &str,
                 project: &Path| {
        let Some(p) = path.take() else {
            return;
        };
        if std::fs::canonicalize(&p).ok().as_deref() == Some(project) {
            *branch = None;
            return;
        }
        let threads = threads_in(store, workspace_id, &p);
        out.push(Worktree {
            unsaved: unsaved(&p),
            bytes: folder_bytes(&p),
            path: p.to_string_lossy().into_owned(),
            branch: branch.take(),
            threads,
        });
    };
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("worktree ") {
            flush(
                &mut path,
                &mut branch,
                &mut out,
                store,
                workspace_id,
                &project,
            );
            path = Some(PathBuf::from(rest));
        } else if let Some(rest) = line.strip_prefix("branch ") {
            branch = rest.strip_prefix("refs/heads/").map(str::to_string);
        }
    }
    flush(
        &mut path,
        &mut branch,
        &mut out,
        store,
        workspace_id,
        &project,
    );
    Ok(out)
}

fn threads_in(store: &Store, workspace_id: &str, path: &Path) -> Vec<ThreadBit> {
    let Ok(conn) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| store.conn())) else {
        return Vec::new();
    };
    let mut query = match conn
        .prepare("SELECT id, title FROM threads WHERE workspace_id = ?1 AND work_path = ?2")
    {
        Ok(q) => q,
        Err(_) => return Vec::new(),
    };
    let rows = query.query_map(
        rusqlite::params![workspace_id, path.to_string_lossy().as_ref()],
        |r| {
            Ok(ThreadBit {
                id: r.get(0)?,
                title: r.get(1)?,
            })
        },
    );
    rows.ok()
        .map(|r| r.filter_map(|x| x.ok()).collect())
        .unwrap_or_default()
}

pub fn remove(store: &Store, workspace_id: &str, path: &str) -> Result<()> {
    let project = project_root(store, workspace_id)?;
    require_trusted(store, workspace_id)?;
    let target = PathBuf::from(path);
    let listed = list(store, workspace_id)?;
    let found = listed
        .iter()
        .find(|w| Path::new(&w.path) == target || w.path == path)
        .ok_or_else(|| AppError::NotFound("That worktree is not one of this project's.".into()))?;
    if found.unsaved {
        return Err(AppError::Invalid(
            "This worktree has changes that are not committed, or commits nobody else has. Commit or push them first.".into(),
        ));
    }
    if !found.threads.is_empty() {
        return Err(AppError::Invalid(
            "A conversation still uses this worktree. Move it or settle it first.".into(),
        ));
    }
    let plain_path = plain(&target);
    git::git(
        &project,
        &["worktree", "remove", "--", &plain_path.to_string_lossy()],
    )?;
    Ok(())
}

/// Setup scripts run only after the project is trusted.
pub fn run_setup(store: &Store, workspace_id: &str, path: &Path) -> Result<Vec<String>> {
    require_trusted(store, workspace_id)?;
    let scripts = load_scripts(store, workspace_id);
    let mut said = Vec::new();
    for script in scripts.into_iter().filter(|s| s.on_worktree) {
        let out = std::process::Command::new(if cfg!(windows) { "cmd" } else { "sh" })
            .args(if cfg!(windows) {
                ["/C", &script.command]
            } else {
                ["-c", &script.command]
            })
            .current_dir(plain(path))
            .output()?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        said.push(text.trim().to_string());
        if !out.status.success() {
            return Err(AppError::Unavailable(format!(
                "The setup script \"{}\" failed. {}",
                script.name,
                text.trim()
            )));
        }
    }
    Ok(said)
}

struct Script {
    name: String,
    command: String,
    on_worktree: bool,
}

fn load_scripts(store: &Store, workspace_id: &str) -> Vec<Script> {
    let conn = store.conn();
    let raw: Option<String> = conn
        .query_row(
            "SELECT scripts FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let Some(raw) = raw else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<serde_json::Value>>(&raw)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            Some(Script {
                name: v.get("name")?.as_str()?.into(),
                command: v.get("command")?.as_str()?.into(),
                on_worktree: v
                    .get("onWorktree")
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false),
            })
        })
        .collect()
}

#[tauri::command(async)]
pub fn worktree_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<Worktree>> {
    list(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn worktree_remove(
    store: State<'_, Store>,
    agents: State<'_, crate::agent::Agents>,
    workspace_id: String,
    path: String,
) -> Result<()> {
    agents.free_folders(&workspace_id);
    remove(&store, &workspace_id, &path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap().join("app");
        fs::create_dir(&root).unwrap();
        git::git(&root, &["init", "-q", "-b", "main"]).unwrap();
        git::git(&root, &["config", "user.name", "Test"]).unwrap();
        git::git(&root, &["config", "user.email", "test@example.invalid"]).unwrap();
        fs::write(root.join("a.txt"), "one\n").unwrap();
        git::git(&root, &["add", "."]).unwrap();
        git::git(&root, &["commit", "-qm", "first"]).unwrap();
        (dir, root)
    }

    #[test]
    fn names_a_branch_from_the_task() {
        assert_eq!(branch_from("Fix harbour names"), "nagi/fix-harbour-names");
        assert_eq!(branch_from(""), "nagi/work");
    }

    #[test]
    fn creates_a_worktree_beside_the_project() {
        let (_d, root) = repo();
        let (path, branch) = create(&root, "Tide tables", None, None).unwrap();
        assert!(path.join("a.txt").is_file());
        assert_eq!(branch, "nagi/tide-tables");
        assert_eq!(
            git::git_line(&root, &["branch", "--show-current"]).unwrap(),
            "main"
        );
        git::git(
            &root,
            &[
                "worktree",
                "remove",
                "--force",
                "--",
                &path.to_string_lossy(),
            ],
        )
        .unwrap();
    }
}
