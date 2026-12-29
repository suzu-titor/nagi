//! The list of all conversations: what the person has marked, snoozed, ordered,
//! and how projects look or are added in it.
use super::{
    groups::{self, ThreadGroup},
    protocol::Provider,
    schedule::{Agents, Permission},
    threads::{self, ThreadSummary},
};
use crate::{
    error::{AppError, Result},
    git,
    store::{now_ms, Store},
    workspace::{self, Workspace},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::State;

const DAY: i64 = 24 * 60 * 60 * 1000;
/// The interface makes a picture small before it sends it.
const MAX_LOGO: usize = 256 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_PROJECT_NAME: usize = 80;
const MAX_MODEL_NAME: usize = 120;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLook {
    pub workspace_id: String,
    pub branch: Option<String>,
    /// A `data:` address, so that no page can ever ask for the file.
    pub logo: Option<String>,
    /// Optional icon name (`icon:folder`) or emoji (`emoji:🧭`) when no picture is set.
    pub icon: Option<String>,
    pub folded: bool,
    pub default_place: Option<String>,
    pub default_provider: Option<String>,
    pub default_model: Option<String>,
    pub default_permission: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rail {
    pub projects: Vec<ProjectLook>,
    pub threads: Vec<ThreadSummary>,
    pub groups: Vec<ThreadGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubRepo {
    pub name_with_owner: String,
    pub url: String,
    pub description: Option<String>,
    pub is_private: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mark {
    Pin,
    Unpin,
    /// The person is done with it for now.
    Settle,
    /// Out of the list. Search and the archive still find it.
    Archive,
    /// Back from either of the two.
    Restore,
    Seen,
    Unread,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinMove {
    pub thread_id: String,
    pub pinned: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDefaults {
    pub default_place: Option<String>,
    pub default_provider: Option<String>,
    pub default_model: Option<String>,
    pub default_permission: Option<String>,
}

fn logo_file(store: &Store, workspace_id: &str) -> PathBuf {
    store.1.join("logos").join(format!("{workspace_id}.png"))
}

/// Wakes snoozed conversations whose time has arrived, including after a restart.
pub(crate) fn wake_due(conn: &Connection) -> Result<usize> {
    let now = now_ms();
    let changed = conn.execute(
        "UPDATE threads
         SET woke_at = snoozed_until,
             updated_at = max(updated_at, snoozed_until),
             snoozed_until = NULL
         WHERE snoozed_until IS NOT NULL AND snoozed_until > 0 AND snoozed_until <= ?1",
        params![now],
    )?;
    Ok(changed)
}

pub fn load(store: &Store, agents: &Agents) -> Result<Rail> {
    {
        let conn = store.conn();
        wake_due(&conn)?;
    }
    settle_quiet_ones(store, agents.choices().settle_after_days)?;
    type Row = (
        String,
        String,
        bool,
        Option<String>,
        bool,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let (rows, threads, groups) = {
        let conn = store.conn();
        let rows: Vec<Row> = conn
            .prepare(
                "SELECT w.id, w.path, COALESCE(l.logo, 0), l.icon, COALESCE(l.folded, 0),
                        l.default_place, l.default_provider, l.default_model, l.default_permission
                 FROM workspaces w LEFT JOIN project_looks l ON l.workspace_id = w.id
                 WHERE w.path IS NOT NULL ORDER BY w.last_opened_at DESC",
            )?
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        (
            rows,
            threads::summaries(&conn, agents, None)?,
            groups::list(&conn)?,
        )
    };
    let projects = rows
        .into_iter()
        .map(
            |(
                id,
                path,
                logo,
                icon,
                folded,
                default_place,
                default_provider,
                default_model,
                default_permission,
            )| ProjectLook {
                branch: git::branch_name(Path::new(&path)),
                // Without its file a project shows its letters again.
                logo: logo
                    .then(|| fs::read(logo_file(store, &id)).ok())
                    .flatten()
                    .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(png))),
                icon,
                workspace_id: id,
                folded,
                default_place,
                default_provider,
                default_model,
                default_permission,
            },
        )
        .collect();
    Ok(Rail {
        projects,
        threads,
        groups,
    })
}

/// Settles what had no activity for this many days. Never what is pinned, snoozed,
/// opted out of automatic settling, new to the person, still working or waiting for a decision.
fn settle_quiet_ones(store: &Store, days: i64) -> Result<()> {
    if days < 1 {
        return Ok(());
    }
    let now = now_ms();
    store.conn().execute(
        "UPDATE threads SET settled_at = ?1
         WHERE parent_thread_id IS NULL AND settled_at IS NULL AND archived_at IS NULL
           AND pinned_at IS NULL AND snoozed_until IS NULL AND auto_settle = 1
           AND max(updated_at, COALESCE(restored_at, 0)) < ?2
           AND EXISTS (SELECT 1 FROM agent_runs r WHERE r.thread_id = threads.id)
           AND NOT EXISTS (
             SELECT 1 FROM agent_runs r JOIN threads f ON f.id = r.thread_id
             WHERE (f.id = threads.id OR f.parent_thread_id = threads.id)
               AND (r.review = 'open' OR r.ended_at IS NULL OR r.ended_at >= ?2
                 OR (f.id = threads.id AND r.ended_at > threads.seen_at)))",
        params![now, now - days * DAY],
    )?;
    Ok(())
}

pub fn mark(store: &Store, agents: &Agents, thread_id: &str, mark: Mark) -> Result<String> {
    let conn = store.conn();
    let thread = threads::find(&conn, thread_id)?;
    if thread.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation. Mark that one instead.".into(),
        ));
    }
    if matches!(mark, Mark::Settle | Mark::Archive) {
        threads::require_quiet(&conn, agents, thread_id)?;
        if threads::has_open_review(&conn, thread_id)? {
            return Err(AppError::Invalid(
                "Accept or discard the open changes in this conversation first.".into(),
            ));
        }
    }
    let change = match mark {
        Mark::Pin => "pinned_at = ?2, settled_at = NULL, archived_at = NULL, snoozed_until = NULL",
        Mark::Unpin => "pinned_at = NULL, restored_at = ?2",
        Mark::Settle => {
            "settled_at = ?2, archived_at = NULL, pinned_at = NULL, snoozed_until = NULL, woke_at = NULL, seen_at = ?2"
        }
        Mark::Archive => {
            "archived_at = ?2, pinned_at = NULL, snoozed_until = NULL, woke_at = NULL, seen_at = ?2"
        }
        Mark::Restore => {
            "settled_at = NULL, archived_at = NULL, snoozed_until = NULL, woke_at = NULL, restored_at = ?2"
        }
        Mark::Seen => "seen_at = ?2",
        // The time is bound either way.
        Mark::Unread => "seen_at = 0 * ?2",
    };
    conn.execute(
        &format!("UPDATE threads SET {change} WHERE id = ?1"),
        params![thread_id, now_ms()],
    )?;
    Ok(thread.workspace_id)
}

/// Snoozes a conversation until `until` (epoch ms, or `-1` for indefinitely),
/// or wakes it when `until` is `None`.
pub fn snooze(
    store: &Store,
    agents: &Agents,
    thread_id: &str,
    until: Option<i64>,
) -> Result<String> {
    let conn = store.conn();
    let thread = threads::find(&conn, thread_id)?;
    if thread.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation. Snooze that one instead.".into(),
        ));
    }
    let now = now_ms();
    match until {
        Some(ts) => {
            threads::require_quiet(&conn, agents, thread_id)?;
            if threads::has_open_review(&conn, thread_id)? {
                return Err(AppError::Invalid(
                    "Accept or discard the open changes in this conversation first.".into(),
                ));
            }
            if ts != -1 && ts <= now {
                return Err(AppError::Invalid("Choose a time in the future.".into()));
            }
            conn.execute(
                "UPDATE threads
                 SET snoozed_until = ?2, woke_at = NULL, settled_at = NULL,
                     archived_at = NULL, pinned_at = NULL
                 WHERE id = ?1",
                params![thread_id, ts],
            )?;
        }
        None => {
            conn.execute(
                "UPDATE threads SET snoozed_until = NULL, woke_at = NULL, restored_at = ?2
                 WHERE id = ?1",
                params![thread_id, now],
            )?;
        }
    }
    Ok(thread.workspace_id)
}

