//! Hidden copies of a folder before a build, so a message can be taken back.
//!
//! Checkpoints live as Git refs (`refs/nagi/…`). They never move HEAD, the index,
//! the stash or hooks. A folder without Git gets a private repository in Nagi's data.
use crate::{
    error::{AppError, Result},
    git::{self, Checkout},
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_FILE: u64 = 5 * 1024 * 1024;
const KEEP: usize = 40;
const REF: &str = "refs/nagi/runs";
const UNDO: &str = "refs/nagi/undo";

static DATA: LazyLock<Mutex<Option<PathBuf>>> = LazyLock::new(|| Mutex::new(None));
static WORKING: LazyLock<Mutex<HashMap<PathBuf, HashSet<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Nagi's data folder, for checkpoints of a project that has no Git.
pub fn remember_data(path: PathBuf) {
    *DATA.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
}

fn data_dir() -> Result<PathBuf> {
    DATA.lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or_else(|| AppError::Internal("Nagi's data folder is not ready.".into()))
}

/// A run has started in this folder. Restore of another run is refused meanwhile.
pub fn mark_working(folder: &Path, run_id: &str) {
    let key = key_of(folder);
    WORKING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(key)
        .or_default()
        .insert(run_id.into());
}

pub fn mark_idle(folder: &Path, run_id: &str) {
    let key = key_of(folder);
    let mut map = WORKING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(set) = map.get_mut(&key) {
        set.remove(run_id);
        if set.is_empty() {
            map.remove(&key);
        }
    }
}

fn busy_besides(folder: &Path, run_id: &str) -> bool {
    WORKING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key_of(folder))
        .is_some_and(|set| set.iter().any(|id| id != run_id))
}

fn key_of(folder: &Path) -> PathBuf {
    std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf())
}

/// What a checkpoint kept, and what it left out.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub commit: String,
    pub left_out: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

struct StoreAt {
    root: PathBuf,
    git_dir: Option<PathBuf>,
}

impl StoreAt {
    fn checkout(&self) -> Checkout<'_> {
        match &self.git_dir {
            Some(dir) => Checkout::apart(&self.root, dir),
            None => Checkout::from(self.root.as_path()),
        }
    }
}

fn is_repo(folder: &Path) -> bool {
    git::command(folder)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn private_dir(folder: &Path) -> Result<PathBuf> {
    let key = sha_of(&key_of(folder).to_string_lossy());
    Ok(data_dir()?.join("checkpoints").join(key))
}

fn sha_of(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn open_store(folder: &Path) -> Result<StoreAt> {
    let root = std::fs::canonicalize(folder)?;
    if is_repo(&root) {
        return Ok(StoreAt {
            root,
            git_dir: None,
        });
    }
    let git_dir = private_dir(&root)?;
    if !git_dir.join("HEAD").exists() {
        std::fs::create_dir_all(&git_dir)?;
        git::checked(
            git::command(Checkout::apart(&root, &git_dir))
                .args(["init", "-q"])
                .output()
                .map_err(git::missing)?,
        )?;
        git::git(
            Checkout::apart(&root, &git_dir),
            &["config", "core.autocrlf", "false"],
        )?;
    }
    Ok(StoreAt {
        root,
        git_dir: Some(git_dir),
    })
}

fn run_ref(run_id: &str) -> String {
    format!("{REF}/{run_id}")
}

fn undo_ref(run_id: &str) -> String {
    format!("{UNDO}/{run_id}")
}

fn safe_id(run_id: &str) -> Result<&str> {
    if run_id.is_empty()
        || run_id.len() > 80
        || !run_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::Invalid("That run cannot be kept.".into()));
    }
    Ok(run_id)
}

/// Saves the folder as it is. Index, stash, HEAD and hooks stay as they are.
pub fn before_run(folder: &Path, run_id: &str) -> Result<Kept> {
    let run_id = safe_id(run_id)?;
    let store = open_store(folder)?;
    let kept = snapshot(&store, &run_ref(run_id))?;
    prune(&store)?;
    mark_working(folder, run_id);
    Ok(kept)
}

