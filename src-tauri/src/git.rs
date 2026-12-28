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
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::{Arc, LazyLock, Mutex},
};
use tauri::State;

pub(crate) const MAX_DIFF: usize = 2 * 1024 * 1024;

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

/// Where a Git command runs. A copy names its own Git folder: an agent can
/// rewrite the `.git` file in its copy, and with it choose programs that Git
/// would start without anyone being asked.
#[derive(Clone, Copy)]
pub struct Checkout<'a> {
    root: &'a Path,
    git_dir: Option<&'a Path>,
}
impl<'a> From<&'a Path> for Checkout<'a> {
    fn from(root: &'a Path) -> Self {
        Self {
            root,
            git_dir: None,
        }
    }
}
impl<'a> From<&'a PathBuf> for Checkout<'a> {
    fn from(root: &'a PathBuf) -> Self {
        root.as_path().into()
    }
}
impl<'a> From<&'a Sandbox> for Checkout<'a> {
    fn from(copy: &'a Sandbox) -> Self {
        Self {
            root: &copy.root,
            git_dir: Some(&copy.git_dir),
        }
    }
}
impl<'a> Checkout<'a> {
    /// A folder whose Git files live somewhere else, such as a private checkpoint store.
    pub(crate) fn apart(root: &'a Path, git_dir: &'a Path) -> Self {
        Self {
            root,
            git_dir: Some(git_dir),
        }
    }

    pub(crate) fn root(self) -> &'a Path {
        self.root
    }
}

pub(crate) fn command<'a>(at: impl Into<Checkout<'a>>) -> Command {
    let at = at.into();
    let mut c = Command::new("git");
    c.current_dir(plain(at.root))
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
            // Keep patches predictable regardless of the person's or repo's Git config.
            "-c",
            "diff.noprefix=false",
            "-c",
            "diff.mnemonicPrefix=false",
            "-c",
            "diff.srcPrefix=a/",
            "-c",
            "diff.dstPrefix=b/",
            // Without lines around a change, Git refuses to apply it.
            "-c",
            "diff.context=3",
            "-c",
            "color.ui=false",
            "-c",
            "color.diff=false",
        ])
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C");
    for inherited in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        // Sets the lines around a change, and goes before diff.context.
        "GIT_DIFF_OPTS",
    ] {
        c.env_remove(inherited);
    }
    if let Some(dir) = at.git_dir {
        c.env("GIT_DIR", plain(dir))
            .env("GIT_WORK_TREE", plain(at.root));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW and ABOVE_NORMAL_PRIORITY_CLASS. In a power saving
        // mode, Windows gives programs without a window its slowest cores, and
        // someone is waiting for each of these short commands.
        c.creation_flags(0x0800_0000 | 0x8000);
    }
    c
}

/// Git as the person runs it: hooks stay on, and their own sign-in is used.
/// Reading a repository still uses `command`, which turns hooks off.
pub(crate) fn user_command(root: &Path) -> Command {
    let mut c = Command::new("git");
    c.current_dir(plain(root))
        .args(["-c", "core.quotePath=false", "-c", "core.longPaths=true"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C");
    for inherited in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_DIFF_OPTS",
    ] {
        c.env_remove(inherited);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000 | 0x8000);
    }
    c
}

pub(crate) fn missing(e: std::io::Error) -> AppError {
    if e.kind() == std::io::ErrorKind::NotFound {
        AppError::Unavailable("Git is not installed.".into())
    } else {
        e.into()
    }
}

pub(crate) fn checked(out: Output) -> Result<Vec<u8>> {
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(AppError::Internal(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ))
    }
}

pub(crate) fn git<'a>(at: impl Into<Checkout<'a>>, args: &[&str]) -> Result<Vec<u8>> {
    checked(command(at).args(args).output().map_err(missing)?)
}

pub(crate) fn git_line<'a>(at: impl Into<Checkout<'a>>, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8_lossy(&git(at, args)?).trim().to_string())
}

/// Runs Git with something on its standard input.
pub(crate) fn fed(mut command: Command, input: &[u8]) -> Result<Output> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(missing)?;
    let pipe = child.stdin.take();
    Ok(std::thread::scope(|s| {
        // Git may answer before it has read everything, so both sides must move.
        // A write error shows up as Git's own.
        s.spawn(move || pipe.map(|mut p| p.write_all(input)));
        child.wait_with_output()
    })?)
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

/// Runs a `git diff` and stops reading where the text would be cut anyway, so a
/// huge generated file does not have to fit in memory.
pub(crate) fn shown(mut diff: Command) -> Result<String> {
    let mut child = diff
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(missing)?;
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let (text, said) = std::thread::scope(|s| {
        let said = s.spawn(move || first_bytes(err, 64 * 1024));
        (
            first_bytes(out, MAX_DIFF + 1),
            said.join().unwrap_or_default(),
        )
    });
    if text.len() > MAX_DIFF {
        let _ = child.kill();
        let _ = child.wait();
        return Ok(clip(text));
    }
    // Comparing with nothing ends with 1 when there is a difference.
    match child.wait()?.code() {
        Some(0 | 1) => Ok(clip(text)),
        _ => Err(AppError::Internal(
            String::from_utf8_lossy(&said).trim().to_string(),
        )),
    }
}

fn first_bytes(pipe: Option<impl Read>, most: usize) -> Vec<u8> {
    let mut out = Vec::new();
    if let Some(pipe) = pipe {
        let _ = pipe.take(most as u64).read_to_end(&mut out);
    }
    out
}

