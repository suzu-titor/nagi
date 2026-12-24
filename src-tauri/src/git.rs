//! Git status, diffs, and the disposable worktrees that agent edits land in.
//!
//! A repository's own config can name programs to run (filters, hooks, diff
//! drivers), so even reading status requires the project to be trusted.
use crate::{
    error::{AppError, Result},
    files::{plain, project_root, require_trusted, resolve},
    store::Store,
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::{Arc, LazyLock, Mutex},
};
use tauri::State;

const MAX_DIFF: usize = 2 * 1024 * 1024;

static SANDBOX_LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn sandbox_lock(root: &Path) -> Arc<Mutex<()>> {
    let key = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut map = SANDBOX_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    map.entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub repository: bool,
    pub branch: Option<String>,
    pub files: Vec<GitFile>,
}

fn command(dir: &Path) -> Command {
    let mut c = Command::new("git");
    c.current_dir(plain(dir))
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.quotePath=false",
            // The agent's copy sits deep in the profile folder.
            "-c",
            "core.longPaths=true",
        ])
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C");
    for inherited in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
        c.env_remove(inherited);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn missing(e: std::io::Error) -> AppError {
    if e.kind() == std::io::ErrorKind::NotFound {
        AppError::Unavailable("Git is not installed.".into())
    } else {
        e.into()
    }
}

fn checked(out: Output) -> Result<Vec<u8>> {
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(AppError::Internal(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ))
    }
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>> {
    checked(command(dir).args(args).output().map_err(missing)?)
}

fn git_line(dir: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8_lossy(&git(dir, args)?).trim().to_string())
}

fn parse_status(raw: &[u8]) -> Vec<GitFile> {
    let text = String::from_utf8_lossy(raw);
    let mut parts = text.split('\0').filter(|p| p.len() > 3);
    let mut files = Vec::new();
    while let Some(entry) = parts.next() {
        let (status, path) = (&entry[..2], &entry[3..]);
        if status.contains(['R', 'C']) {
            parts.next(); // the old name
        }
        files.push(GitFile {
            path: path.into(),
            status: status.into(),
        });
    }
    files
}

pub fn status(root: &Path) -> Result<GitStatus> {
    let inside = command(root)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .map_err(missing)?;
    if !inside.status.success() {
        return Ok(GitStatus {
            repository: false,
            branch: None,
            files: vec![],
        });
    }
    let raw = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--",
            ".",
        ],
    )?;
    let branch = git_line(root, &["branch", "--show-current"])?;
    Ok(GitStatus {
        repository: true,
        branch: (!branch.is_empty()).then_some(branch),
        files: parse_status(&raw),
    })
}

fn clip(raw: Vec<u8>) -> String {
    let mut text = String::from_utf8_lossy(&raw).into_owned();
    if text.len() > MAX_DIFF {
        let end = (0..=MAX_DIFF).rev().find(|i| text.is_char_boundary(*i));
        text.truncate(end.unwrap_or(0));
        text.push_str("\n[The rest of this diff is too large to show.]\n");
    }
    text
}

