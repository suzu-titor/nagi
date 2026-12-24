//! Project files. Every path from the interface is project-relative and is
//! resolved through symlinks and junctions before it is touched.
use crate::{
    error::{AppError, Result},
    store::Store,
};
use rusqlite::OptionalExtension;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tauri::State;

const MAX_TEXT: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 5_000;
const HIDDEN: &[&str] = &[".git", "node_modules", "target", "dist", ".venv"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: &'static str,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub text: String,
    pub hash: String,
}

pub fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The project folder for a workspace, with links resolved.
pub fn project_root(store: &Store, workspace_id: &str) -> Result<PathBuf> {
    let path: Option<Option<String>> = store
        .conn()
        .query_row(
            "SELECT path FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    let path = path
        .ok_or_else(|| AppError::NotFound("That workspace no longer exists.".into()))?
        .ok_or_else(|| AppError::Invalid("This workspace has no project folder.".into()))?;
    fs::canonicalize(&path)
        .map_err(|_| AppError::NotFound("The project folder was moved or deleted.".into()))
}

/// Fails unless the user has allowed this project to run code.
pub fn require_trusted(store: &Store, workspace_id: &str) -> Result<()> {
    let trusted: Option<bool> = store
        .conn()
        .query_row(
            "SELECT trusted FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    match trusted {
        Some(true) => Ok(()),
        _ => Err(AppError::Untrusted),
    }
}

/// Drops the `\\\\?\\` prefix that `canonicalize` adds on Windows. Git, shells and
/// other programs do not accept it as a working folder.
pub fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

fn outside() -> AppError {
    AppError::Forbidden("That path is outside the project.".into())
}

/// Resolves a project-relative path. `root` must already be canonical. The
/// deepest existing ancestor is canonicalised, so a link that leaves the
/// project is refused even when the final file does not exist yet.
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf> {
    // A colon would name a drive or an NTFS alternate data stream.
    if relative.contains([':', '\0']) {
        return Err(outside());
    }
    let mut joined = root.to_path_buf();
    for part in Path::new(relative).components() {
        match part {
            Component::Normal(name) => {
                // Git's own data can run code through hooks and config.
                let plain = name.to_string_lossy();
                if plain
                    .trim_end_matches(['.', ' '])
                    .eq_ignore_ascii_case(".git")
                    || plain.to_ascii_lowercase().starts_with("git~")
                {
                    return Err(AppError::Forbidden(
                        "Git's internal files are not editable here.".into(),
                    ));
                }
                joined.push(name)
            }
            Component::CurDir => {}
            _ => return Err(outside()),
        }
    }
    let mut existing = joined.as_path();
    let mut missing = Vec::new();
    while fs::symlink_metadata(existing).is_err() {
        missing.push(existing.file_name().ok_or_else(outside)?);
        existing = existing.parent().ok_or_else(outside)?;
    }
    let mut real = fs::canonicalize(existing).map_err(|_| outside())?;
    if !real.starts_with(root) {
        return Err(outside());
    }
    real.extend(missing.iter().rev());
    Ok(real)
}

fn list(root: &Path, relative: &str) -> Result<Vec<FileEntry>> {
    let dir = resolve(root, relative)?;
    let prefix = relative.replace('\\', "/");
    let prefix = prefix.trim_matches('/');
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if HIDDEN.contains(&name.as_str()) {
            continue;
        }
        let path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        // Links that leave the project are left out rather than shown broken.
        let Ok(real) = resolve(root, &path) else {
            continue;
        };
        let Ok(meta) = fs::metadata(real) else {
            continue;
        };
        entries.push(FileEntry {
            name,
            path,
            kind: if meta.is_dir() { "directory" } else { "file" },
            size: meta.len(),
        });
        if entries.len() == MAX_ENTRIES {
            break;
        }
    }
    entries.sort_by_key(|e| (e.kind == "file", e.name.to_lowercase()));
    Ok(entries)
}

fn read(root: &Path, relative: &str) -> Result<FileContent> {
    let path = resolve(root, relative)?;
    let meta = fs::metadata(&path)
        .map_err(|_| AppError::NotFound("That file no longer exists.".into()))?;
    if !meta.is_file() {
        return Err(AppError::Invalid("That is not a file.".into()));
    }
    if meta.len() > MAX_TEXT {
        return Err(AppError::Invalid(
            "This file is too large to edit here.".into(),
        ));
    }
    let bytes = fs::read(&path)?;
    let hash = hash(&bytes);
    let text = String::from_utf8(bytes)
        .map_err(|_| AppError::Invalid("This file is not UTF-8 text.".into()))?;
    Ok(FileContent {
        path: relative.into(),
        text,
        hash,
    })
}