pub(crate) fn clip(raw: Vec<u8>) -> String {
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
            let mut c = command(root);
            c.args([
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--",
                "/dev/null",
                target,
            ]);
            return shown(c);
        }
        args.insert(0, "--literal-pathspecs");
        args.push(p);
    } else {
        args.push(".");
    }
    let mut c = command(root);
    c.args(args);
    shown(c)
}

/// A private copy of the project for one agent run.
#[derive(Debug, Clone, Default)]
pub struct Sandbox {
    pub root: PathBuf,
    pub base: String,
    /// The copy's own Git folder, worked out from the project. Never read from the copy.
    git_dir: PathBuf,
    /// New files of the project that the copy does not have.
    pub left_out: Vec<String>,
}

impl Sandbox {
    pub(crate) fn check_link(&self) -> Result<()> {
        let link = std::fs::read_to_string(self.root.join(".git"))?;
        let target = self
            .root
            .join(link.trim().trim_start_matches("gitdir:").trim());
        if std::fs::canonicalize(target)? != std::fs::canonicalize(&self.git_dir)? {
            return Err(AppError::Invalid(
                "The copy's Git folder changed. Discard the copy first.".into(),
            ));
        }
        Ok(())
    }

    pub(crate) fn working(root: PathBuf, base: String) -> Self {
        let git_dir = git_line(&root, &["rev-parse", "--absolute-git-dir"])
            .map(PathBuf::from)
            .unwrap_or_else(|_| root.join(".git"));
        Self {
            root,
            base,
            git_dir,
            left_out: Vec::new(),
        }
    }
    /// An existing copy of `project`. The name of its folder is a run id, which
    /// is also what Git calls it.
    pub fn at(project: &Path, root: PathBuf, base: String) -> Self {
        let name = root.file_name().unwrap_or_default();
        Self {
            git_dir: common_dir(project).join("worktrees").join(name),
            root,
            base,
            left_out: Vec::new(),
        }
    }

    pub fn without(self, left_out: Vec<String>) -> Self {
        Self { left_out, ..self }
    }
}

/// A project as the copies of it see it. A folder that is not the top of a repository has one
/// of Nagi's own, which stays out of it, so its changes can be reviewed all the same.
pub struct Project {
    root: PathBuf,
    own: Option<PathBuf>,
}
impl Project {
    pub fn at(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            own: if root.join(".git").exists() {
                None
            } else {
                crate::checkpoint::own_store_of(root)
            },
        }
    }
    fn made(root: &Path) -> Result<Self> {
        if !root.join(".git").exists() {
            crate::checkpoint::own_store(root)?;
        }
        Ok(Self::at(root))
    }
}
impl<'a> From<&'a Project> for Checkout<'a> {
    fn from(project: &'a Project) -> Self {
        Self {
            root: &project.root,
            git_dir: project.own.as_deref(),
        }
    }
}

/// The Git folder shared by a project and its copies.
pub(crate) fn common_dir(project: &Path) -> PathBuf {
    if let Some(own) = Project::at(project).own {
        return plain(&own);
    }
    let project = plain(project);
    let dot = project.join(".git");
    // A file here means that the project is itself a linked copy or a submodule.
    let Ok(link) = std::fs::read_to_string(&dot) else {
        return dot;
    };
    let dir = project.join(link.trim().trim_start_matches("gitdir:").trim());
    match std::fs::read_to_string(dir.join("commondir")) {
        Ok(common) => dir.join(common.trim()),
        Err(_) => dir,
    }
}

/// The branch a project is on. None when it is on none, or is no repository.
/// Reads one small file, so a list of projects can ask for each of them.
pub fn branch_name(project: &Path) -> Option<String> {
    let project = plain(project);
    let dot = project.join(".git");
    let dir = match std::fs::read_to_string(&dot) {
        Ok(link) => project.join(link.trim().trim_start_matches("gitdir:").trim()),
        Err(_) => dot,
    };
    let head = std::fs::read_to_string(dir.join("HEAD")).ok()?;
    let name = head.trim().strip_prefix("ref: refs/heads/")?;
    Some(name.chars().filter(|c| !c.is_control()).take(200).collect())
}

const MAX_NEW_FILES: usize = 2_000;
const MAX_NEW_FILE: u64 = 5 * 1024 * 1024;