pub fn diff(root: &Path, path: Option<&str>) -> Result<String> {
    let has_head = git(root, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok();
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-color"];
    if has_head {
        args.push("HEAD");
    }
    args.push("--");
    if let Some(p) = path {
        resolve(root, p)?;
        let tracked = git(
            root,
            &[
                "--literal-pathspecs",
                "ls-files",
                "--error-unmatch",
                "--",
                p,
            ],
        );
        if tracked.is_err() {
            // An untracked file has no diff of its own; compare with nothing.
            // A bare "-" is read by git diff --no-index as stdin, not a file.
            let target = if p == "-" { "./-" } else { p };
            let out = command(root)
                .args([
                    "diff",
                    "--no-index",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--",
                ])
                .args(["/dev/null", target])
                .output()
                .map_err(missing)?;
            return match out.status.code() {
                Some(0 | 1) => Ok(clip(out.stdout)),
                _ => checked(out).map(clip),
            };
        }
        args.insert(0, "--literal-pathspecs");
        args.push(p);
    } else {
        args.push(".");
    }
    Ok(clip(git(root, &args)?))
}

/// A private copy of the project for one agent run.
#[derive(Debug, Clone)]
pub struct Sandbox {
    pub root: std::path::PathBuf,
    pub base: String,
}

const MAX_NEW_FILES: usize = 2_000;
const MAX_NEW_FILE: u64 = 5 * 1024 * 1024;

/// Names that usually hold a password or a key.
fn looks_secret(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    let (stem, extension) = name.rsplit_once('.').unwrap_or((&name, ""));
    let example = ["example", "sample", "template"].contains(&extension);
    if (name == ".env" || name.starts_with(".env.") || extension == "env") && !example {
        return true;
    }
    if ["pem", "key", "pfx", "p12", "kdbx", "ppk", "jks", "keystore"].contains(&extension) {
        return true;
    }
    // Data files only, so source such as `secrets.ts` still reaches the agent.
    let data = ["", "json", "yml", "yaml", "toml", "ini", "txt", "xml"].contains(&extension);
    let named = ["secret", "secrets", "credential", "credentials"].contains(&stem)
        || ["service-account", "service_account", "client_secret"]
            .iter()
            .any(|start| stem.starts_with(start));
    (data && named)
        || [
            "id_rsa",
            "id_dsa",
            "id_ecdsa",
            "id_ed25519",
            ".npmrc",
            ".netrc",
            "_netrc",
            ".pypirc",
            ".pgpass",
            ".git-credentials",
            "kubeconfig",
        ]
        .contains(&name.as_str())
}

/// Files Git neither tracks nor ignores yet. Leaves out likely secrets, large
/// files, files another program has locked, and anything reached through a link
/// that leaves the project.
fn new_files(root: &Path) -> Result<Vec<String>> {
    let raw = git(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let text = String::from_utf8_lossy(&raw);
    let listed: Vec<&str> = text.split('\0').filter(|p| !p.is_empty()).collect();
    if listed.len() > MAX_NEW_FILES {
        return Err(AppError::Unavailable(format!(
            "This project has {} files that Git neither tracks nor ignores. Add generated folders to .gitignore, then try again.",
            listed.len()
        )));
    }
    Ok(listed
        .into_iter()
        .filter(|p| !p.ends_with('/') && !looks_secret(p) && resolve(root, p).is_ok())
        .filter(|p| {
            let path = root.join(p);
            std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_NEW_FILE)
                && std::fs::File::open(&path).is_ok()
        })
        .map(Into::into)
        .collect())
}

/// Saves the project as it is now in a commit that no branch points to. Works
/// in a copy of the index, so the user's own staging never changes, and it also
/// works in the middle of a merge.
fn snapshot(root: &Path, head: &str, index: &Path) -> Result<String> {
    // `files::resolve` inside `new_files` requires a canonical root on Windows.
    let canonical = std::fs::canonicalize(root)?;
    let root = canonical.as_path();
    let files = new_files(root)?;
    let run = |args: &[&str], input: &[u8]| -> Result<String> {
        let mut child = command(root)
            .args(["-c", "user.name=nagi"])
            .args(["-c", "user.email=nagi@localhost.invalid"])
            .args(["-c", "commit.gpgSign=false"])
            .args(args)
            .env("GIT_INDEX_FILE", plain(index))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(missing)?;
        // Dropping stdin here closes it. A write error shows up as Git's own.
        let _ = child.stdin.take().map(|mut pipe| pipe.write_all(input));
        let out = checked(child.wait_with_output()?)?;
        Ok(String::from_utf8_lossy(&out).trim().to_string())
    };
    let made = (|| {
        let current = root.join(git_line(root, &["rev-parse", "--git-path", "index"])?);
        if current.exists() {
            std::fs::copy(current, index)?;
        } else {
            run(&["read-tree", head], b"")?;
        }
        run(&["add", "--update"], b"")?;
        if !files.is_empty() {
            run(
                &[
                    "--literal-pathspecs",
                    "add",
                    "--pathspec-from-file=-",
                    "--pathspec-file-nul",
                ],
                files.join("\0").as_bytes(),
            )?;
        }
        let tree = run(&["write-tree"], b"")?;
        if tree == git_line(root, &["rev-parse", &format!("{head}^{{tree}}")])? {
            return Ok(head.into());
        }
        run(&["commit-tree", &tree, "-p", head, "-m", "nagi"], b"")
    })();
    let _ = std::fs::remove_file(index);
    made
}

/// Checks that `root` is the top folder of a Git repository with at least one commit.
pub fn verify_repo(root: &Path) -> Result<String> {
    let head = git_line(root, &["rev-parse", "--verify", "HEAD"]).map_err(|_| {
        AppError::Unavailable("Make a first Git commit so changes can be reviewed.".into())
    })?;
    let top = git_line(root, &["rev-parse", "--show-toplevel"])?;
    if std::fs::canonicalize(top)? != std::fs::canonicalize(root)? {
        return Err(AppError::Unavailable(
            "Open the top folder of this Git repository to use the agent.".into(),
        ));
    }
    Ok(head)
}

/// Creates a detached worktree at `at` starting from an existing commit.
pub fn create_sandbox_from_commit(root: &Path, at: &Path, base: &str) -> Result<Sandbox> {
    let target = plain(at);
    let target = target.to_string_lossy();
    git(
        root,
        &[
            "worktree", "add", "--detach", "--quiet", "--", &target, base,
        ],
    )?;
    Ok(Sandbox {
        root: at.to_path_buf(),
        base: base.into(),
    })
}

/// Creates a detached worktree holding HEAD, uncommitted edits and new files.
/// The user's checkout, index and stash list are left untouched. New files that
/// look like secrets are not copied.
pub fn create_sandbox(root: &Path, at: &Path) -> Result<Sandbox> {
    let head = verify_repo(root)?;
    let base = snapshot(root, &head, &at.with_extension("index"))?;
    create_sandbox_from_commit(root, at, &base)
}

/// Commits a sandbox's current edits on top of its base without moving any
/// branch or touching the project's index. Returns `(commit, diff)`.
pub fn snapshot_sandbox(sandbox: &Sandbox, index: &Path) -> Result<(String, String)> {
    let lock = sandbox_lock(&sandbox.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let root = std::fs::canonicalize(&sandbox.root)?;
    let commit = snapshot(&root, &sandbox.base, index)?;
    if commit == sandbox.base {
        return Ok((commit, String::new()));
    }
    let patch = git(
        &root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            &sandbox.base,
            &commit,
            "--",
        ],
    )?;
    Ok((commit, clip(patch)))
}

/// Lists changed paths in a sandbox WITHOUT writing to its Git index (`index.lock`).
/// Suitable for reading sibling proposals' paths concurrently (`alsoIn`).
pub fn changed_paths_readonly(sandbox: &Sandbox) -> Result<HashSet<String>> {
    let mut paths = HashSet::new();
    let tracked = git(
        &sandbox.root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-renames",
            "--name-only",
            "-z",
            &sandbox.base,
            "--",
        ],
    )?;
    for p in String::from_utf8_lossy(&tracked)
        .split('\0')
        .filter(|s| !s.is_empty())
    {
        paths.insert(p.to_string());
    }
    let untracked = git(
        &sandbox.root,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    for p in String::from_utf8_lossy(&untracked)
        .split('\0')
        .filter(|s| !s.is_empty())
    {
        paths.insert(p.to_string());
    }
    Ok(paths)
}

fn proposal_files_locked(sandbox: &Sandbox) -> Result<Vec<GitFile>> {
    git(&sandbox.root, &["add", "--all", "--intent-to-add"])?;
    let raw = git(
        &sandbox.root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-renames",
            "--name-status",
            "-z",
            &sandbox.base,
            "--",
        ],
    )?;
    let text = String::from_utf8_lossy(&raw);
    let mut parts = text.split('\0').filter(|p| !p.is_empty());
    let mut files = Vec::new();
    while let (Some(status), Some(path)) = (parts.next(), parts.next()) {
        files.push(GitFile {
            path: path.into(),
            status: format!("{status} "),
        });
    }
    Ok(files)
}