/// Saves a manual order for a section's conversations and optionally pins or unpins one.
pub fn reorder(
    store: &Store,
    thread_ids: &[String],
    pin: Option<&PinMove>,
) -> Result<Vec<(String, String)>> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    if let Some(p) = pin {
        let thread = threads::find(&tx, &p.thread_id)?;
        if thread.parent_thread_id.is_some() {
            return Err(AppError::Invalid(
                "A helper belongs to its conversation.".into(),
            ));
        }
        if p.pinned {
            tx.execute(
                "UPDATE threads
                 SET pinned_at = COALESCE(pinned_at, ?2), settled_at = NULL,
                     archived_at = NULL, snoozed_until = NULL
                 WHERE id = ?1",
                params![p.thread_id, now],
            )?;
        } else {
            tx.execute(
                "UPDATE threads SET pinned_at = NULL, restored_at = ?2 WHERE id = ?1",
                params![p.thread_id, now],
            )?;
        }
    }
    let mut touched = Vec::new();
    for (index, id) in thread_ids.iter().enumerate() {
        let order = (index as f64) * 100.0;
        let ws: Option<String> = tx
            .query_row(
                "UPDATE threads SET sort_order = ?2 WHERE id = ?1 AND parent_thread_id IS NULL
                 RETURNING workspace_id",
                params![id, order],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(workspace_id) = ws {
            touched.push((workspace_id, id.clone()));
        }
    }
    tx.commit()?;
    Ok(touched)
}