/// Names that usually hold a password or a key.
pub(crate) fn looks_secret(path: &str) -> bool {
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

/// Files Git neither tracks nor ignores yet, and those of them that stay out of
/// a copy: likely secrets, large files, files another program has locked, and
/// anything reached through a link that leaves the project.
fn new_files(at: Checkout) -> Result<(Vec<String>, Vec<String>)> {
    let raw = git(at, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let text = String::from_utf8_lossy(&raw);
    let listed: Vec<&str> = text.split('\0').filter(|p| !p.is_empty()).collect();
    if listed.len() > MAX_NEW_FILES {
        return Err(AppError::Unavailable(format!(
            "This project has {} files that Git neither tracks nor ignores. Add generated folders to .gitignore, then try again.",
            listed.len()
        )));
    }
    let goes_along = |p: &str| {
        let path = at.root.join(p);
        !p.ends_with('/')
            && !looks_secret(p)
            && resolve(at.root, p).is_ok()
            && std::fs::symlink_metadata(&path)
                .is_ok_and(|m| m.is_file() && m.len() <= MAX_NEW_FILE)
            && std::fs::File::open(&path).is_ok()
    };
    Ok(listed
        .into_iter()
        .map(String::from)
        .partition(|p| goes_along(p)))
}

/// Saves a checkout as it is now in a commit that no branch points to. Works
/// in a copy of the index, so the user's own staging never changes, and it also
/// works in the middle of a merge. Also returns the new files it left out.
fn snapshot(at: Checkout, head: &str, index: &Path) -> Result<(String, Vec<String>)> {
    // `files::resolve` needs the real spelling of the folder.
    let root = std::fs::canonicalize(at.root)?;
    let at = Checkout { root: &root, ..at };
    let (files, left_out) = new_files(at)?;
    let run = |args: &[&str], input: &[u8]| -> Result<String> {
        let mut c = command(at);
        c.args(["-c", "user.name=nagi"])
            .args(["-c", "user.email=nagi@localhost.invalid"])
            .args(["-c", "commit.gpgSign=false"])
            .args(args)
            .env("GIT_INDEX_FILE", plain(index));
        let out = checked(fed(c, input)?)?;
        Ok(String::from_utf8_lossy(&out).trim().to_string())
    };
    let made = (|| {
        let current = root.join(git_line(at, &["rev-parse", "--git-path", "index"])?);
        if current.exists() {
            std::fs::copy(current, index)?;
        } else {
            run(&["read-tree", head], b"")?;
        }
        run(&["add", "--update"], b"")?;
        if !files.is_empty() {
            run(&ADD, files.join("\0").as_bytes())?;
        }
        let tree = run(&["write-tree"], b"")?;
        if tree == git_line(at, &["rev-parse", &format!("{head}^{{tree}}")])? {
            return Ok(head.into());
        }
        run(&["commit-tree", &tree, "-p", head, "-m", "nagi"], b"")
    })();
    let _ = std::fs::remove_file(index);
    Ok((made?, left_out))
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

/// What a copy starts from: the last commit, or an empty one where there is none yet.
pub fn start_of(root: &Path) -> Result<String> {
    let project = Project::made(root)?;
    if let Ok(head) = git_line(&project, &["rev-parse", "--verify", "-q", "HEAD"]) {
        return Ok(head);
    }
    let line = |args: &[&str]| -> Result<String> {
        let mut c = command(&project);
        c.args(["-c", "user.name=nagi"])
            .args(["-c", "user.email=nagi@localhost.invalid"])
            .args(["-c", "commit.gpgSign=false"])
            .args(args);
        Ok(String::from_utf8_lossy(&checked(fed(c, b"")?)?)
            .trim()
            .into())
    };
    let nothing = line(&["mktree"])?;
    line(&["commit-tree", &nothing, "-m", "nagi"])
}

/// The project as it is now, saved as a commit to start copies from.
pub fn snapshot_project(root: &Path, index: &Path) -> Result<(String, Vec<String>)> {
    let head = start_of(root)?;
    snapshot((&Project::at(root)).into(), &head, index)
}

/// Creates a detached worktree at `at` starting from an existing commit.
pub fn create_sandbox_from_commit(root: &Path, at: &Path, base: &str) -> Result<Sandbox> {
    let target = plain(at);
    let target = target.to_string_lossy();
    let add = [
        "worktree", "add", "--detach", "--quiet", "--", &target, base,
    ];
    // Git takes away its folder of copies with the last one. When that happens between this
    // copy's two steps, the folder it wants to write in is gone, and a second try makes it.
    let project = Project::at(root);
    if let Err(error) = git(&project, &add) {
        if !error.to_string().contains("could not create directory") {
            return Err(error);
        }
        git(&project, &add)?;
    }
    let copy = Sandbox::at(root, at.to_path_buf(), base.into());
    if !copy.git_dir.is_dir() {
        let _ = discard(root, &copy);
        return Err(AppError::Internal(
            "Git kept the copy's details in an unexpected place.".into(),
        ));
    }
    Ok(copy)
}

/// Creates a detached worktree holding HEAD, uncommitted edits and new files.
/// The user's checkout, index and stash list are left untouched. New files that
/// look like secrets are not copied.
pub fn create_sandbox(root: &Path, at: &Path) -> Result<Sandbox> {
    let (base, left_out) = snapshot_project(root, &at.with_extension("index"))?;
    let copy = create_sandbox_from_commit(root, at, &base)?;
    Ok(copy.without(left_out))
}

/// Shows changes without running a driver the repository names, and without
/// looking inside nested repositories, which have settings of their own.
const DIFF: [&str; 6] = [
    "--literal-pathspecs",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=dirty",
];

fn diff_args<'a>(more: &[&'a str]) -> Vec<&'a str> {
    DIFF.iter().chain(more).copied().collect()
}

/// What sharing a copy hands over: a commit to start from, what changed, and
/// the new files that stayed out of it.
pub struct Shared {
    pub commit: String,
    pub diff: String,
    pub left_out: Vec<String>,
}

