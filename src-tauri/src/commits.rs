//! The folder a conversation works in: its state, diffs, branches, commits, push and pull.
//! Person-facing Git runs the person's own `git`, with hooks, and only after a press.
use crate::{
    checkpoint,
    error::{AppError, Result},
    files::{project_root, require_trusted},
    git, pulls,
    store::Store,
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkPlace {
    Project,
    Worktree {
        branch: Option<String>,
        base: Option<String>,
        path: Option<String>,
    },
    Copy,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkState {
    /// Whether the folder has Git of its own. Without it, the numbers are what the conversation did.
    pub repository: bool,
    pub path: String,
    pub branch: Option<String>,
    pub base: Option<String>,
    pub added: u32,
    pub removed: u32,
    pub files: u32,
    pub ahead: u32,
    pub behind: u32,
    pub remote: Option<String>,
    pub pull_request: Option<pulls::PullRequest>,
    pub pull_requests_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffSource {
    Uncommitted,
    Run { run_id: String },
    Base { base: Option<String> },
    Commit { hash: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub used_in: Option<String>,
    pub at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    pub at: i64,
}

pub struct Work {
    pub workspace_id: String,
    pub thread_id: String,
    pub folder: PathBuf,
}

pub fn work_of(store: &Store, thread_id: &str) -> Result<Work> {
    let row: Option<(String, Option<String>, Option<String>)> = store
        .conn()
        .query_row(
            "SELECT workspace_id, place, work_path FROM threads WHERE id = ?1",
            [thread_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let (workspace_id, place, work_path) =
        row.ok_or_else(|| AppError::NotFound("That conversation no longer exists.".into()))?;
    require_trusted(store, &workspace_id)?;
    let project = project_root(store, &workspace_id)?;
    let folder = match place
        .as_deref()
        .and_then(|p| serde_json::from_str::<WorkPlace>(p).ok())
    {
        Some(WorkPlace::Worktree {
            path: Some(path), ..
        }) => PathBuf::from(path),
        Some(WorkPlace::Copy) => copy_folder(store, thread_id).unwrap_or(project.clone()),
        _ => work_path
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
            .unwrap_or(project),
    };
    if !folder.is_dir() {
        return Err(AppError::NotFound(
            "The folder this conversation works in is gone.".into(),
        ));
    }
    Ok(Work {
        workspace_id,
        thread_id: thread_id.into(),
        folder,
    })
}

fn copy_folder(store: &Store, thread_id: &str) -> Option<PathBuf> {
    store
        .conn()
        .query_row(
            "SELECT sandbox FROM agent_runs WHERE thread_id = ?1 AND sandbox != '' ORDER BY started_at DESC LIMIT 1",
            [thread_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

fn tell(app: &AppHandle, work: &Work) {
    let _ = app.emit_to(
        crate::UI_WEBVIEW,
        "work:changed",
        serde_json::json!({ "workspaceId": work.workspace_id, "path": work.folder }),
    );
}

fn is_repo(folder: &Path) -> bool {
    git::status(folder).map(|s| s.repository).unwrap_or(false)
}

fn count_pair(folder: &Path, args: &[&str]) -> (u32, u32) {
    git::git_line(folder, args)
        .ok()
        .and_then(|s| {
            let mut p = s.split_whitespace();
            Some((p.next()?.parse().ok()?, p.next()?.parse().ok()?))
        })
        .unwrap_or((0, 0))
}

pub fn state(store: &Store, thread_id: &str) -> Result<WorkState> {
    let work = work_of(store, thread_id)?;
    let folder = &work.folder;
    if !is_repo(folder) {
        let changed = match first_run(store, thread_id)? {
            Some(run) => checkpoint::changed(folder, &run).unwrap_or_default(),
            None => vec![],
        };
        return Ok(WorkState {
            repository: false,
            path: folder.to_string_lossy().into_owned(),
            branch: None,
            base: None,
            added: changed.iter().map(|f| f.added).sum(),
            removed: changed.iter().map(|f| f.removed).sum(),
            files: changed.len() as u32,
            ahead: 0,
            behind: 0,
            remote: None,
            pull_request: None,
            pull_requests_reason: Some("This folder doesn't use Git yet.".into()),
        });
    }
    let status = git::status(folder)?;
    let (added, removed) = numstat_worktree(folder);
    let (ahead, behind) = count_pair(
        folder,
        &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
    );
    let remote = git::git_line(folder, &["rev-parse", "--abbrev-ref", "@{upstream}"]).ok();
    let base = default_base(folder);
    let (pull_request, pull_requests_reason) = pulls::of_branch(folder, status.branch.as_deref());
    Ok(WorkState {
        repository: true,
        path: folder.to_string_lossy().into_owned(),
        branch: status.branch,
        base,
        added,
        removed,
        files: status.files.len() as u32,
        ahead: if remote.is_some() { ahead } else { 0 },
        behind: if remote.is_some() { behind } else { 0 },
        remote,
        pull_request,
        pull_requests_reason,
    })
}

fn numstat_worktree(folder: &Path) -> (u32, u32) {
    let has_head = git::git(folder, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok();
    let mut args = vec!["diff", "--numstat", "--no-ext-diff", "--no-textconv"];
    if has_head {
        args.push("HEAD");
    }
    let raw = git::git(folder, &args).unwrap_or_default();
    let mut added = 0;
    let mut removed = 0;
    for line in String::from_utf8_lossy(&raw).lines() {
        let mut p = line.split('\t');
        added += p.next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
        removed += p.next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
    }
    (added, removed)
}

fn default_base(folder: &Path) -> Option<String> {
    for name in ["origin/main", "origin/master", "main", "master"] {
        if git::git(folder, &["rev-parse", "--verify", "-q", name]).is_ok() {
            return Some(name.into());
        }
    }
    None
}

pub fn diff(
    store: &Store,
    thread_id: &str,
    source: DiffSource,
    ignore_space: bool,
) -> Result<(Vec<FileChange>, String, bool)> {
    let work = work_of(store, thread_id)?;
    let folder = &work.folder;
    if let DiffSource::Run { run_id } = &source {
        let mut how = vec!["--find-renames"];
        if ignore_space {
            how.push("--ignore-all-space");
        }
        let next = next_run(store, run_id)?;
        let text = checkpoint::compare(folder, run_id, next.as_deref(), &how, git::shown)?;
        return Ok(read_diff(text));
    }
    if !is_repo(folder) {
        // Without commits to compare with, it is what this conversation did.
        let Some(run) = first_run(store, thread_id)? else {
            return Ok((vec![], String::new(), false));
        };
        let how: &[&str] = if ignore_space {
            &["--find-renames", "--ignore-all-space"]
        } else {
            &["--find-renames"]
        };
        return Ok(read_diff(checkpoint::compare(
            folder,
            &run,
            None,
            how,
            git::shown,
        )?));
    }
    let mut args: Vec<String> = vec![
        "diff".into(),
        "--no-ext-diff".into(),
        "--no-textconv".into(),
        "--no-color".into(),
        "--find-renames".into(),
    ];
    if ignore_space {
        args.push("--ignore-all-space".into());
    }
    match source {
        DiffSource::Uncommitted => {
            if git::git(folder, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
                args.push("HEAD".into());
            }
        }
        DiffSource::Run { .. } => {}
        DiffSource::Base { ref base } => {
            let base = base
                .clone()
                .or_else(|| default_base(folder))
                .ok_or_else(|| {
                    AppError::Invalid("This branch has no base to compare with.".into())
                })?;
            let merge = git::git_line(folder, &["merge-base", "HEAD", &base]).unwrap_or(base);
            args.push(merge);
        }
        DiffSource::Commit { ref hash } => {
            if !hash.chars().all(|c| c.is_ascii_hexdigit()) || hash.len() < 4 || hash.len() > 64 {
                return Err(AppError::Invalid("That is not a commit.".into()));
            }
            args = vec![
                "show".into(),
                "--no-ext-diff".into(),
                "--no-textconv".into(),
                "--no-color".into(),
                "--format=".into(),
                hash.to_string(),
            ];
            if ignore_space {
                args.insert(1, "--ignore-all-space".into());
            }
        }
    }
    args.push("--".into());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut c = git::command(folder);
    c.args(&arg_refs);
    let mut text = git::shown(c)?;
    if matches!(source, DiffSource::Uncommitted | DiffSource::Base { .. }) {
        text.push_str(&untracked_diff(folder, ignore_space)?);
    }
    Ok(read_diff(text))
}

fn read_diff(text: String) -> (Vec<FileChange>, String, bool) {
    let cut = text.contains("[The rest of this diff is too large to show.]");
    (files_of(&text), text, cut)
}

/// The first message of a conversation that has a copy of the folder from before it.
fn first_run(store: &Store, thread_id: &str) -> Result<Option<String>> {
    Ok(store
        .conn()
        .query_row(
            "SELECT id FROM agent_runs WHERE thread_id = ?1 AND checkpoint = 1 AND sandbox = ''
             ORDER BY queued_at, rowid LIMIT 1",
            [thread_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// The run after this one in its conversation that worked in the same place.
/// Its copy of the folder is how this run left it.
fn next_run(store: &Store, run_id: &str) -> Result<Option<String>> {
    Ok(store
        .conn()
        .query_row(
            "SELECT next.id FROM agent_runs AS run JOIN agent_runs AS next
               ON next.thread_id = run.thread_id AND next.place IS run.place
              AND next.checkpoint = 1 AND (next.queued_at, next.rowid) > (run.queued_at, run.rowid)
             WHERE run.id = ?1 ORDER BY next.queued_at, next.rowid LIMIT 1",
            [run_id],
            |r| r.get(0),
        )
        .optional()?)
}

fn untracked_diff(folder: &Path, ignore_space: bool) -> Result<String> {
    let status = git::status(folder)?;
    let mut out = String::new();
    for file in status
        .files
        .into_iter()
        .filter(|f| f.status == "??")
        .take(100)
    {
        let mut c = git::command(folder);
        c.args([
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
        ]);
        if ignore_space {
            c.arg("--ignore-all-space");
        }
        let target = if file.path == "-" {
            "./-"
        } else {
            file.path.as_str()
        };
        c.args(["--", "/dev/null", target]);
        out.push_str(&git::shown(c)?);
        if out.len() > git::MAX_DIFF {
            break;
        }
    }
    Ok(out)
}

fn files_of(diff: &str) -> Vec<FileChange> {
    let mut files = Vec::new();
    let mut path = String::new();
    let mut added = 0;
    let mut removed = 0;
    let push = |files: &mut Vec<FileChange>, path: &str, added: u32, removed: u32| {
        if !path.is_empty() {
            files.push(FileChange {
                path: path.into(),
                added,
                removed,
            });
        }
    };
    for line in diff.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            push(&mut files, &path, added, removed);
            added = 0;
            removed = 0;
            path = rest
                .rsplit_once(" b/")
                .map(|(_, b)| b.to_string())
                .unwrap_or_default();
        } else if line.starts_with('+') && !line.starts_with("+++") {
            added += 1;
        } else if line.starts_with('-') && !line.starts_with("---") {
            removed += 1;
        }
    }
    push(&mut files, &path, added, removed);
    files
}

pub fn branches(store: &Store, workspace_id: &str, thread_id: Option<&str>) -> Result<Vec<Branch>> {
    require_trusted(store, workspace_id)?;
    let folder = match thread_id {
        Some(id) => work_of(store, id)?.folder,
        None => project_root(store, workspace_id)?,
    };
    if !is_repo(&folder) {
        return Ok(vec![]);
    }
    let current = git::branch_name(&folder);
    let raw = git::git(
        &folder,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(committerdate:unix)%09%(worktreepath)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let mut out = Vec::new();
    for line in String::from_utf8_lossy(&raw).lines() {
        let mut p = line.split('\t');
        let refname = p.next().unwrap_or("");
        let _hash = p.next();
        let at: i64 = p.next().and_then(|s| s.parse().ok()).unwrap_or(0) * 1000;
        let used = p.next().filter(|s| !s.is_empty()).map(str::to_string);
        let (name, remote) = if let Some(n) = refname.strip_prefix("refs/heads/") {
            (n.to_string(), false)
        } else if let Some(n) = refname.strip_prefix("refs/remotes/") {
            if n.ends_with("/HEAD") {
                continue;
            }
            (n.to_string(), true)
        } else {
            continue;
        };
        out.push(Branch {
            current: current.as_deref() == Some(name.as_str()),
            used_in: used
                .filter(|u| std::fs::canonicalize(u).ok() != std::fs::canonicalize(&folder).ok()),
            name,
            remote,
            at,
        });
    }
    Ok(out)
}

fn folder_busy(store: &Store, folder: &Path) -> bool {
    let conn = store.conn();
    let running: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM agent_runs WHERE state IN ('queued','running','waiting')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    running > 0 && folder.exists()
}

pub fn switch(
    store: &Store,
    workspace_id: &str,
    thread_id: Option<&str>,
    branch: &str,
    create: bool,
) -> Result<PathBuf> {
    require_trusted(store, workspace_id)?;
    let folder = match thread_id {
        Some(id) => work_of(store, id)?.folder,
        None => project_root(store, workspace_id)?,
    };
    if folder_busy(store, &folder) {
        return Err(AppError::Invalid(
            "Something is working in this folder. Wait for it to finish, then switch.".into(),
        ));
    }
    if !git::status(&folder)?.files.is_empty() && !create {
        // Switching with local edits is allowed by Git when they fit; refuse when they would be lost.
        let check = git::user_command(&folder)
            .args(["switch", "--", branch])
            .output()
            .map_err(git::missing)?;
        if !check.status.success() {
            return Err(AppError::Invalid(format!(
                "The branch could not be switched. {}",
                String::from_utf8_lossy(&check.stderr).trim()
            )));
        }
        return Ok(folder);
    }
    let mut c = git::user_command(&folder);
    if create {
        c.args(["switch", "-c", branch]);
    } else if branch.contains('/') && !branch.starts_with("origin/") {
        c.args(["switch", "--", branch]);
    } else if let Some(remote) = branch.strip_prefix("origin/") {
        c.args(["switch", "-c", remote, "--track", branch]);
    } else {
        c.args(["switch", "--", branch]);
    }
    let out = c.output().map_err(git::missing)?;
    if !out.status.success() {
        return Err(AppError::Invalid(format!(
            "The branch could not be switched. {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(folder)
}

pub fn log(store: &Store, thread_id: &str, limit: u32) -> Result<Vec<Commit>> {
    let work = work_of(store, thread_id)?;
    if !is_repo(&work.folder) {
        return Ok(vec![]);
    }
    let n = limit.clamp(1, 100).to_string();
    let raw = git::git(
        &work.folder,
        &["log", "-n", &n, "--format=%H%x09%s%x09%an%x09%ct"],
    )?;
    Ok(String::from_utf8_lossy(&raw)
        .lines()
        .filter_map(|line| {
            let mut p = line.split('\t');
            Some(Commit {
                hash: p.next()?.into(),
                subject: p.next()?.into(),
                author: p.next()?.into(),
                at: p.next()?.parse::<i64>().ok()? * 1000,
            })
        })
        .collect())
}

pub fn write_message(store: &Store, thread_id: &str, paths: Option<&[String]>) -> Result<String> {
    let (files, diff, _) = diff(store, thread_id, DiffSource::Uncommitted, false)?;
    let chosen: Vec<_> = match paths {
        Some(list) if !list.is_empty() => files
            .into_iter()
            .filter(|f| list.contains(&f.path))
            .collect(),
        _ => files,
    };
    if chosen.is_empty() {
        return Err(AppError::Invalid(
            "There are no changes to describe.".into(),
        ));
    }
    let paths: Vec<_> = chosen.iter().map(|f| f.path.as_str()).collect();
    if let Ok(said) = crate::agent::quick::commit_message(store, thread_id, &diff, &paths) {
        return Ok(said);
    }
    // Without an agent to word it, what changed is said plainly.
    let names: Vec<_> = chosen.iter().map(|f| f.path.as_str()).take(4).collect();
    let more = chosen.len().saturating_sub(names.len());
    let mut message = if chosen.len() == 1 {
        format!("Update {}", names[0])
    } else {
        format!("Update {}", names.join(", "))
    };
    if more > 0 {
        message.push_str(&format!(" and {more} more"));
    }
    let added: u32 = chosen.iter().map(|f| f.added).sum();
    let removed: u32 = chosen.iter().map(|f| f.removed).sum();
    message.push_str(&format!("\n\n{added} lines added, {removed} removed."));
    Ok(message)
}

fn said_of(out: &std::process::Output) -> String {
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    let err = String::from_utf8_lossy(&out.stderr);
    if !err.trim().is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(err.trim());
    }
    text.trim().to_string()
}

pub fn commit(
    store: &Store,
    thread_id: &str,
    message: &str,
    paths: Option<&[String]>,
) -> Result<(String, String)> {
    let work = work_of(store, thread_id)?;
    let message = message.trim();
    if message.is_empty() {
        return Err(AppError::Invalid("Write a commit message first.".into()));
    }
    if !is_repo(&work.folder) {
        return Err(AppError::Invalid("This folder doesn't use Git yet.".into()));
    }
    if let Some(paths) = paths {
        if paths.is_empty() {
            return Err(AppError::Invalid("Choose at least one file.".into()));
        }
        let mut add = git::user_command(&work.folder);
        add.args(["add", "--"]);
        add.args(paths);
        let out = add.output().map_err(git::missing)?;
        if !out.status.success() {
            return Err(AppError::Unavailable(said_of(&out)));
        }
    } else {
        let out = git::user_command(&work.folder)
            .args(["add", "-A", "--", "."])
            .output()
            .map_err(git::missing)?;
        if !out.status.success() {
            return Err(AppError::Unavailable(said_of(&out)));
        }
    }
    let out = git::user_command(&work.folder)
        .args(["commit", "-m", message])
        .output()
        .map_err(git::missing)?;
    let said = said_of(&out);
    if !out.status.success() {
        return Err(AppError::Unavailable(if said.is_empty() {
            "The commit did not go through. Read what Git said and try again.".into()
        } else {
            said
        }));
    }
    let hash = git::git_line(&work.folder, &["rev-parse", "HEAD"])?;
    Ok((hash, said))
}

pub fn push(store: &Store, thread_id: &str) -> Result<String> {
    let work = work_of(store, thread_id)?;
    let mut c = git::user_command(&work.folder);
    let upstream = git::git_line(&work.folder, &["rev-parse", "--abbrev-ref", "@{upstream}"]);
    if upstream.is_ok() {
        c.arg("push");
    } else {
        c.args(["push", "-u", "origin", "HEAD"]);
    }
    let out = c.output().map_err(git::missing)?;
    let said = said_of(&out);
    if !out.status.success() {
        return Err(AppError::Unavailable(if said.is_empty() {
            "The push did not go through. Check the remote and your sign-in.".into()
        } else {
            said
        }));
    }
    Ok(said)
}

pub fn pull(store: &Store, thread_id: &str) -> Result<String> {
    let work = work_of(store, thread_id)?;
    let out = git::user_command(&work.folder)
        .args(["pull", "--ff-only"])
        .output()
        .map_err(git::missing)?;
    let said = said_of(&out);
    if !out.status.success() {
        return Err(AppError::Unavailable(if said.is_empty() {
            "The pull needs a merge, so nothing was changed. Pull from a terminal if you want a merge.".into()
        } else {
            said
        }));
    }
    Ok(said)
}

#[tauri::command(async)]
pub fn work_state(store: State<'_, Store>, thread_id: String) -> Result<WorkState> {
    state(&store, &thread_id)
}

#[tauri::command(async)]
pub fn work_diff(
    store: State<'_, Store>,
    thread_id: String,
    source: DiffSource,
    ignore_space: bool,
) -> Result<serde_json::Value> {
    let (files, diff, cut) = diff(&store, &thread_id, source, ignore_space)?;
    Ok(serde_json::json!({ "files": files, "diff": diff, "cut": cut }))
}

#[tauri::command(async)]
pub fn git_branches(
    store: State<'_, Store>,
    workspace_id: String,
    thread_id: Option<String>,
) -> Result<Vec<Branch>> {
    branches(&store, &workspace_id, thread_id.as_deref())
}

#[tauri::command(async)]
pub fn git_switch(
    app: AppHandle,
    store: State<'_, Store>,
    workspace_id: String,
    thread_id: Option<String>,
    branch: String,
    create: bool,
) -> Result<()> {
    let folder = switch(&store, &workspace_id, thread_id.as_deref(), &branch, create)?;
    if let Some(id) = thread_id {
        if let Ok(work) = work_of(&store, &id) {
            tell(&app, &work);
        }
    } else {
        let _ = app.emit_to(
            crate::UI_WEBVIEW,
            "work:changed",
            serde_json::json!({ "workspaceId": workspace_id, "path": folder }),
        );
    }
    Ok(())
}

#[tauri::command(async)]
pub fn git_log(store: State<'_, Store>, thread_id: String, limit: u32) -> Result<Vec<Commit>> {
    log(&store, &thread_id, limit)
}

#[tauri::command(async)]
pub fn git_write_message(
    store: State<'_, Store>,
    thread_id: String,
    paths: Option<Vec<String>>,
) -> Result<String> {
    write_message(&store, &thread_id, paths.as_deref())
}

#[tauri::command(async)]
pub fn git_commit(
    app: AppHandle,
    store: State<'_, Store>,
    thread_id: String,
    message: String,
    paths: Option<Vec<String>>,
) -> Result<serde_json::Value> {
    let work = work_of(&store, &thread_id)?;
    let (hash, said) = commit(&store, &thread_id, &message, paths.as_deref())?;
    tell(&app, &work);
    Ok(serde_json::json!({ "hash": hash, "said": said }))
}

#[tauri::command(async)]
pub fn git_push(app: AppHandle, store: State<'_, Store>, thread_id: String) -> Result<String> {
    let work = work_of(&store, &thread_id)?;
    let said = push(&store, &thread_id)?;
    tell(&app, &work);
    Ok(said)
}

#[tauri::command(async)]
pub fn git_pull(app: AppHandle, store: State<'_, Store>, thread_id: String) -> Result<String> {
    let work = work_of(&store, &thread_id)?;
    let said = pull(&store, &thread_id)?;
    tell(&app, &work);
    Ok(said)
}

#[tauri::command(async)]
pub fn git_create_pull_request(
    app: AppHandle,
    store: State<'_, Store>,
    thread_id: String,
    title: String,
    body: String,
    base: Option<String>,
    draft: bool,
) -> Result<pulls::PullRequest> {
    let work = work_of(&store, &thread_id)?;
    let pr = pulls::create(&work.folder, &title, &body, base.as_deref(), draft)?;
    tell(&app, &work);
    Ok(pr)
}

// Used by rewind in a later package.
#[allow(dead_code)]
pub fn restore_run(store: &Store, thread_id: &str, run_id: &str) -> Result<()> {
    let work = work_of(store, thread_id)?;
    checkpoint::restore(&work.folder, run_id)?;
    checkpoint::mark_idle(&work.folder, run_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use std::fs;

    fn setup() -> (tempfile::TempDir, Store, String, String, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap().join("app");
        fs::create_dir(&root).unwrap();
        git::git(&root, &["init", "-q", "-b", "main"]).unwrap();
        git::git(&root, &["config", "user.name", "Test"]).unwrap();
        git::git(&root, &["config", "user.email", "test@example.invalid"]).unwrap();
        fs::write(root.join("a.txt"), "one\n").unwrap();
        git::git(&root, &["add", "."]).unwrap();
        git::git(&root, &["commit", "-qm", "first"]).unwrap();
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES ('w1', 'App', ?1, 1, 1, 1)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO threads (id, workspace_id, title, created_at, updated_at)
                 VALUES ('t1', 'w1', 'Work', 1, 1)",
                [],
            )
            .unwrap();
        (dir, store, "w1".into(), "t1".into(), root)
    }

    #[test]
    fn reports_uncommitted_work() {
        let (_d, store, _w, thread, root) = setup();
        fs::write(root.join("a.txt"), "two\n").unwrap();
        fs::write(root.join("b.txt"), "new\n").unwrap();
        let s = state(&store, &thread).unwrap();
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert!(s.files >= 2);
        let (_files, diff, _) = diff(&store, &thread, DiffSource::Uncommitted, false).unwrap();
        assert!(diff.contains("+two"));
        assert!(diff.contains("+new"));
    }

    #[test]
    fn commits_with_the_persons_git() {
        let (_d, store, _w, thread, root) = setup();
        fs::write(root.join("a.txt"), "two\n").unwrap();
        let (hash, _) = commit(&store, &thread, "Change a", None).unwrap();
        assert_eq!(hash.len(), 40);
        assert!(git::status(&root).unwrap().files.is_empty());
    }

    #[test]
    fn refuses_an_untrusted_project() {
        let (_d, store, _w, thread, _root) = setup();
        store
            .conn()
            .execute("UPDATE workspaces SET trusted = 0 WHERE id = 'w1'", [])
            .unwrap();
        assert!(state(&store, &thread).is_err());
        assert!(commit(&store, &thread, "Nope", None).is_err());
    }

    #[test]
    fn pull_refuses_when_a_merge_would_be_needed() {
        let (_d, store, _w, thread, _root) = setup();
        // No remote: pull fails and says so, without merging.
        assert!(pull(&store, &thread).is_err());
    }
}