/// Turns automatic settling on or off for one conversation.
pub fn set_auto_settle(store: &Store, thread_id: &str, enabled: bool) -> Result<String> {
    let conn = store.conn();
    let thread = threads::find(&conn, thread_id)?;
    if thread.parent_thread_id.is_some() {
        return Err(AppError::Invalid(
            "A helper belongs to its conversation.".into(),
        ));
    }
    conn.execute(
        "UPDATE threads SET auto_settle = ?2 WHERE id = ?1",
        params![thread_id, i64::from(enabled)],
    )?;
    Ok(thread.workspace_id)
}

fn ensure_project(conn: &Connection, workspace_id: &str) -> Result<()> {
    let there = conn
        .query_row(
            "SELECT 1 FROM workspaces WHERE id = ?1 AND path IS NOT NULL",
            [workspace_id],
            |_| Ok(()),
        )
        .optional()?;
    there.ok_or_else(|| AppError::NotFound("That project no longer exists.".into()))
}

fn look(store: &Store, workspace_id: &str, column: &str, value: bool) -> Result<()> {
    let conn = store.conn();
    ensure_project(&conn, workspace_id)?;
    conn.execute(
        &format!(
            "INSERT INTO project_looks (workspace_id, {column}) VALUES (?1, ?2)
             ON CONFLICT (workspace_id) DO UPDATE SET {column} = ?2"
        ),
        params![workspace_id, value],
    )?;
    Ok(())
}

/// Keeps per-project defaults for work place, provider, model, and permission.
pub fn set_project_settings(
    store: &Store,
    workspace_id: &str,
    defaults: &ProjectDefaults,
) -> Result<()> {
    if let Some(place) = defaults.default_place.as_deref() {
        if !matches!(place, "project" | "worktree" | "copy") {
            return Err(AppError::Invalid("Choose a valid work place.".into()));
        }
    }
    if let Some(provider) = defaults.default_provider.as_deref() {
        if Provider::from_id(provider).is_none() {
            return Err(AppError::Invalid("Unknown agent.".into()));
        }
    }
    if let Some(perm) = defaults.default_permission.as_deref() {
        if Permission::from_id(perm).is_none() {
            return Err(AppError::Invalid("Unknown permission level.".into()));
        }
    }
    let model = defaults
        .default_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(MAX_MODEL_NAME).collect::<String>());
    let conn = store.conn();
    ensure_project(&conn, workspace_id)?;
    conn.execute(
        "INSERT INTO project_looks
         (workspace_id, default_place, default_provider, default_model, default_permission)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (workspace_id) DO UPDATE SET
           default_place = excluded.default_place,
           default_provider = excluded.default_provider,
           default_model = excluded.default_model,
           default_permission = excluded.default_permission",
        params![
            workspace_id,
            defaults.default_place,
            defaults.default_provider,
            model,
            defaults.default_permission,
        ],
    )?;
    Ok(())
}

/// Keeps a picture, or goes back to the letters without one.
pub fn set_logo(store: &Store, workspace_id: &str, png: Option<&str>) -> Result<()> {
    let Some(png) = png else {
        look(store, workspace_id, "logo", false)?;
        remove_logo(store, workspace_id);
        return Ok(());
    };
    let unusable = || AppError::Invalid("Choose another picture. This one can't be used.".into());
    if png.len() > MAX_LOGO * 4 / 3 + 4 {
        return Err(unusable());
    }
    let bytes = STANDARD.decode(png).map_err(|_| unusable())?;
    if !bytes.starts_with(PNG) {
        return Err(unusable());
    }
    // This also checks the id, which becomes the name of a file.
    look(store, workspace_id, "logo", false)?;
    let file = logo_file(store, workspace_id);
    fs::create_dir_all(store.1.join("logos"))?;
    fs::write(file, bytes)?;
    look(store, workspace_id, "logo", true)
}