/// Commits a copy's current edits on top of its base without moving any
/// branch or touching the project's index.
pub fn snapshot_sandbox(copy: &Sandbox, index: &Path) -> Result<Shared> {
    let lock = sandbox_lock(&copy.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (commit, left_out) = snapshot(copy.into(), &copy.base, index)?;
    let diff = if commit == copy.base {
        String::new()
    } else {
        let mut c = command(copy);
        c.args(diff_args(&["--no-color", &copy.base, &commit, "--"]));
        shown(c)?
    };
    Ok(Shared {
        commit,
        diff,
        left_out,
    })
}

fn names(raw: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(raw)
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(Into::into)
        .collect()
}

/// Lists changed paths in a copy WITHOUT writing to its Git index (`index.lock`).
/// Suitable for reading sibling proposals' paths concurrently (`alsoIn`).
pub fn changed_paths_readonly(copy: &Sandbox) -> Result<HashSet<String>> {
    let tracked = git(copy, &diff_args(&["--name-only", "-z", &copy.base, "--"]))?;
    Ok(names(&tracked).into_iter().chain(added(copy)?).collect())
}

/// Files the agent added. A repository it made inside the copy is not one of
/// them: Git cannot show what is in there, and refuses one without a commit.
fn added(copy: &Sandbox) -> Result<Vec<String>> {
    let raw = git(copy, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    Ok(names(&raw)
        .into_iter()
        .filter(|p| !p.ends_with('/'))
        .collect())
}

/// Arguments for `git add` with its paths on standard input.
const ADD: [&str; 4] = [
    "--literal-pathspecs",
    "add",
    "--pathspec-from-file=-",
    "--pathspec-file-nul",
];

fn proposal_files_locked(copy: &Sandbox) -> Result<Vec<GitFile>> {
    let new = added(copy)?;
    if !new.is_empty() {
        let mut c = command(copy);
        c.args(ADD).arg("--intent-to-add");
        checked(fed(c, new.join("\0").as_bytes())?)?;
    }
    let raw = git(copy, &diff_args(&["--name-status", "-z", &copy.base, "--"]))?;
    let mut parts = names(&raw).into_iter();
    let mut files = Vec::new();
    while let (Some(status), Some(path)) = (parts.next(), parts.next()) {
        files.push(GitFile {
            path,
            status: format!("{status} "),
        });
    }
    Ok(files)
}

/// Changed files in a copy, without producing the full diff text.
pub fn proposal_files(copy: &Sandbox) -> Result<Vec<GitFile>> {
    let lock = sandbox_lock(&copy.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    proposal_files_locked(copy)
}

/// Everything the agent changed, including new files. With `only`, the text is
/// about that file alone.
pub fn proposal(copy: &Sandbox, only: Option<&str>) -> Result<(Vec<GitFile>, String)> {
    let lock = sandbox_lock(&copy.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let files = proposal_files_locked(copy)?;
    let mut c = command(copy);
    c.args(diff_args(&["--no-color", &copy.base, "--"]))
        .args(only);
    Ok((files, shown(c)?))
}

/// Windows allows about 32,000 characters on one command line.
const MAX_PATHS: usize = 20_000;

/// One patch with these files' changes. The caller holds the copy's lock.
fn patch_of(copy: &Sandbox, paths: &[&str]) -> Result<Vec<u8>> {
    let mut patch = Vec::new();
    let mut rest = paths;
    while !rest.is_empty() {
        let mut room = MAX_PATHS;
        let fits = rest
            .iter()
            .take_while(|p| {
                let left = room.checked_sub(p.len() + 3);
                room = left.unwrap_or(0);
                left.is_some()
            })
            .count();
        let (now, later) = rest.split_at(fits.max(1));
        let mut args = diff_args(&["--no-color", "--binary", "--full-index", &copy.base, "--"]);
        args.extend(now);
        patch.extend(git(copy, &args)?);
        rest = later;
    }
    Ok(patch)
}

fn apply<'a>(into: impl Into<Checkout<'a>>, patch: &[u8], check: bool) -> Result<Output> {
    let mut c = command(into);
    // Verbose, so that Git names each file before what it says about it.
    c.args(["apply", "--whitespace=nowarn", "--verbose"]);
    if check {
        c.arg("--check");
    }
    c.arg("-");
    fed(c, patch)
}

/// The files a patch would write, named the way `git apply` reads them.
fn written_by<'a>(into: impl Into<Checkout<'a>>, patch: &[u8]) -> Result<HashSet<String>> {
    let mut c = command(into);
    c.args(["apply", "--numstat", "-z", "-"]);
    Ok(names(&checked(fed(c, patch)?)?)
        .iter()
        .filter_map(|entry| entry.splitn(3, '\t').nth(2))
        .map(Into::into)
        .collect())
}

/// Whether a patch moves a project inside the project, such as a submodule, to another commit.
fn moves_inner_project(patch: &[u8]) -> bool {
    let heads: [&[u8]; 3] = [b"index ", b"new file mode ", b"deleted file mode "];
    // Lines of a file's text start with a space, "+" or "-".
    patch
        .split(|b| *b == b'\n')
        .any(|line| line.ends_with(b" 160000") && heads.iter().any(|h| line.starts_with(h)))
}

/// Both sides already have the same file, or both have none.
fn same_file(a: &Path, b: &Path) -> bool {
    let size = |p: &Path| std::fs::metadata(p).ok().map(|m| (m.is_file(), m.len()));
    match (size(a), size(b)) {
        (None, None) => true,
        (Some((true, x)), Some((true, y))) if x == y => {
            matches!((std::fs::read(a), std::fs::read(b)), (Ok(x), Ok(y)) if x == y)
        }
        _ => false,
    }
}

/// The files whose patch no longer applies. Git checks every file even after one
/// failed, so asking once is enough. Only if it cannot say which file it means
/// are the two halves tried by themselves.
fn misfits(at: Checkout, copy: &Sandbox, paths: &[&str], out: &mut HashSet<String>) {
    if paths.is_empty() {
        return;
    }
    let checked = patch_of(copy, paths).and_then(|patch| {
        if patch.is_empty() {
            return Ok((true, String::new()));
        }
        let o = apply(at, &patch, true)?;
        Ok((
            o.status.success(),
            String::from_utf8_lossy(&o.stderr).into_owned(),
        ))
    });
    let said = match checked {
        Ok((true, _)) => return,
        Ok((false, said)) => said,
        Err(_) => String::new(),
    };
    let blamed = blamed(&said);
    let named: Vec<&str> = paths
        .iter()
        .copied()
        .filter(|p| blamed.contains(p))
        .collect();
    if !named.is_empty() {
        out.extend(named.into_iter().map(String::from));
    } else if let [one] = paths {
        out.insert((*one).into());
    } else {
        let (a, b) = paths.split_at(paths.len() / 2);
        misfits(at, copy, a, out);
        misfits(at, copy, b, out);
    }
}

/// The files that `git apply --check --verbose` complains about.
fn blamed(said: &str) -> HashSet<&str> {
    let (mut current, mut out) = (None, HashSet::new());
    for line in said.lines() {
        if let Some(rest) = line.strip_prefix("Checking patch ") {
            current = rest.strip_suffix("...");
        } else if line.starts_with("error: ") {
            out.extend(current);
        }
    }
    out
}

/// The files that differ from the version in `base`. Compares what Git would
/// store as well as the plain bytes, so line endings alone are not a change.
fn edited_since(at: Checkout, base: &str, paths: &[&str]) -> Result<HashSet<String>> {
    let root = at.root;
    let raw = git(at, &["ls-tree", "-r", "-z", base])?;
    let known: HashMap<String, String> = names(&raw)
        .into_iter()
        .filter_map(|entry| {
            let (about, path) = entry.split_once('\t')?;
            Some((path.into(), about.split_whitespace().nth(2)?.into()))
        })
        .collect();
    let (here, gone): (Vec<&str>, Vec<&str>) = paths.iter().partition(|p| root.join(p).is_file());
    let mut edited: HashSet<String> = gone
        .into_iter()
        .filter(|p| known.contains_key(*p) || root.join(p).exists())
        .map(Into::into)
        .collect();
    if here.is_empty() {
        return Ok(edited);
    }
    let hashes = |filters: &[&str]| -> Result<Vec<String>> {
        let mut c = command(at);
        c.args(["hash-object", "--stdin-paths"]).args(filters);
        let out = checked(fed(c, here.join("\n").as_bytes())?)?;
        Ok(String::from_utf8_lossy(&out)
            .lines()
            .map(Into::into)
            .collect())
    };
    let (stored, plain) = (hashes(&[])?, hashes(&["--no-filters"])?);
    for (n, path) in here.iter().enumerate() {
        let before = known.get(*path);
        if before.is_none() || (stored.get(n) != before && plain.get(n) != before) {
            edited.insert((*path).into());
        }
    }
    Ok(edited)
}

/// Checks per-file fit (`"clean"`, `"changed"`, `"conflict"`) for all proposed
/// paths without modifying the project's working tree, index or stash. The
/// paths come from `proposal`, which has told Git about the new ones.
/// Awkward or unresolvable paths report `"conflict"` instead of hiding the proposal.
pub fn check_fits(root: &Path, copy: &Sandbox, paths: &[String]) -> Result<Vec<&'static str>> {
    let lock = sandbox_lock(&copy.root);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut unfit: HashSet<String> = paths
        .iter()
        .filter(|p| resolve(root, p).is_err())
        .cloned()
        .collect();
    let usable: Vec<&str> = paths
        .iter()
        .filter(|p| !unfit.contains(*p))
        .map(String::as_str)
        .collect();
    let project = Project::at(root);
    let at = Checkout::from(&project);
    let edited = edited_since(at, &copy.base, &usable)
        .unwrap_or_else(|_| usable.iter().map(|p| (*p).into()).collect());
    // A file that already reads as proposed fits: there is nothing left to do.
    let open: Vec<&str> = usable
        .into_iter()
        .filter(|p| !same_file(&root.join(p), &copy.root.join(p)))
        .collect();
    misfits(at, copy, &open, &mut unfit);
    Ok(paths
        .iter()
        .map(|p| match (unfit.contains(p), edited.contains(p)) {
            (true, _) => "conflict",
            (false, true) => "changed",
            (false, false) => "clean",
        })
        .collect())
}

/// Files as they were just before a change to them. Git checks every file before
/// it writes the first, but a full disk or a program that holds a file open can
/// still stop it half way.
struct Before<'a> {
    root: &'a Path,
    aside: PathBuf,
    files: Vec<(&'a str, bool)>,
}

impl<'a> Before<'a> {
    fn keep(root: &'a Path, aside: PathBuf, paths: &[&'a str]) -> Result<Self> {
        let files = paths.iter().map(|p| (*p, root.join(p).is_file()));
        let before = Self {
            root,
            aside,
            files: files.collect(),
        };
        let mut there = before.files.iter().filter(|(_, there)| *there);
        let kept =
            there.try_for_each(|(path, _)| copy_file(&root.join(path), &before.aside.join(path)));
        if let Err(e) = kept {
            before.forget();
            return Err(e.into());
        }
        Ok(before)
    }

    /// False if a file could not be put back. Then the kept ones stay.
    fn put_back(self) -> bool {
        let done = self.files.iter().fold(true, |done, (path, there)| {
            let (now, kept) = (self.root.join(path), self.aside.join(path));
            let back = if !there {
                !now.is_file() || std::fs::remove_file(&now).is_ok()
            } else {
                same_file(&now, &kept) || copy_file(&kept, &now).is_ok()
            };
            done && back
        });
        if done {
            self.forget();
        }
        done
    }

    fn forget(&self) {
        let _ = std::fs::remove_dir_all(&self.aside);
    }
}