/// Saves through a temporary file and rename, so an interrupted save leaves
/// the old contents intact. `base` is the hash the edit started from, or None
/// when creating a file.
fn write(root: &Path, relative: &str, text: &str, base: Option<&str>) -> Result<FileContent> {
    if text.len() as u64 > MAX_TEXT {
        return Err(AppError::Invalid(
            "This file is too large to save here.".into(),
        ));
    }
    let path = resolve(root, relative)?;
    let parent = path.parent().ok_or_else(outside)?;
    let on_disk = match fs::read(&path) {
        Ok(bytes) => Some(hash(&bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    if on_disk.as_deref() != base {
        return Err(AppError::ChangedOnDisk);
    }
    fs::create_dir_all(parent)?;
    let temp = parent.join(format!(".nagi-{}.tmp", crate::store::new_id()));
    let saved = (|| {
        let mut file = fs::File::create_new(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &path)
    })();
    if let Err(e) = saved {
        let _ = fs::remove_file(&temp);
        return Err(e.into());
    }
    Ok(FileContent {
        path: relative.into(),
        text: text.into(),
        hash: hash(text.as_bytes()),
    })
}

#[tauri::command(async)]
pub fn file_list(
    store: State<'_, Store>,
    workspace_id: String,
    path: String,
) -> Result<Vec<FileEntry>> {
    list(&project_root(&store, &workspace_id)?, &path)
}

#[tauri::command(async)]
pub fn file_read(
    store: State<'_, Store>,
    workspace_id: String,
    path: String,
) -> Result<FileContent> {
    read(&project_root(&store, &workspace_id)?, &path)
}

#[tauri::command(async)]
pub fn file_write(
    store: State<'_, Store>,
    workspace_id: String,
    path: String,
    text: String,
    base_hash: Option<String>,
) -> Result<FileContent> {
    write(
        &project_root(&store, &workspace_id)?,
        &path,
        &text,
        base_hash.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("app")).unwrap();
        fs::write(dir.path().join("secret.txt"), "secret").unwrap();
        let root = fs::canonicalize(dir.path().join("app")).unwrap();
        (dir, root)
    }

    #[test]
    fn refuses_paths_that_leave_the_project() {
        let (dir, root) = project();
        let absolute = dir.path().join("secret.txt");
        for bad in [
            "../secret.txt",
            "a/../../secret.txt",
            "/secret.txt",
            "\\secret.txt",
            "C:secret.txt",
            "a.txt:stream",
            absolute.to_str().unwrap(),
        ] {
            assert!(resolve(&root, bad).is_err(), "{bad} was allowed");
        }
    }

    #[test]
    fn refuses_git_internals_in_any_spelling() {
        let (_dir, root) = project();
        for bad in [
            ".git/config",
            ".GIT/hooks/pre-commit",
            ".git./config",
            "GIT~1/config",
        ] {
            assert!(resolve(&root, bad).is_err(), "{bad} was allowed");
        }
        assert!(resolve(&root, ".gitignore").is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn refuses_a_junction_that_leaves_the_project() {
        let (dir, root) = project();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.path().join("app").join("escape"))
            .arg(dir.path())
            .output()
            .unwrap();
        assert!(made.status.success());
        assert!(read(&root, "escape/secret.txt").is_err());
        assert!(write(&root, "escape/new.txt", "x", None).is_err());
        assert!(list(&root, "").unwrap().is_empty());
        assert!(!dir.path().join("new.txt").exists());
    }

    #[test]
    fn saves_and_detects_outside_changes() {
        let (_dir, root) = project();
        let first = write(&root, "src/a.txt", "one\n", None).unwrap();
        let second = write(&root, "src/a.txt", "two ü\n", Some(&first.hash)).unwrap();
        assert_eq!(read(&root, "src/a.txt").unwrap().hash, second.hash);

        fs::write(root.join("src/a.txt"), "outside").unwrap();
        let stale = write(&root, "src/a.txt", "mine", Some(&second.hash));
        assert!(matches!(stale, Err(AppError::ChangedOnDisk)));
        let clobber = write(&root, "src/a.txt", "mine", None);
        assert!(matches!(clobber, Err(AppError::ChangedOnDisk)));
        assert_eq!(
            fs::read_to_string(root.join("src/a.txt")).unwrap(),
            "outside"
        );
        assert_eq!(fs::read_dir(root.join("src")).unwrap().count(), 1);
    }

    #[test]
    fn lists_folders_first_and_hides_build_output() {
        let (_dir, root) = project();
        for d in ["node_modules", ".git", "src"] {
            fs::create_dir(root.join(d)).unwrap();
        }
        fs::write(root.join("B.md"), "").unwrap();
        fs::write(root.join("a.md"), "").unwrap();
        let names: Vec<_> = list(&root, "")
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["src", "a.md", "B.md"]);
    }

    #[test]
    fn refuses_binary_files() {
        let (_dir, root) = project();
        fs::write(root.join("x.bin"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(matches!(read(&root, "x.bin"), Err(AppError::Invalid(_))));
    }
}