pub fn remove_logo(store: &Store, workspace_id: &str) {
    let _ = fs::remove_file(logo_file(store, workspace_id));
}

/// Saves an icon (`icon:name`) or emoji (`emoji:...`) for a project, or clears it back to letters.
pub fn set_icon(store: &Store, workspace_id: &str, icon: Option<&str>) -> Result<()> {
    let clean = icon
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(32).collect::<String>());
    let conn = store.conn();
    ensure_project(&conn, workspace_id)?;
    conn.execute(
        "INSERT INTO project_looks (workspace_id, icon) VALUES (?1, ?2)
         ON CONFLICT (workspace_id) DO UPDATE SET icon = ?2",
        params![workspace_id, clean],
    )?;
    Ok(())
}

fn validate_folder_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > MAX_PROJECT_NAME {
        return Err(AppError::Invalid(
            "Enter a project name under 80 characters.".into(),
        ));
    }
    if name == "."
        || name == ".."
        || name.starts_with('.')
        || name.ends_with('.')
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
    {
        return Err(AppError::Invalid(
            "Use a plain folder name without slashes or special characters.".into(),
        ));
    }
    Ok(name.into())
}

fn safe_git() -> Command {
    let mut c = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().starts_with("GIT_") {
            c.env_remove(k);
        }
    }
    c.env("GIT_TERMINAL_PROMPT", "0");
    c
}

/// Validates that a clone address uses only https or ssh and carries no flags or shell tricks.
pub fn validate_clone_url(raw: &str) -> Result<String> {
    let url = raw.trim();
    if url.is_empty()
        || url.len() > 2048
        || url.starts_with('-')
        || url.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(AppError::Invalid(
            "Enter an HTTPS or SSH Git address.".into(),
        ));
    }
    if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("ssh://"))
    {
        let Some((authority, path)) = rest.split_once('/') else {
            return Err(AppError::Invalid(
                "Enter the full repository address, including the repository path.".into(),
            ));
        };
        let host = authority.rsplit('@').next().unwrap_or("");
        if host.is_empty() || path.trim_matches('/').is_empty() {
            return Err(AppError::Invalid(
                "Enter the full repository address, including the repository path.".into(),
            ));
        }
        return Ok(url.into());
    }
    // SCP-style SSH: user@host:owner/repo(.git)
    if let Some((left, path)) = url.split_once(':') {
        if let Some((user, host)) = left.split_once('@') {
            let valid_user = !user.is_empty()
                && user
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
            let valid_host = !host.is_empty()
                && !host.starts_with('-')
                && host
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'));
            if valid_user
                && valid_host
                && !path.trim_matches('/').is_empty()
                && !path.starts_with('/')
            {
                return Ok(url.into());
            }
        }
    }
    // GitHub shorthand: owner/repo -> https://github.com/owner/repo.git
    if !url.contains(':') {
        if let Some((owner, repo)) = url.split_once('/') {
            let clean_part = |s: &str| {
                !s.is_empty()
                    && !s.starts_with('.')
                    && !s.starts_with('-')
                    && s != "."
                    && s != ".."
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            };
            let repo_stem = repo.strip_suffix(".git").unwrap_or(repo);
            if !repo.contains('/') && clean_part(owner) && clean_part(repo_stem) {
                return Ok(format!("https://github.com/{owner}/{repo_stem}.git"));
            }
        }
    }
    Err(AppError::Invalid(
        "Only HTTPS and SSH Git addresses are allowed.".into(),
    ))
}

fn repo_folder_from_url(url: &str) -> Option<String> {
    let trimmed = url.trim_end_matches('/');
    let last = trimmed.rsplit(['/', ':']).next()?;
    let stem = last.strip_suffix(".git").unwrap_or(last);
    validate_folder_name(stem).ok()
}