/// Changed files in a sandbox, without producing the full diff text.
pub fn proposal_files(sandbox: &Sandbox) -> Result<Vec<GitFile>> {
    let lock = sandbox_lock(&sandbox.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    proposal_files_locked(sandbox)
}

/// Everything the agent changed, including new files.
pub fn proposal(sandbox: &Sandbox) -> Result<(Vec<GitFile>, String)> {
    let lock = sandbox_lock(&sandbox.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let files = proposal_files_locked(sandbox)?;
    let patch = git(
        &sandbox.root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            &sandbox.base,
            "--",
        ],
    )?;
    Ok((files, clip(patch)))
}

fn patch_applies(root: &Path, patch: &[u8]) -> Result<bool> {
    if patch.is_empty() {
        return Ok(true);
    }
    let mut child = command(root)
        .args(["apply", "--check", "--whitespace=nowarn", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(missing)?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(patch)?;
    }
    Ok(child.wait()?.success())
}

fn base_oids(root: &Path, base: &str) -> Result<HashMap<String, String>> {
    let raw = git(root, &["ls-tree", "-r", "-z", base])?;
    let text = String::from_utf8_lossy(&raw);
    let mut map = HashMap::new();
    for entry in text.split('\0').filter(|s| !s.is_empty()) {
        if let Some((meta, path)) = entry.split_once('\t') {
            if let Some(oid) = meta.split_whitespace().nth(2) {
                map.insert(path.to_string(), oid.to_string());
            }
        }
    }
    Ok(map)
}

fn file_changed_on_disk(root: &Path, disk_path: &Path, path: &str, base_oid: Option<&str>) -> bool {
    match base_oid {
        Some(oid) => {
            if !disk_path.is_file() {
                return true;
            }
            let Ok(base_bytes) = git(root, &["cat-file", "blob", oid]) else {
                return true;
            };
            let Ok(disk_bytes) = std::fs::read(disk_path) else {
                return true;
            };
            if disk_bytes == base_bytes {
                return false;
            }
            // Account for repos with line-ending filters without touching the index or objects.
            git_line(root, &["hash-object", "--", path]).ok().as_deref() != Some(oid)
        }
        None => disk_path.exists(),
    }
}

/// Checks per-file fit (`"clean"`, `"changed"`, `"conflict"`) for all proposed
/// paths without modifying the project's working tree, index or stash.
/// Awkward or unresolvable paths report `"conflict"` instead of hiding the proposal.
pub fn check_fits(root: &Path, sandbox: &Sandbox, paths: &[String]) -> Result<Vec<&'static str>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let oids = base_oids(root, &sandbox.base).unwrap_or_default();
    let resolved: Vec<Option<PathBuf>> = paths.iter().map(|p| resolve(root, p).ok()).collect();
    let valid_paths: Vec<&str> = paths
        .iter()
        .zip(resolved.iter())
        .filter_map(|(p, r)| r.as_ref().map(|_| p.as_str()))
        .collect();
    let lock = sandbox_lock(&sandbox.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let batch_clean = if valid_paths.is_empty() {
        false
    } else {
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--binary",
            "--full-index",
            &sandbox.base,
            "--",
        ];
        args.extend(valid_paths.iter().copied());
        git(&sandbox.root, &args)
            .and_then(|patch| patch_applies(root, &patch))
            .unwrap_or(false)
    };
    let mut out = Vec::with_capacity(paths.len());
    for (path, disk) in paths.iter().zip(resolved.iter()) {
        let Some(disk_path) = disk else {
            out.push("conflict");
            continue;
        };
        let fits = if batch_clean {
            true
        } else {
            git(
                &sandbox.root,
                &[
                    "--literal-pathspecs",
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                    "--binary",
                    "--full-index",
                    &sandbox.base,
                    "--",
                    path,
                ],
            )
            .and_then(|patch| patch_applies(root, &patch))
            .unwrap_or(false)
        };
        if !fits {
            out.push("conflict");
        } else if file_changed_on_disk(root, disk_path, path, oids.get(path).map(String::as_str)) {
            out.push("changed");
        } else {
            out.push("clean");
        }
    }
    Ok(out)
}

/// Applies the chosen files to the user's checkout. It is all or nothing: if
/// any part no longer fits, nothing changes and the proposal stays available.
pub fn accept(root: &Path, sandbox: &Sandbox, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Err(AppError::Invalid("Choose at least one file.".into()));
    }
    for p in paths {
        resolve(root, p)?;
    }
    let patch = {
        let lock = sandbox_lock(&sandbox.root);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        git(&sandbox.root, &["add", "--all", "--intent-to-add"])?;
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--binary",
            "--full-index",
            &sandbox.base,
            "--",
        ];
        args.extend(paths.iter().map(String::as_str));
        git(&sandbox.root, &args)?
    };
    if patch.is_empty() {
        return Err(AppError::Invalid("Those files have no changes.".into()));
    }
    let mut child = command(root)
        .args(["apply", "--whitespace=nowarn", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(missing)?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&patch)?;
    }
    let out = child.wait_with_output()?;
    if out.status.success() {
        return Ok(());
    }
    Err(AppError::Invalid(format!(
        "Your files changed in the same place, so nothing was applied. {}",
        String::from_utf8_lossy(&out.stderr).trim()
    )))
}

