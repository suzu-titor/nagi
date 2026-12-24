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
    io::Write,
    path::Path,
    process::{Command, Output, Stdio},
};
use tauri::State;

const MAX_DIFF: usize = 2 * 1024 * 1024;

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

/// Creates a detached worktree holding HEAD plus uncommitted edits to tracked
/// files. The user's checkout, index and stash list are left untouched.
/// Untracked files are not copied.
pub fn create_sandbox(root: &Path, at: &Path) -> Result<Sandbox> {
    let head = git_line(root, &["rev-parse", "--verify", "HEAD"]).map_err(|_| {
        AppError::Unavailable("Make a first Git commit so changes can be reviewed.".into())
    })?;
    let top = git_line(root, &["rev-parse", "--show-toplevel"])?;
    if std::fs::canonicalize(top)? != std::fs::canonicalize(root)? {
        return Err(AppError::Unavailable(
            "Open the top folder of this Git repository to use the agent.".into(),
        ));
    }
    let dirty = command(root)
        .args([
            "-c",
            "user.name=nagi",
            "-c",
            "user.email=nagi@localhost.invalid",
        ])
        .args(["stash", "create"])
        .output()
        .map_err(missing)?;
    let dirty = String::from_utf8_lossy(&checked(dirty)?).trim().to_string();
    let base = if dirty.is_empty() { head } else { dirty };
    let target = plain(at);
    let target = target.to_string_lossy();
    git(
        root,
        &[
            "worktree", "add", "--detach", "--quiet", "--", &target, &base,
        ],
    )?;
    Ok(Sandbox {
        root: at.to_path_buf(),
        base,
    })
}

/// Everything the agent changed, including new files.
pub fn proposal(sandbox: &Sandbox) -> Result<(Vec<GitFile>, String)> {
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

/// Applies the chosen files to the user's checkout. It is all or nothing: if
/// any part no longer fits, nothing changes and the proposal stays available.
pub fn accept(root: &Path, sandbox: &Sandbox, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Err(AppError::Invalid("Choose at least one file.".into()));
    }
    for p in paths {
        resolve(root, p)?;
    }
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
    let patch = git(&sandbox.root, &args)?;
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
    require_trusted(&store, &workspace_id)?;
    status(&project_root(&store, &workspace_id)?)
}

#[tauri::command(async)]
pub fn git_diff(
    store: State<'_, Store>,
    workspace_id: String,
    path: Option<String>,
) -> Result<String> {
    require_trusted(&store, &workspace_id)?;
    diff(&project_root(&store, &workspace_id)?, path.as_deref())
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