/// Creates a new project folder with `git init`, a README, and an initial commit.
pub fn create_project(store: &Store, parent_path: &str, name: &str) -> Result<Workspace> {
    let name = validate_folder_name(name)?;
    let parent = crate::files::plain(&fs::canonicalize(Path::new(parent_path))?);
    if !parent.is_dir() {
        return Err(AppError::Invalid(
            "Choose an existing parent folder.".into(),
        ));
    }
    let dir = parent.join(&name);
    if dir.exists() {
        return Err(AppError::Invalid(
            "A folder with that name already exists there.".into(),
        ));
    }
    fs::create_dir(&dir)?;
    let init = (|| -> Result<()> {
        fs::write(dir.join("README.md"), format!("# {name}\n"))?;
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["add", "README.md"],
            &[
                "-c",
                "user.name=Nagi",
                "-c",
                "user.email=nagi@local.invalid",
                "commit",
                "--no-gpg-sign",
                "-qm",
                "Initial commit",
            ],
        ] {
            let out = safe_git()
                .current_dir(&dir)
                .args(["-c", "core.hooksPath=/dev/null"])
                .args(args)
                .output()?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(AppError::Unavailable(if err.is_empty() {
                    "Git could not initialize the project.".into()
                } else {
                    err
                }));
            }
        }
        Ok(())
    })();
    if let Err(e) = init {
        let _ = fs::remove_dir_all(&dir);
        return Err(e);
    }
    workspace::open(store, &dir, false)
}

/// A project for something that is about to be built, so that nobody has to make a folder first.
/// It gets a free name in Nagi's own folder. Nothing but a README is in it, so it is trusted.
pub fn new_project(store: &Store, base: &Path, name: &str) -> Result<Workspace> {
    let clean: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .take(60)
        .collect();
    let words = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let words = words.trim_matches(['.', ' ']);
    // Windows keeps these names for devices, whatever follows the first dot.
    let stem = words.split('.').next().unwrap_or("").trim().to_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    let name = match words {
        "" => "New project".to_string(),
        w if device => format!("{w} project"),
        w => w.to_string(),
    };
    fs::create_dir_all(base)?;
    let mut dir = base.join(&name);
    let mut n = 2;
    while let Err(e) = fs::create_dir(&dir) {
        if e.kind() != std::io::ErrorKind::AlreadyExists || n > 999 {
            return Err(e.into());
        }
        dir = base.join(format!("{name} {n}"));
        n += 1;
    }
    let title = dir.file_name().unwrap_or_default().to_string_lossy();
    fs::write(dir.join("README.md"), format!("# {title}\n"))?;
    // With Git its changes can be told apart. Without Git it can be built in all the same.
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["add", "README.md"],
        &[
            "-c",
            "user.name=Nagi",
            "-c",
            "user.email=nagi@local.invalid",
            "commit",
            "--no-gpg-sign",
            "-qm",
            "Initial commit",
        ],
    ] {
        let done = safe_git()
            .current_dir(&dir)
            .args(["-c", "core.hooksPath=/dev/null"])
            .args(args)
            .output();
        if !done.is_ok_and(|o| o.status.success()) {
            break;
        }
    }
    workspace::open(store, &dir, true)
}

/// Where those projects are: a folder that is easy to find, or beside the data of a test.
fn own_folder(store: &Store) -> Result<PathBuf> {
    if std::env::var_os("NAGI_DATA_DIR").is_some() {
        return Ok(store.1.join("projects"));
    }
    std::env::home_dir()
        .map(|home| home.join("Nagi"))
        .ok_or_else(|| AppError::Unavailable("Nagi could not find your home folder.".into()))
}

/// Clones an HTTPS or SSH Git repository into `parent_path` without running hooks or trusting it.
pub fn clone_project(
    store: &Store,
    url: &str,
    parent_path: &str,
    name: Option<&str>,
) -> Result<Workspace> {
    let url = validate_clone_url(url)?;
    let folder = match name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => validate_folder_name(n)?,
        None => repo_folder_from_url(&url)
            .ok_or_else(|| AppError::Invalid("Enter a folder name for this repository.".into()))?,
    };
    let parent = crate::files::plain(&fs::canonicalize(Path::new(parent_path))?);
    if !parent.is_dir() {
        return Err(AppError::Invalid(
            "Choose an existing parent folder.".into(),
        ));
    }
    let target = parent.join(&folder);
    if target.exists() {
        return Err(AppError::Invalid(
            "A folder with that name already exists there.".into(),
        ));
    }
    let out = safe_git()
        .current_dir(&parent)
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.symlinks=false",
            "clone",
            "--",
            &url,
            &folder,
        ])
        .output()?;
    if !out.status.success() {
        let _ = fs::remove_dir_all(&target);
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::Unavailable(if err.is_empty() {
            "Git could not clone that repository.".into()
        } else {
            err
        }));
    }
    workspace::open(store, &target, false)
}