/// Removes a sandbox. The user's checkout is not touched.
pub fn discard(root: &Path, sandbox: &Sandbox) -> Result<()> {
    let target = plain(&sandbox.root);
    git(
        root,
        &[
            "worktree",
            "remove",
            "--force",
            "--",
            &target.to_string_lossy(),
        ],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn git_status(store: State<'_, Store>, workspace_id: String) -> Result<GitStatus> {
    let root = project_root(&store, &workspace_id)?;
    require_trusted(&store, &workspace_id)?;
    status(&root)
}

#[tauri::command(async)]
pub fn git_diff(
    store: State<'_, Store>,
    workspace_id: String,
    path: Option<String>,
) -> Result<String> {
    let root = project_root(&store, &workspace_id)?;
    require_trusted(&store, &workspace_id)?;
    diff(&root, path.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct Repo {
        _dir: tempfile::TempDir,
        root: PathBuf,
        copy: PathBuf,
    }

    fn repo() -> Repo {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("app")).unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        let root = base.join("app");
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        git(&root, &["config", "user.name", "Test"]).unwrap();
        git(&root, &["config", "user.email", "test@example.invalid"]).unwrap();
        git(&root, &["config", "core.autocrlf", "false"]).unwrap();
        fs::write(root.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        fs::write(root.join("b.txt"), "b\n").unwrap();
        git(&root, &["add", "."]).unwrap();
        git(&root, &["commit", "-qm", "first"]).unwrap();
        Repo {
            copy: base.join("copy"),
            root,
            _dir: dir,
        }
    }

    fn text(p: PathBuf) -> String {
        fs::read_to_string(p).unwrap()
    }

    #[test]
    fn reports_status_and_diffs() {
        let r = repo();
        fs::write(r.root.join("a.txt"), "one\n2\nthree\n").unwrap();
        fs::write(r.root.join("naïve file.txt"), "new\n").unwrap();
        let s = status(&r.root).unwrap();
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!(s.files.len(), 2);
        assert!(diff(&r.root, Some("a.txt")).unwrap().contains("+2"));
        assert!(diff(&r.root, Some("naïve file.txt"))
            .unwrap()
            .contains("+new"));
        assert!(diff(&r.root, Some("../x")).is_err());
    }

    #[test]
    fn diffs_untracked_files_with_dash_names() {
        let r = repo();
        fs::write(r.root.join("-"), "dash-body\n").unwrap();
        fs::write(r.root.join("--flag"), "flag-body\n").unwrap();
        assert!(diff(&r.root, Some("-")).unwrap().contains("+dash-body"));
        assert!(diff(&r.root, Some("--flag"))
            .unwrap()
            .contains("+flag-body"));
    }

    #[test]
    fn a_plain_folder_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!status(dir.path()).unwrap().repository);
    }

    #[test]
    fn accepting_keeps_unrelated_edits() {
        let r = repo();
        fs::write(r.root.join("b.txt"), "my unsaved work\n").unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        assert_eq!(text(s.root.join("b.txt")), "my unsaved work\n");
        fs::write(s.root.join("a.txt"), "one\nTWO\nthree\n").unwrap();
        fs::write(s.root.join("new.txt"), "hello\n").unwrap();
        fs::write(s.root.join("skip.txt"), "no\n").unwrap();
        let (files, patch) = proposal(&s).unwrap();
        assert_eq!(files.len(), 3);
        assert!(patch.contains("+TWO") && patch.contains("+hello"));
        assert!(!patch.contains("unsaved"));

        accept(&r.root, &s, &["a.txt".into(), "new.txt".into()]).unwrap();
        assert_eq!(text(r.root.join("a.txt")), "one\nTWO\nthree\n");
        assert_eq!(text(r.root.join("new.txt")), "hello\n");
        assert_eq!(text(r.root.join("b.txt")), "my unsaved work\n");
        assert!(!r.root.join("skip.txt").exists());
        discard(&r.root, &s).unwrap();
        assert!(!r.copy.exists());
        assert_eq!(git_line(&r.root, &["stash", "list"]).unwrap(), "");
    }

    #[test]
    fn the_copy_has_new_files_but_not_secrets() {
        let r = repo();
        fs::create_dir(r.root.join("src")).unwrap();
        for (name, body) in [
            ("src/naïve new.txt", "draft\n"),
            ("--flag", "dash\n"),
            ("staged.txt", "staged\n"),
            (".env", "TOKEN=x\n"),
            (".env.example", "TOKEN=\n"),
            ("deploy.pem", "x\n"),
            ("credentials.json", "x\n"),
            ("secrets.ts", "export {}\n"),
            (".gitignore", "ignored.txt\n"),
            ("ignored.txt", "x\n"),
        ] {
            fs::write(r.root.join(name), body).unwrap();
        }
        git(&r.root, &["add", "staged.txt"]).unwrap();
        let before = git(&r.root, &["status", "--porcelain", "-z"]).unwrap();

        let s = create_sandbox(&r.root, &r.copy).unwrap();
        for name in [
            "src/naïve new.txt",
            "--flag",
            "staged.txt",
            ".env.example",
            "secrets.ts",
        ] {
            assert!(s.root.join(name).exists(), "{name}");
        }
        for name in [".env", "deploy.pem", "credentials.json", "ignored.txt"] {
            assert!(!s.root.join(name).exists(), "{name}");
        }
        assert!(!r.copy.with_extension("index").exists());
        assert_eq!(
            git(&r.root, &["status", "--porcelain", "-z"]).unwrap(),
            before
        );

        // Files that were already there are not part of what the agent proposes.
        assert!(proposal(&s).unwrap().0.is_empty());
        fs::write(s.root.join("src/naïve new.txt"), "finished\n").unwrap();
        assert_eq!(proposal(&s).unwrap().0.len(), 1);
        accept(&r.root, &s, &["src/naïve new.txt".into()]).unwrap();
        assert_eq!(text(r.root.join("src/naïve new.txt")), "finished\n");
        discard(&r.root, &s).unwrap();
        assert_eq!(text(r.root.join("staged.txt")), "staged\n");
    }

    #[cfg(windows)]
    #[test]
    fn the_copy_leaves_out_linked_folders_and_locked_files() {
        use std::os::windows::fs::OpenOptionsExt;
        let r = repo();
        let outside = r.root.parent().unwrap().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("private.txt"), "private\n").unwrap();
        assert!(Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(plain(&r.root.join("link")))
            .arg(plain(&outside))
            .output()
            .unwrap()
            .status
            .success());
        fs::write(r.root.join("locked.txt"), "busy\n").unwrap();
        fs::write(r.root.join("fine.txt"), "ok\n").unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(r.root.join("locked.txt"))
            .unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        drop(held);
        assert!(s.root.join("fine.txt").exists());
        assert!(!s.root.join("locked.txt").exists());
        assert!(!s.root.join("link").exists());
    }

    #[test]
    fn the_copy_works_mid_merge_and_with_files_marked_for_adding() {
        let r = repo();
        let index = r.root.join(".git/index");
        fs::write(r.root.join("later.txt"), "later\n").unwrap();
        git(&r.root, &["add", "-N", "later.txt"]).unwrap();
        fs::remove_file(r.root.join("b.txt")).unwrap();
        let before = fs::read(&index).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        assert_eq!(text(s.root.join("later.txt")), "later\n");
        assert!(!s.root.join("b.txt").exists());
        assert_eq!(fs::read(&index).unwrap(), before);
        discard(&r.root, &s).unwrap();
        git(&r.root, &["reset", "-q", "--hard"]).unwrap();

        git(&r.root, &["switch", "-qc", "side"]).unwrap();
        fs::write(r.root.join("a.txt"), "side\n").unwrap();
        git(&r.root, &["commit", "-qam", "side"]).unwrap();
        git(&r.root, &["switch", "-q", "main"]).unwrap();
        fs::write(r.root.join("a.txt"), "main\n").unwrap();
        git(&r.root, &["commit", "-qam", "main"]).unwrap();
        assert!(git(&r.root, &["merge", "-q", "side"]).is_err());
        let before = fs::read(&index).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        assert!(text(s.root.join("a.txt")).contains("<<<<<<<"));
        assert_eq!(fs::read(&index).unwrap(), before);
        fs::write(s.root.join("a.txt"), "both\n").unwrap();
        accept(&r.root, &s, &["a.txt".into()]).unwrap();
        assert_eq!(text(r.root.join("a.txt")), "both\n");
    }

    #[test]
    fn a_flood_of_new_files_is_explained() {
        let r = repo();
        fs::create_dir(r.root.join("generated")).unwrap();
        for n in 0..=MAX_NEW_FILES {
            fs::write(r.root.join(format!("generated/{n}")), "").unwrap();
        }
        let e = create_sandbox(&r.root, &r.copy).unwrap_err();
        assert!(e.to_string().contains(".gitignore"));
        assert!(!r.copy.exists());
    }

    #[test]
    fn rejecting_changes_nothing() {
        let r = repo();
        fs::write(r.root.join("b.txt"), "mine\n").unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("a.txt"), "agent\n").unwrap();
        fs::remove_file(s.root.join("b.txt")).unwrap();
        discard(&r.root, &s).unwrap();
        assert_eq!(text(r.root.join("a.txt")), "one\ntwo\nthree\n");
        assert_eq!(text(r.root.join("b.txt")), "mine\n");
    }

    #[test]
    fn a_conflict_applies_nothing() {
        let r = repo();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("a.txt"), "one\nagent\nthree\n").unwrap();
        fs::write(s.root.join("b.txt"), "agent\n").unwrap();
        fs::write(r.root.join("a.txt"), "one\nmine\nthree\n").unwrap();
        assert!(accept(&r.root, &s, &["a.txt".into(), "b.txt".into()]).is_err());
        assert_eq!(text(r.root.join("a.txt")), "one\nmine\nthree\n");
        assert_eq!(text(r.root.join("b.txt")), "b\n");
    }
}