fn copy_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(folder) = to.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::copy(from, to).map(drop)
}

fn no_longer_fits(said: &str) -> AppError {
    let mut names: Vec<&str> = blamed(said).into_iter().collect();
    names.sort_unstable();
    AppError::Invalid(format!(
        "Your files changed in the same place, so nothing was applied. {}",
        names.join(", ")
    ))
}

/// Puts the chosen files into a checkout. It is all or nothing: if any part no
/// longer fits or cannot be written, nothing changes. Files that already read as
/// proposed are left alone, so doing this again after an interruption is safe.
pub fn accept<'a>(into: impl Into<Checkout<'a>>, copy: &Sandbox, paths: &[String]) -> Result<()> {
    let into = into.into();
    if paths.is_empty() {
        return Err(AppError::Invalid("Choose at least one file.".into()));
    }
    let root = std::fs::canonicalize(into.root)?;
    for p in paths {
        resolve(&root, p)?;
    }
    let (patch, open) = {
        let lock = sandbox_lock(&copy.root);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let proposed = proposal_files_locked(copy)?;
        if !paths.iter().all(|p| proposed.iter().any(|f| f.path == *p)) {
            return Err(AppError::Invalid("Those files have no changes.".into()));
        }
        let open: Vec<&str> = paths
            .iter()
            .filter(|p| !same_file(&root.join(p), &copy.root.join(p)))
            .map(String::as_str)
            .collect();
        (patch_of(copy, &open)?, open)
    };
    if open.is_empty() {
        return Ok(());
    }
    // Git says that it applied this and changes nothing.
    if moves_inner_project(&patch) {
        let inner = |p: &&&str| copy.root.join(p).is_dir() || root.join(p).is_dir();
        let name = open.iter().find(inner).unwrap_or(&"One of these");
        return Err(AppError::Unavailable(format!(
            "{name} is a Git project of its own, which Nagi cannot add. Leave it out and add the rest."
        )));
    }
    // A setting Nagi does not know of could name other files in the patch, and
    // Git would write to those without a word.
    let written = written_by(into, &patch).unwrap_or_default();
    if written.len() != open.len() || !open.iter().all(|p| written.contains(*p)) {
        return Err(AppError::Unavailable(
            "Git did not describe these changes as chosen, so nothing was applied.".into(),
        ));
    }
    let checked = apply(into, &patch, true)?;
    if !checked.status.success() {
        return Err(no_longer_fits(&String::from_utf8_lossy(&checked.stderr)));
    }
    let aside = copy
        .root
        .with_extension(format!("{}.before", crate::store::new_id()));
    let before = Before::keep(&root, aside.clone(), &open)?;
    let (ended, said) = match apply(into, &patch, false) {
        Ok(o) => (
            o.status.code(),
            String::from_utf8_lossy(&o.stderr).into_owned(),
        ),
        Err(e) => (None, e.to_string()),
    };
    // Git only warns about a file it could not delete, and says all went well.
    let stayed = open
        .iter()
        .filter(|_| ended == Some(0))
        .find(|p| !copy.root.join(p).exists() && root.join(p).is_file());
    if ended == Some(0) && stayed.is_none() {
        before.forget();
        return Ok(());
    }
    // The person may have saved a file since the check. Then Git wrote nothing,
    // and what is there now is theirs.
    let writing = ["unable to ", "failed to write", "closing file"];
    if stayed.is_none() && ended.is_some() && !writing.iter().any(|w| said.contains(w)) {
        before.forget();
        return Err(no_longer_fits(&said));
    }
    let undone = if before.put_back() {
        "Nothing was applied.".into()
    } else {
        format!(
            "Not everything could be undone. Your files as they were are in {}.",
            plain(&aside).display()
        )
    };
    let what = match stayed {
        Some(path) => format!("{path} could not be deleted."),
        None => {
            let file = said
                .split_once("unable to write file '")
                .and_then(|(_, rest)| rest.split_once("' mode"))
                .map_or("A file", |(name, _)| name);
            format!("{file} could not be written.")
        }
    };
    Err(AppError::Unavailable(format!(
        "{what} {undone} Check that no other program uses it and that the disk is not full."
    )))
}