#[tauri::command(async)]
pub fn rail_load(store: State<'_, Store>, agents: State<'_, Agents>) -> Result<Rail> {
    load(&store, &agents)
}

#[tauri::command(async)]
pub fn thread_mark(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    mark: Mark,
) -> Result<()> {
    let workspace_id = self::mark(&store, &agents, &thread_id, mark)?;
    agents.changed(&workspace_id, &thread_id);
    Ok(())
}

#[tauri::command(async)]
pub fn thread_snooze(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    until: Option<i64>,
) -> Result<()> {
    let workspace_id = snooze(&store, &agents, &thread_id, until)?;
    agents.changed(&workspace_id, &thread_id);
    Ok(())
}

#[tauri::command(async)]
pub fn thread_reorder(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_ids: Vec<String>,
    pin: Option<PinMove>,
) -> Result<()> {
    for (workspace_id, thread_id) in reorder(&store, &thread_ids, pin.as_ref())? {
        agents.changed(&workspace_id, &thread_id);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn thread_set_auto_settle(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    enabled: bool,
) -> Result<()> {
    let workspace_id = set_auto_settle(&store, &thread_id, enabled)?;
    agents.changed(&workspace_id, &thread_id);
    Ok(())
}

#[tauri::command(async)]
pub fn project_fold(store: State<'_, Store>, workspace_id: String, folded: bool) -> Result<()> {
    look(&store, &workspace_id, "folded", folded)
}

#[tauri::command(async)]
pub fn project_set_logo(
    store: State<'_, Store>,
    workspace_id: String,
    png: Option<String>,
) -> Result<()> {
    set_logo(&store, &workspace_id, png.as_deref())
}

#[tauri::command(async)]
pub fn project_set_settings(
    store: State<'_, Store>,
    workspace_id: String,
    defaults: ProjectDefaults,
) -> Result<()> {
    set_project_settings(&store, &workspace_id, &defaults)
}

#[tauri::command(async)]
pub fn project_create(
    store: State<'_, Store>,
    parent_path: String,
    name: String,
) -> Result<Workspace> {
    create_project(&store, &parent_path, &name)
}

#[tauri::command(async)]
pub fn project_new(store: State<'_, Store>, name: String) -> Result<Workspace> {
    new_project(&store, &own_folder(&store)?, &name)
}

#[tauri::command(async)]
pub fn project_set_icon(
    store: State<'_, Store>,
    workspace_id: String,
    icon: Option<String>,
) -> Result<()> {
    set_icon(&store, &workspace_id, icon.as_deref())
}

/// Lists the signed-in user's GitHub repositories via `gh`, when `gh` is installed and signed in.
pub fn list_github_repos(query: Option<&str>) -> Result<Vec<GithubRepo>> {
    let mut cmd = Command::new("gh");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.env("GH_PROMPT_DISABLED", "1");
    cmd.args([
        "repo",
        "list",
        "--limit",
        "25",
        "--json",
        "nameWithOwner,url,description,isPrivate",
    ]);
    let out = cmd.output().map_err(|_| {
        AppError::Unavailable("GitHub CLI (gh) is not installed on this computer.".into())
    })?;
    if !out.status.success() {
        return Err(AppError::Unavailable(
            "Sign in with GitHub CLI (gh auth login) to browse your repositories, or paste a Git URL.".into(),
        ));
    }
    let mut repos: Vec<GithubRepo> = serde_json::from_slice(&out.stdout).map_err(|_| {
        AppError::Unavailable("Could not read repositories from GitHub CLI.".into())
    })?;
    if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = q.to_lowercase();
        repos.retain(|r| {
            r.name_with_owner.to_lowercase().contains(&lower)
                || r.description
                    .as_deref()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&lower)
        });
    }
    Ok(repos)
}

#[tauri::command(async)]
pub fn github_repos(query: Option<String>) -> Result<Vec<GithubRepo>> {
    list_github_repos(query.as_deref())
}

#[tauri::command(async)]
pub fn project_clone(
    store: State<'_, Store>,
    url: String,
    parent_path: String,
    name: Option<String>,
) -> Result<Workspace> {
    clone_project(&store, &url, &parent_path, name.as_deref())
}