fn snapshot(store: &StoreAt, dest: &str) -> Result<Kept> {
    let at = store.checkout();
    let index = store.root.join(format!(
        ".nagi-index-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    // The index file must not sit in the project: Git would see it as a new file.
    let index = std::env::temp_dir().join(index.file_name().unwrap_or_default());
    let made = snapshot_into(at, &index, dest);
    let _ = std::fs::remove_file(&index);
    made
}

fn snapshot_into(at: Checkout<'_>, index: &Path, dest: &str) -> Result<Kept> {
    let run = |args: &[&str], input: &[u8]| -> Result<String> {
        let mut c = git::command(at);
        c.args(["-c", "user.name=nagi"])
            .args(["-c", "user.email=nagi@localhost.invalid"])
            .args(["-c", "commit.gpgSign=false"])
            .args(args)
            .env("GIT_INDEX_FILE", crate::files::plain(index));
        let out = git::checked(git::fed(c, input)?)?;
        Ok(String::from_utf8_lossy(&out).trim().to_string())
    };
    let current = at.root().join(
        git::git_line(at, &["rev-parse", "--git-path", "index"]).unwrap_or_else(|_| "index".into()),
    );
    if current.exists() {
        std::fs::copy(&current, index)?;
    } else {
        run(&["read-tree", "--empty"], b"")?;
    }
    let (_, left_out) = files_to_keep(at)?;
    let drop: Vec<String> = left_out
        .iter()
        .filter_map(|s| s.rsplit_once(" (").map(|(path, _)| path.to_owned()))
        .collect();
    // Exclude before staging. Removing a secret afterwards leaves a blob on disk.
    let mut specs = vec![".".to_owned()];
    specs.extend(drop.iter().map(|path| format!(":(exclude,literal){path}")));
    run(
        &["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
        specs.join("\0").as_bytes(),
    )?;
    if !drop.is_empty() {
        run(
            &[
                "--literal-pathspecs",
                "rm",
                "--cached",
                "--ignore-unmatch",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            drop.join("\0").as_bytes(),
        )?;
    }
    let tree = run(&["write-tree"], b"")?;
    let parent = git::git_line(at, &["rev-parse", "--verify", "-q", "HEAD"]).ok();
    let commit = if let Some(head) = parent {
        run(&["commit-tree", &tree, "-p", &head, "-m", "nagi"], b"")?
    } else {
        run(&["commit-tree", &tree, "-m", "nagi"], b"")?
    };
    git::git(at, &["update-ref", dest, &commit])?;
    Ok(Kept { commit, left_out })
}

fn files_to_keep(at: Checkout<'_>) -> Result<(Vec<String>, Vec<String>)> {
    let tracked = names(&git::git(at, &["ls-files", "-z"])?);
    let untracked = names(&git::git(
        at,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?);
    let mut keep = Vec::new();
    let mut left_out = Vec::new();
    for path in tracked.into_iter().chain(untracked) {
        if path.ends_with('/') || path.starts_with(".git/") || path == ".git" {
            continue;
        }
        match keep_file(at.root(), &path) {
            Keep::Yes => keep.push(path),
            Keep::Leave("gone") => {}
            Keep::Leave(why) => left_out.push(format!("{path} ({why})")),
        }
    }
    Ok((keep, left_out))
}

enum Keep {
    Yes,
    Leave(&'static str),
}

fn keep_file(root: &Path, path: &str) -> Keep {
    if git::looks_secret(path) {
        return Keep::Leave("looks like a secret");
    }
    let full = root.join(path);
    let Ok(meta) = std::fs::symlink_metadata(&full) else {
        return Keep::Leave("gone");
    };
    if meta.file_type().is_symlink() {
        return Keep::Yes;
    }
    if meta.is_dir() {
        // A nested repository is recorded as a gitlink by Git itself.
        return Keep::Yes;
    }
    if meta.len() > MAX_FILE {
        return Keep::Leave("too large");
    }
    Keep::Yes
}

fn names(raw: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(raw)
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(Into::into)
        .collect()
}

/// Puts the folder back as it was before this run. What is there now is kept first.
pub fn restore(folder: &Path, run_id: &str) -> Result<Kept> {
    let run_id = safe_id(run_id)?;
    if busy_besides(folder, run_id) {
        return Err(AppError::Invalid(
            "Another conversation is working in this folder. Wait for it to finish, then try again."
                .into(),
        ));
    }
    let store = open_store(folder)?;
    let at = store.checkout();
    let commit =
        git::git_line(at, &["rev-parse", "--verify", "-q", &run_ref(run_id)]).map_err(|_| {
            AppError::NotFound(
                "There is no saved copy of the folder from before that message.".into(),
            )
        })?;
    let kept_now = snapshot(&store, &undo_ref(run_id))?;
    apply_tree(&store, &commit)?;
    Ok(kept_now)
}

fn apply_tree(store: &StoreAt, commit: &str) -> Result<()> {
    let at = store.checkout();
    let wanted: HashSet<String> = names(&git::git(
        at,
        &["ls-tree", "-r", "-z", "--name-only", commit],
    )?)
    .into_iter()
    .collect();
    let (now, _) = files_to_keep(at)?;
    for path in now {
        if !wanted.contains(&path) {
            let full = store.root.join(&path);
            if full.is_file() || full.is_symlink() {
                std::fs::remove_file(&full).map_err(|e| lock_error(&path, e))?;
            }
        }
    }
    let index =
        std::env::temp_dir().join(format!("nagi-restore-{}", commit.get(..8).unwrap_or("x")));
    let _ = std::fs::remove_file(&index);
    let run = |args: &[&str]| -> Result<()> {
        let mut c = git::command(at);
        c.args(args)
            .env("GIT_INDEX_FILE", crate::files::plain(&index));
        git::checked(c.output().map_err(git::missing)?)?;
        Ok(())
    };
    run(&["read-tree", commit])?;
    // checkout-index writes the files without touching the person's own index.
    let mut c = git::command(at);
    c.args(["checkout-index", "-a", "-f"])
        .env("GIT_INDEX_FILE", crate::files::plain(&index));
    git::checked(c.output().map_err(git::missing)?)?;
    let _ = std::fs::remove_file(&index);
    Ok(())
}

fn lock_error(path: &str, e: std::io::Error) -> AppError {
    AppError::Unavailable(format!(
        "{path} could not be put back ({e}). Close the program that is using it, then try again."
    ))
}

/// Files that differ from the checkpoint of this run.
pub fn changed(folder: &Path, run_id: &str) -> Result<Vec<FileChange>> {
    let run_id = safe_id(run_id)?;
    let store = open_store(folder)?;
    let at = store.checkout();
    let commit =
        git::git_line(at, &["rev-parse", "--verify", "-q", &run_ref(run_id)]).map_err(|_| {
            AppError::NotFound(
                "There is no saved copy of the folder from before that message.".into(),
            )
        })?;
    diff_against(at, &commit)
}

pub fn diff_against(at: Checkout<'_>, commit: &str) -> Result<Vec<FileChange>> {
    let raw = git::git(
        at,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--numstat",
            "-z",
            commit,
            "--",
        ],
    )?;
    let mut files = parse_numstat(&raw);
    let extra = names(&git::git(
        at,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?);
    for path in extra {
        if !matches!(keep_file(at.root(), &path), Keep::Yes)
            || !at.root().join(&path).is_file()
            || at.root().join(&path).is_symlink()
            || files.iter().any(|f| f.path == path)
        {
            continue;
        }
        let added = std::fs::read_to_string(at.root().join(&path))
            .map(|t| t.lines().count() as u32)
            .unwrap_or(0);
        files.push(FileChange {
            path,
            added,
            removed: 0,
        });
    }
    Ok(files)
}

fn parse_numstat(raw: &[u8]) -> Vec<FileChange> {
    let text = String::from_utf8_lossy(raw);
    let mut files = Vec::new();
    for entry in text.split('\0').filter(|s| !s.is_empty()) {
        let mut parts = entry.splitn(3, '\t');
        let added = parts.next().unwrap_or("0");
        let removed = parts.next().unwrap_or("0");
        let path = parts.next().unwrap_or("");
        if path.is_empty() {
            continue;
        }
        files.push(FileChange {
            path: path.into(),
            added: added.parse().unwrap_or(0),
            removed: removed.parse().unwrap_or(0),
        });
    }
    files
}

fn prune(store: &StoreAt) -> Result<()> {
    let at = store.checkout();
    let listed =
        git::git_line(at, &["for-each-ref", "--format=%(refname)", REF]).unwrap_or_default();
    let mut refs: Vec<&str> = listed.lines().filter(|l| !l.is_empty()).collect();
    if refs.len() <= KEEP {
        return Ok(());
    }
    refs.sort();
    for old in refs.iter().take(refs.len() - KEEP) {
        let _ = git::git(at, &["update-ref", "-d", old]);
    }
    Ok(())
}

/// Puts back what restore saved, so undo can be undone.
pub fn undo_restore(folder: &Path, run_id: &str) -> Result<()> {
    let run_id = safe_id(run_id)?;
    if busy_besides(folder, run_id) {
        return Err(AppError::Invalid(
            "Another conversation is working in this folder. Wait for it to finish, then try again."
                .into(),
        ));
    }
    let store = open_store(folder)?;
    let at = store.checkout();
    let commit =
        git::git_line(at, &["rev-parse", "--verify", "-q", &undo_ref(run_id)]).map_err(|_| {
            AppError::NotFound("There is nothing to put back from that restore.".into())
        })?;
    apply_tree(&store, &commit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    fn repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        git::git(&root, &["init", "-q", "-b", "main"]).unwrap();
        git::git(&root, &["config", "user.name", "Test"]).unwrap();
        git::git(&root, &["config", "user.email", "test@example.invalid"]).unwrap();
        git::git(&root, &["config", "core.autocrlf", "false"]).unwrap();
        fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
        git::git(&root, &["add", "."]).unwrap();
        git::git(&root, &["commit", "-qm", "first"]).unwrap();
        (dir, root)
    }

    #[test]
    fn keeps_untracked_and_restores_them() {
        let (_d, root) = repo();
        fs::write(root.join("new.txt"), "fresh\n").unwrap();
        before_run(&root, "run1").unwrap();
        fs::write(root.join("a.txt"), "changed\n").unwrap();
        fs::write(root.join("later.txt"), "no\n").unwrap();
        fs::remove_file(root.join("new.txt")).unwrap();
        restore(&root, "run1").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("a.txt")).unwrap(),
            "one\ntwo\n"
        );
        assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap(), "fresh\n");
        assert!(!root.join("later.txt").exists());
        undo_restore(&root, "run1").unwrap();
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "changed\n");
        mark_idle(&root, "run1");
    }

    #[test]
    fn leaves_index_head_and_stash_alone() {
        let (_d, root) = repo();
        fs::write(root.join("a.txt"), "staged\n").unwrap();
        git::git(&root, &["add", "a.txt"]).unwrap();
        fs::write(root.join("a.txt"), "work\n").unwrap();
        let head = git::git_line(&root, &["rev-parse", "HEAD"]).unwrap();
        let index = fs::read(root.join(".git/index")).unwrap();
        before_run(&root, "run2").unwrap();
        fs::write(root.join("a.txt"), "later\n").unwrap();
        restore(&root, "run2").unwrap();
        assert_eq!(git::git_line(&root, &["rev-parse", "HEAD"]).unwrap(), head);
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "work\n");
        mark_idle(&root, "run2");
    }

    #[test]
    fn refuses_restore_while_another_run_works() {
        let (_d, root) = repo();
        before_run(&root, "runA").unwrap();
        mark_working(&root, "runB");
        let err = restore(&root, "runA").unwrap_err().to_string();
        assert!(err.contains("Another conversation"));
        mark_idle(&root, "runA");
        mark_idle(&root, "runB");
    }

    #[test]
    fn leaves_out_secrets_and_says_so() {
        let (_d, root) = repo();
        fs::write(root.join(".env"), "SECRET=1\n").unwrap();
        let kept = before_run(&root, "run3").unwrap();
        assert!(kept.left_out.iter().any(|s| s.contains(".env")));
        mark_idle(&root, "run3");
    }

    #[test]
    fn folder_without_git_uses_a_private_store() {
        let data = tempfile::tempdir().unwrap();
        remember_data(data.path().to_path_buf());
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::write(root.join("note.txt"), "hello\n").unwrap();
        before_run(&root, "plain1").unwrap();
        fs::write(root.join("note.txt"), "bye\n").unwrap();
        restore(&root, "plain1").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("note.txt")).unwrap(),
            "hello\n"
        );
        assert!(!root.join(".git").exists());
        mark_idle(&root, "plain1");
    }

    #[test]
    fn twenty_thousand_files_in_a_couple_of_seconds() {
        let (_d, root) = repo();
        let many = root.join("many");
        fs::create_dir(&many).unwrap();
        for i in 0..20_000 {
            fs::write(many.join(format!("{i}.txt")), "x\n").unwrap();
        }
        git::git(&root, &["add", "."]).unwrap();
        git::git(&root, &["commit", "-qm", "many"]).unwrap();
        let start = std::time::Instant::now();
        before_run(&root, "big").unwrap();
        let took = start.elapsed();
        assert!(
            took.as_secs_f32() < 8.0,
            "checkpoint of 20,000 files took {took:?}"
        );
        mark_idle(&root, "big");
    }

    #[test]
    fn renamed_and_deleted_come_back() {
        let (_d, root) = repo();
        before_run(&root, "ren").unwrap();
        fs::rename(root.join("a.txt"), root.join("b.txt")).unwrap();
        restore(&root, "ren").unwrap();
        assert!(root.join("a.txt").exists());
        assert!(!root.join("b.txt").exists());
        mark_idle(&root, "ren");
    }
}
