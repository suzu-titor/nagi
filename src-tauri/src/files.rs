//! Project files. Every path from the interface is project-relative and is
//! resolved through symlinks and junctions before it is touched.
use crate::{
    error::{AppError, Result},
    store::Store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::OptionalExtension;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::State;

const MAX_TEXT: u64 = 4 * 1024 * 1024;
const MAX_IMAGE: u64 = 10 * 1024 * 1024;
const MAX_ENTRIES: usize = 5_000;
const HIDDEN: &[&str] = &[".git", "node_modules", "target", "dist", ".venv"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileImage {
    pub path: String,
    pub data_url: String,
    pub bytes: u64,
}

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

const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn is_git_internal(name: &str) -> bool {
    name.trim_end_matches(['.', ' '])
        .eq_ignore_ascii_case(".git")
        || name.to_ascii_lowercase().starts_with("git~")
}

fn is_reserved_name(name: &str) -> bool {
    let trimmed = name.trim_end_matches(['.', ' ']);
    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or(trimmed)
        .trim_end_matches(' ');
    RESERVED_NAMES
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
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
    // Treat `\` as a separator on every system, so a Windows path cannot sneak in.
    let relative = relative.replace('\\', "/");
    let mut joined = root.to_path_buf();
    for part in Path::new(&relative).components() {
        match part {
            Component::Normal(name) => {
                // Git's own data can run code through hooks and config.
                let plain = name.to_string_lossy();
                if is_git_internal(&plain) {
                    return Err(AppError::Forbidden(
                        "Git's internal files are not editable here.".into(),
                    ));
                }
                if is_reserved_name(&plain) {
                    return Err(AppError::Forbidden(
                        "That name is reserved by Windows.".into(),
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
    let rel_real = real.strip_prefix(root).map_err(|_| outside())?;
    // Re-check after resolving links so an in-project link to `.git` is refused.
    for part in rel_real.components() {
        if let Component::Normal(name) = part {
            if is_git_internal(&name.to_string_lossy()) {
                return Err(AppError::Forbidden(
                    "Git's internal files are not editable here.".into(),
                ));
            }
        }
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
    let on_disk = match fs::metadata(&path) {
        Ok(meta) => {
            if !meta.is_file() {
                return Err(AppError::Invalid("That is not a file.".into()));
            }
            if meta.len() > MAX_TEXT {
                return Err(AppError::Invalid(
                    "This file is too large to edit here.".into(),
                ));
            }
            let file = fs::File::open(&path)?;
            let mut bytes = Vec::with_capacity(meta.len() as usize);
            file.take(MAX_TEXT + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX_TEXT {
                return Err(AppError::Invalid(
                    "This file is too large to edit here.".into(),
                ));
            }
            Some(hash(&bytes))
        }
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

fn image_mime(relative: &str) -> Option<&'static str> {
    let ext = Path::new(relative)
        .extension()?
        .to_str()?
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

/// Reads an allowlisted raster image inside the project as a `data:` URI for preview.
pub fn read_image(root: &Path, relative: &str) -> Result<FileImage> {
    let mime = image_mime(relative).ok_or_else(|| {
        AppError::Invalid("That file type cannot be previewed as an image.".into())
    })?;
    let path = resolve(root, relative)?;
    let meta = fs::metadata(&path)
        .map_err(|_| AppError::NotFound("That file no longer exists.".into()))?;
    if !meta.is_file() {
        return Err(AppError::Invalid("That is not a file.".into()));
    }
    if meta.len() > MAX_IMAGE {
        return Err(AppError::Invalid("This image is larger than 10 MB.".into()));
    }
    let bytes = fs::read(&path)?;
    let len = bytes.len() as u64;
    Ok(FileImage {
        path: relative.into(),
        data_url: format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
        bytes: len,
    })
}

#[tauri::command(async)]
pub fn file_read_image(
    store: State<'_, Store>,
    workspace_id: String,
    path: String,
) -> Result<FileImage> {
    read_image(&project_root(&store, &workspace_id)?, &path)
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

fn require_non_empty(relative: &str) -> Result<&str> {
    let trimmed = relative.trim();
    if trimmed.is_empty() {
        return Err(AppError::Invalid("Give the file or folder a name.".into()));
    }
    Ok(trimmed)
}

pub fn create(root: &Path, relative: &str, folder: bool) -> Result<()> {
    let relative = require_non_empty(relative)?;
    let target = resolve(root, relative)?;
    if target == root {
        return Err(AppError::Forbidden(
            "Cannot create the project folder.".into(),
        ));
    }
    if fs::symlink_metadata(&target).is_ok() {
        return Err(AppError::Invalid(
            "Something with that name already exists.".into(),
        ));
    }
    if folder {
        fs::create_dir_all(&target)?;
    } else {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)?;
    }
    Ok(())
}

pub fn rename(root: &Path, path: &str, to: &str) -> Result<()> {
    let path = require_non_empty(path)?;
    let to = require_non_empty(to)?;
    let from = resolve(root, path)?;
    let dest = resolve(root, to)?;
    if from == root || dest == root {
        return Err(AppError::Forbidden(
            "Cannot rename the project folder.".into(),
        ));
    }
    if fs::symlink_metadata(&from).is_err() {
        return Err(AppError::NotFound("That item no longer exists.".into()));
    }
    let same_case_insensitive = from
        .to_string_lossy()
        .eq_ignore_ascii_case(&dest.to_string_lossy());
    if !same_case_insensitive && fs::symlink_metadata(&dest).is_ok() {
        return Err(AppError::Invalid(
            "Something with that name already exists.".into(),
        ));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(&from, &dest)?;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn move_to_recycle_bin(target: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    let clean = plain(target);
    let mut wide: Vec<u16> = clean.as_os_str().encode_wide().collect();
    wide.push(0);
    wide.push(0);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: Default::default(),
        wFunc: FO_DELETE,
        pFrom: PCWSTR(wide.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT).0 as u16,
        fAnyOperationsAborted: Default::default(),
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: PCWSTR::null(),
    };
    // SAFETY: `wide` is double-NUL terminated and outlives the synchronous call.
    let status = unsafe { SHFileOperationW(&raw mut op) };
    if status != 0 || op.fAnyOperationsAborted.as_bool() {
        return Err(AppError::Unavailable(
            "Could not move that item to the Recycle Bin.".into(),
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn move_to_recycle_bin(target: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(target)?;
    if meta.is_dir() {
        fs::remove_dir_all(target)?;
    } else {
        fs::remove_file(target)?;
    }
    Ok(())
}

pub fn delete(root: &Path, path: &str) -> Result<()> {
    let path = require_non_empty(path)?;
    let target = resolve(root, path)?;
    if target == root {
        return Err(AppError::Forbidden(
            "Cannot delete the project folder.".into(),
        ));
    }
    if fs::symlink_metadata(&target).is_err() {
        return Err(AppError::NotFound("That item no longer exists.".into()));
    }
    move_to_recycle_bin(&target)
}

#[tauri::command(async)]
pub fn file_create(
    store: State<'_, Store>,
    workspace_id: String,
    path: String,
    folder: bool,
) -> Result<()> {
    create(&project_root(&store, &workspace_id)?, &path, folder)
}

#[tauri::command(async)]
pub fn file_rename(
    store: State<'_, Store>,
    workspace_id: String,
    path: String,
    to: String,
) -> Result<()> {
    rename(&project_root(&store, &workspace_id)?, &path, &to)
}

#[tauri::command(async)]
pub fn file_delete(store: State<'_, Store>, workspace_id: String, path: String) -> Result<()> {
    delete(&project_root(&store, &workspace_id)?, &path)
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

    #[test]
    fn refuses_reserved_windows_device_names() {
        let (_dir, root) = project();
        for bad in [
            "CON",
            "con.txt",
            "sub/NUL",
            "sub/aux.json",
            "PRN.",
            "LPT1 ",
            "COM0.log",
            "CON .md",
        ] {
            assert!(resolve(&root, bad).is_err(), "{bad} was allowed");
        }
        assert!(resolve(&root, "console.ts").is_ok());
        assert!(resolve(&root, "sub/nullify.rs").is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn refuses_an_in_project_junction_to_git() {
        let (dir, root) = project();
        fs::create_dir_all(root.join(".git/hooks")).unwrap();
        fs::write(root.join(".git/config"), "[core]\n").unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.path().join("app").join("gitlink"))
            .arg(dir.path().join("app").join(".git"))
            .output()
            .unwrap();
        assert!(made.status.success());
        assert!(resolve(&root, "gitlink/config").is_err());
        assert!(resolve(&root, "gitlink/hooks/post-checkout").is_err());
        assert!(write(&root, "gitlink/hooks/post-checkout", "evil", None).is_err());
        assert!(!root.join(".git/hooks/post-checkout").exists());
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

    #[test]
    fn reads_allowlisted_images_and_refuses_svg_or_escape() {
        let (_dir, root) = project();
        fs::write(root.join("icon.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(root.join("vec.svg"), "<svg/>").unwrap();
        let img = read_image(&root, "icon.png").unwrap();
        assert!(img.data_url.starts_with("data:image/png;base64,"));
        assert_eq!(img.bytes, 8);
        assert!(read_image(&root, "vec.svg").is_err());
        assert!(read_image(&root, "../secret.png").is_err());
    }

    #[test]
    fn refuses_writing_over_an_oversized_file() {
        let (_dir, root) = project();
        let big = root.join("huge.txt");
        let file = fs::File::create(&big).unwrap();
        file.set_len(MAX_TEXT + 1).unwrap();
        drop(file);
        assert!(matches!(
            write(&root, "huge.txt", "small", None),
            Err(AppError::Invalid(_))
        ));
        assert!(matches!(
            write(&root, "huge.txt", "small", Some("deadbeef")),
            Err(AppError::Invalid(_))
        ));
        assert_eq!(fs::metadata(&big).unwrap().len(), MAX_TEXT + 1);
    }

    #[test]
    fn creates_renames_and_deletes_inside_the_project() {
        let (_dir, root) = project();
        create(&root, "src/notes", true).unwrap();
        assert!(root.join("src/notes").is_dir());
        create(&root, "src/notes/hello.txt", false).unwrap();
        assert!(root.join("src/notes/hello.txt").is_file());
        // Duplicate create is refused.
        assert!(create(&root, "src/notes/hello.txt", false).is_err());

        rename(&root, "src/notes/hello.txt", "src/notes/world.txt").unwrap();
        assert!(!root.join("src/notes/hello.txt").exists());
        assert!(root.join("src/notes/world.txt").is_file());

        delete(&root, "src/notes/world.txt").unwrap();
        assert!(!root.join("src/notes/world.txt").exists());
    }

    #[test]
    fn refuses_create_rename_delete_outside_or_reserved() {
        let (_dir, root) = project();
        create(&root, "safe.txt", false).unwrap();
        for bad in ["../escape.txt", ".git/hooks/x", "CON.txt", "NUL", ""] {
            assert!(create(&root, bad, false).is_err(), "create {bad}");
            assert!(rename(&root, "safe.txt", bad).is_err(), "rename to {bad}");
            assert!(delete(&root, bad).is_err(), "delete {bad}");
        }
        assert!(delete(&root, ".").is_err());
    }
}