/// Removes a copy. The user's checkout is not touched. A copy whose folder is
/// already gone is only taken off Git's list.
pub fn discard(root: &Path, copy: &Sandbox) -> Result<()> {
    let target = plain(&copy.root);
    git(
        &Project::at(root),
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

/// Takes a copy whose folder is gone off Git's list. Runs no Git, because the
/// project may no longer be trusted.
pub fn unregister(copy: &Sandbox) {
    let back = std::fs::read_to_string(copy.git_dir.join("gitdir")).unwrap_or_default();
    let named = Path::new(back.trim()).parent().and_then(Path::file_name);
    if named.is_some() && named == copy.root.file_name() && !copy.root.exists() {
        let _ = std::fs::remove_dir_all(&copy.git_dir);
    }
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
        let (files, patch) = proposal(&s, None).unwrap();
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
        assert!(proposal(&s, None).unwrap().0.is_empty());
        fs::write(s.root.join("src/naïve new.txt"), "finished\n").unwrap();
        assert_eq!(proposal(&s, None).unwrap().0.len(), 1);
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

    #[test]
    fn many_files_with_long_names_can_be_added_at_once() {
        let r = repo();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        let folder = format!("{}/{}", "deep".repeat(20), "folder".repeat(15));
        fs::create_dir_all(s.root.join(&folder)).unwrap();
        // More than what fits on one command line.
        let paths: Vec<String> = (0..200).map(|n| format!("{folder}/{n}.txt")).collect();
        assert!(paths.iter().map(String::len).sum::<usize>() > 33_000);
        for p in &paths {
            fs::write(s.root.join(p), p).unwrap();
        }
        assert_eq!(proposal_files(&s).unwrap().len(), paths.len());
        assert_eq!(
            check_fits(&r.root, &s, &paths).unwrap(),
            vec!["clean"; paths.len()]
        );
        accept(&r.root, &s, &paths).unwrap();
        assert!(paths.iter().all(|p| text(r.root.join(p)) == *p));
    }

    #[test]
    fn a_repository_made_inside_a_copy_does_not_hide_the_other_changes() {
        let r = repo();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("a.txt"), "changed\n").unwrap();
        fs::create_dir(s.root.join("nested")).unwrap();
        git(&s.root.join("nested"), &["init", "-q"]).unwrap();
        fs::write(s.root.join("nested/file.txt"), "x\n").unwrap();
        let files = proposal(&s, None).unwrap().0;
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "a.txt");
    }

    #[test]
    fn a_huge_change_is_cut_but_can_still_be_added() {
        let r = repo();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        let huge = "a line of a generated file\n".repeat(400_000);
        fs::write(s.root.join("huge.txt"), &huge).unwrap();
        let (files, shown) = proposal(&s, None).unwrap();
        assert_eq!(files.len(), 1);
        assert!(shown.len() < MAX_DIFF + 100);
        assert!(shown.ends_with("too large to show.]\n"));
        accept(&r.root, &s, &["huge.txt".into()]).unwrap();
        assert_eq!(text(r.root.join("huge.txt")).len(), huge.len());
        assert!(diff(&r.root, Some("huge.txt")).unwrap().len() < MAX_DIFF + 100);
    }

    #[test]
    fn each_file_that_no_longer_fits_is_named() {
        let r = repo();
        let lines: String = (0..40).map(|n| format!("{n}\n")).collect();
        for n in 0..30 {
            fs::write(r.root.join(format!("{n}.txt")), &lines).unwrap();
        }
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        for n in 0..30 {
            let theirs = lines.replace("\n20\n", "\ntheirs\n");
            fs::write(s.root.join(format!("{n}.txt")), theirs).unwrap();
        }
        fs::write(s.root.join("naïve new.txt"), "theirs\n").unwrap();
        // The person changed the same line in ten files, and another in ten more.
        for n in 0..20 {
            let line = if n < 10 { "\n20\n" } else { "\n1\n" };
            let mine = lines.replace(line, "\nmine\n");
            fs::write(r.root.join(format!("{n}.txt")), mine).unwrap();
        }
        fs::write(r.root.join("naïve new.txt"), "mine\n").unwrap();

        let paths: Vec<String> = proposal_files(&s)
            .unwrap()
            .into_iter()
            .map(|f| f.path)
            .collect();
        assert_eq!(paths.len(), 31);
        for (path, fit) in paths.iter().zip(check_fits(&r.root, &s, &paths).unwrap()) {
            let expected = match path.trim_end_matches(".txt").parse::<u32>() {
                Err(_) | Ok(0..10) => "conflict",
                Ok(10..20) => "changed",
                Ok(_) => "clean",
            };
            assert_eq!(fit, expected, "{path}");
        }
    }

    /// An editor, a dev server or a virus scanner may hold a file open.
    #[cfg(windows)]
    #[test]
    fn a_file_that_cannot_be_written_leaves_every_file_as_it_was() {
        use std::os::windows::fs::OpenOptionsExt;
        let r = repo();
        let mine = "one\ntwo\nthree\nfour\nfive\nsix\nmine\n";
        fs::write(r.root.join("a.txt"), mine.replace("mine\n", "")).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(r.root.join("a.txt"), mine).unwrap();
        fs::write(s.root.join("a.txt"), "ONE\ntwo\nthree\nfour\nfive\nsix\n").unwrap();
        fs::write(s.root.join("b.txt"), "agent\n").unwrap();
        fs::write(s.root.join("new.txt"), "agent\n").unwrap();
        let paths = ["a.txt", "b.txt", "new.txt"].map(String::from);

        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1) // Others may read it, but not write or delete it.
            .open(r.root.join("b.txt"))
            .unwrap();
        let e = accept(&r.root, &s, &paths).unwrap_err().to_string();
        assert!(e.starts_with("b.txt could not be written. Nothing"), "{e}");
        assert_eq!(text(r.root.join("a.txt")), mine);
        assert_eq!(text(r.root.join("b.txt")), "b\n");
        assert!(!r.root.join("new.txt").exists());

        drop(held);
        accept(&r.root, &s, &paths).unwrap();
        assert!(text(r.root.join("a.txt")).starts_with("ONE\n"));
        assert!(text(r.root.join("a.txt")).ends_with("mine\n"));
        assert_eq!(text(r.root.join("b.txt")), "agent\n");
        assert_eq!(text(r.root.join("new.txt")), "agent\n");
        // Nothing is left lying around next to the copy.
        let beside = fs::read_dir(r.copy.parent().unwrap()).unwrap().count();
        assert_eq!(beside, 2);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_cannot_be_deleted_leaves_every_file_as_it_was() {
        use std::os::windows::fs::OpenOptionsExt;
        let r = repo();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("a.txt"), "agent\n").unwrap();
        fs::remove_file(s.root.join("b.txt")).unwrap();
        let paths = ["a.txt", "b.txt"].map(String::from);

        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(3) // Others may read and write it, but not delete it.
            .open(r.root.join("b.txt"))
            .unwrap();
        let e = accept(&r.root, &s, &paths).unwrap_err().to_string();
        assert!(e.starts_with("b.txt could not be deleted. Nothing"), "{e}");
        assert_eq!(text(r.root.join("a.txt")), "one\ntwo\nthree\n");
        assert_eq!(text(r.root.join("b.txt")), "b\n");

        drop(held);
        accept(&r.root, &s, &paths).unwrap();
        assert_eq!(text(r.root.join("a.txt")), "agent\n");
        assert!(!r.root.join("b.txt").exists());
    }

    #[test]
    fn accept_ignores_diff_noprefix_and_writes_only_the_chosen_path() {
        let r = repo();
        fs::create_dir(r.root.join("src")).unwrap();
        fs::write(r.root.join("a.txt"), "same-original\n").unwrap();
        fs::write(r.root.join("src/a.txt"), "same-original\n").unwrap();
        git(&r.root, &["add", "-A"]).unwrap();
        git(&r.root, &["commit", "-q", "-m", "nested"]).unwrap();
        git(&r.root, &["config", "diff.noprefix", "true"]).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("src/a.txt"), "nested-agent\n").unwrap();

        accept(&r.root, &s, &["src/a.txt".into()]).unwrap();
        assert_eq!(text(r.root.join("a.txt")), "same-original\n");
        assert_eq!(text(r.root.join("src/a.txt")), "nested-agent\n");
    }

    #[test]
    fn a_project_inside_the_project_is_refused_by_name() {
        let r = repo();
        let start = |at: &Path, words: &str| {
            fs::create_dir_all(at).unwrap();
            fs::write(at.join("c.txt"), words).unwrap();
            git(at, &["init", "-q"]).unwrap();
            git(at, &["add", "."]).unwrap();
            let who = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
            git(at, &[&who[..], &["commit", "-qm", "inner"]].concat()).unwrap();
        };
        start(&r.root.join("inner"), "old\n");
        git(&r.root, &["add", "inner"]).unwrap();
        git(&r.root, &["commit", "-qm", "with a submodule"]).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        start(&s.root.join("inner"), "new\n");
        // Text that only looks like Git's words about one.
        let looks = "index 1..2 160000\n";
        fs::write(s.root.join("a.txt"), looks).unwrap();

        let listed = proposal_files(&s).unwrap();
        assert_eq!(
            listed.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["a.txt", "inner"]
        );
        let both = ["a.txt", "inner"].map(String::from);
        let e = accept(&r.root, &s, &both).unwrap_err().to_string();
        assert!(e.starts_with("inner is a Git project of its own"), "{e}");
        assert_eq!(text(r.root.join("a.txt")), "one\ntwo\nthree\n");
        accept(&r.root, &s, &both[..1]).unwrap();
        assert_eq!(text(r.root.join("a.txt")), looks);
    }

    /// Settings a person or a project may have, one at a time.
    #[test]
    fn a_git_setting_never_sends_a_change_to_another_file() {
        let r = repo();
        fs::create_dir(r.root.join("src")).unwrap();
        let lines = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
        fs::write(r.root.join("a.txt"), lines).unwrap();
        fs::write(r.root.join("src/a.txt"), lines).unwrap();
        git(&r.root, &["add", "-A"]).unwrap();
        git(&r.root, &["commit", "-q", "-m", "nested"]).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        let changed = lines.replace('5', "five");
        fs::write(s.root.join("src/a.txt"), &changed).unwrap();

        let config = r.root.join(".git/config");
        let usual = fs::read(&config).unwrap();
        for settings in [
            &[("diff.srcPrefix", ""), ("diff.dstPrefix", "")][..],
            &[("diff.srcPrefix", "x/y/"), ("diff.dstPrefix", "x/y/")],
            &[("diff.context", "0")],
            &[("diff.interHunkContext", "50")],
            &[("diff.wsErrorHighlight", "all")],
            &[("apply.whitespace", "error")],
        ] {
            for (name, value) in settings {
                git(&r.root, &["config", name, value]).unwrap();
            }
            accept(&r.root, &s, &["src/a.txt".into()])
                .unwrap_or_else(|e| panic!("{settings:?}: {e:?}"));
            assert_eq!(text(r.root.join("a.txt")), lines, "{settings:?}");
            assert_eq!(text(r.root.join("src/a.txt")), changed, "{settings:?}");
            fs::write(r.root.join("src/a.txt"), lines).unwrap();
            fs::write(&config, &usual).unwrap();
        }
    }

    #[test]
    fn a_patch_tells_which_files_it_would_write() {
        let r = repo();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("a.txt"), "changed\n").unwrap();
        fs::remove_file(s.root.join("b.txt")).unwrap();
        fs::write(s.root.join("na\u{ef}ve new.bin"), [0u8, 1, 2, 0]).unwrap();
        let (files, _) = proposal(&s, None).unwrap();
        let chosen: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        let patch = patch_of(&s, &chosen).unwrap();
        assert_eq!(chosen.len(), 3);
        assert_eq!(
            written_by(&r.root, &patch).unwrap(),
            chosen.iter().map(|p| p.to_string()).collect()
        );
        // The same change without a folder in front of its name is about another file.
        let other = String::from_utf8(patch_of(&s, &["a.txt"]).unwrap())
            .unwrap()
            .replace("a/a.txt", "a/other/a.txt")
            .replace("b/a.txt", "b/other/a.txt");
        assert!(written_by(&r.root, other.as_bytes())
            .unwrap()
            .contains("other/a.txt"));
    }

    #[test]
    fn accept_ignores_color_ui_always() {
        let r = repo();
        git(&r.root, &["config", "color.ui", "always"]).unwrap();
        git(&r.root, &["config", "color.diff", "always"]).unwrap();
        let s = create_sandbox(&r.root, &r.copy).unwrap();
        fs::write(s.root.join("a.txt"), "coloured\n").unwrap();

        let (files, shown) = proposal(&s, None).unwrap();
        assert_eq!(files.len(), 1);
        assert!(!shown.contains('\u{1b}'));
        accept(&r.root, &s, &["a.txt".into()]).unwrap();
        assert_eq!(text(r.root.join("a.txt")), "coloured\n");
    }
}
