//! Real worktrees on a branch beside the project, named from the task.
use crate::{
    agent::process::Tree,
    error::{AppError, Result},
    files::{plain, project_root, require_trusted},
    git,
    preview::shell,
    scripts,
    store::Store,
};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};
use tauri::State;

/// Bigger files have no place in Git.
const MOST_KEPT: u64 = 5 * 1024 * 1024;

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

/// Two builds that begin at once would find the same name free.
static MAKING: Mutex<()> = Mutex::new(());

/// Makes a worktree on a new branch. The project's own checkout stays as it is.
pub fn create(
    project: &Path,
    title: &str,
    branch: Option<&str>,
    base: Option<&str>,
) -> Result<(PathBuf, String)> {
    let _one = MAKING.lock().unwrap_or_else(|e| e.into_inner());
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

/// Removes a worktree nobody needs for now. What was not committed is, on its branch, so that
/// `bring_back` has everything. Where something could not be kept that way the folder stays.
pub fn put_away(store: &Store, workspace_id: &str, path: &Path, thread_id: &str) -> Result<()> {
    let project = project_root(store, workspace_id)?;
    require_trusted(store, workspace_id)?;
    if !path.is_dir() {
        return Ok(());
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let stays = |why: &str| AppError::Invalid(format!("The folder {name} stays, because {why}."));
    let root = std::fs::canonicalize(path)?;
    let listed = git::git_line(&project, &["worktree", "list", "--porcelain"])?;
    let known = listed.lines().filter_map(|l| l.strip_prefix("worktree "));
    if root == project
        || !known
            .filter_map(|p| std::fs::canonicalize(p).ok())
            .any(|p| p == root)
    {
        return Err(stays("it is not a worktree of this project"));
    }
    let users = threads_in(store, workspace_id, path);
    if users.iter().any(|t| t.id != thread_id) {
        return Err(stays("another conversation works in it"));
    }
    if git::branch_name(&root).is_none() {
        return Err(stays("it is on no branch"));
    }
    let changed = git::status(&root)?.files;
    for file in &changed {
        let big = root
            .join(&file.path)
            .metadata()
            .is_ok_and(|m| m.len() > MOST_KEPT);
        if big || git::looks_secret(&file.path) {
            let what = if big {
                "is too large"
            } else {
                "may hold a secret"
            };
            return Err(stays(&format!("{} {what} to be kept in Git", file.path)));
        }
    }
    if !changed.is_empty() {
        git::git(&root, &["add", "-A"])?;
        let by = [
            "-c",
            "user.name=Nagi",
            "-c",
            "user.email=nagi@localhost.invalid",
        ];
        let commit = ["commit", "-q", "--no-verify", "--no-gpg-sign", "-m"];
        let words = ["Keep what was not committed when this was put away"];
        git::git(&root, &[&by[..], &commit, &words].concat())?;
    }
    git::git(
        &project,
        &["worktree", "remove", "--", &plain(path).to_string_lossy()],
    )
    .map(drop)
    .map_err(|_| stays("a program is still using it"))
}

/// Makes a folder that was put away again, for a conversation that goes on in it.
pub fn bring_back(project: &Path, path: &Path, branch: &str) -> Result<()> {
    let _one = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    git::verify_repo(project)?;
    // Git remembers folders that went without it, and would refuse the name.
    git::git(project, &["worktree", "prune"])?;
    let at = plain(path);
    let made = git::git(
        project,
        &["worktree", "add", "--", &at.to_string_lossy(), branch],
    );
    made.map(drop).map_err(|_| {
        AppError::Unavailable(format!(
            "The folder of this conversation is gone and could not be made again from the branch {branch}. Start a new conversation."
        ))
    })
}

/// Runs the scripts the person marked for new worktrees, one after another.
/// `hold` learns of each, so that stopping the run stops it too.
pub fn run_setup(
    store: &Store,
    workspace_id: &str,
    path: &Path,
    hold: impl Fn(Arc<Tree>) -> bool,
) -> Result<()> {
    require_trusted(store, workspace_id)?;
    let scripts = scripts::list(store, workspace_id)?;
    for script in scripts.into_iter().filter(|s| s.on_worktree) {
        let child = shell(&script.command)
            .current_dir(plain(path))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let tree = Tree::new(&child);
        if !hold(tree.clone()) {
            tree.kill();
            return Err(AppError::Invalid("This was stopped.".into()));
        }
        let out = child.wait_with_output()?;
        if !out.status.success() {
            let said = [out.stdout, out.stderr].concat();
            return Err(AppError::Unavailable(format!(
                "The script \"{}\" failed in the new worktree. {}",
                script.name,
                last_words(&String::from_utf8_lossy(&said))
            )));
        }
    }
    Ok(())
}

/// The end of a long output, where the reason stands.
fn last_words(said: &str) -> String {
    let said = said.trim();
    let from = said.char_indices().rev().nth(599).map_or(0, |(at, _)| at);
    said[from..].to_string()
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
