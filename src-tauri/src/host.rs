//! What the desktop does for Nagi: open a file, show it in its folder, move it to
//! the trash, and find programs when the app was started from the desktop.
use crate::error::{AppError, Result};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::Command,
};

/// PATH as a desktop start can miss it: the process PATH, then the usual places
/// a login shell would have added, then what that shell itself reports.
pub fn search_path() -> OsString {
    static PATH: std::sync::OnceLock<OsString> = std::sync::OnceLock::new();
    PATH.get_or_init(compute_search_path).clone()
}

fn compute_search_path() -> OsString {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    #[cfg(unix)]
    {
        if let Some(home) = dirs::home_dir() {
            for extra in [".local/bin", ".cargo/bin", "bin"] {
                dirs.push(home.join(extra));
            }
        }
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        if let Some(shell) = std::env::var_os("SHELL") {
            if let Ok(out) = Command::new(shell)
                .args(["-lc", "printf %s \"$PATH\""])
                .output()
            {
                if out.status.success() {
                    let path = String::from_utf8_lossy(&out.stdout).into_owned();
                    dirs.extend(std::env::split_paths(&path));
                }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| d.is_absolute() && seen.insert(d.clone()));
    std::env::join_paths(dirs).unwrap_or_default()
}

pub fn downloads_dir() -> Result<PathBuf> {
    dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| AppError::Unavailable("Could not locate your Downloads folder.".into()))
}

pub fn open_path(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        let _ = path;
        return Err(AppError::Unavailable(
            "Opening a file this way is for Linux and macOS.".into(),
        ));
    }
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = Command::new("open");
        c.arg(path);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut c = Command::new("xdg-open");
        c.arg(path);
        c
    };
    #[cfg(unix)]
    {
        let status = command
            .status()
            .map_err(|e| AppError::Unavailable(format!("Could not open that file: {e}")))?;
        if status.success() {
            Ok(())
        } else {
            Err(AppError::Unavailable(
                "The system could not open that file.".into(),
            ))
        }
    }
}

pub fn show_in_folder(path: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .args(["-R"])
            .arg(path)
            .status()
            .map_err(|e| AppError::Unavailable(format!("Could not show that file: {e}")))?;
        return if status.success() {
            Ok(())
        } else {
            Err(AppError::Unavailable(
                "The system could not show that file.".into(),
            ))
        };
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let folder = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        open_path(folder)
    }
    #[cfg(windows)]
    {
        let _ = path;
        Err(AppError::Unavailable(
            "Showing a file this way is for Linux and macOS.".into(),
        ))
    }
}

/// Moves a folder to the trash. False if the system refused.
pub fn recycle(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        let escaped = path
            .display()
            .to_string()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        return Command::new("osascript")
            .args([
                "-e",
                &format!("tell application \"Finder\" to delete POSIX file \"{escaped}\""),
            ])
            .status()
            .is_ok_and(|s| s.success());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if Command::new("gio")
            .args(["trash", "--"])
            .arg(path)
            .status()
            .is_ok_and(|s| s.success())
        {
            return true;
        }
        trash_xdg(path)
    }
    #[cfg(windows)]
    {
        let _ = path;
        false
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn trash_xdg(path: &Path) -> bool {
    let Some(data) = dirs::data_dir() else {
        return false;
    };
    let trash = data.join("Trash");
    let files = trash.join("files");
    let info = trash.join("info");
    if std::fs::create_dir_all(&files).is_err() || std::fs::create_dir_all(&info).is_err() {
        return false;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "folder".into());
    let mut dest = files.join(&name);
    let mut n = 1;
    while dest.exists() {
        dest = files.join(format!("{name}.{n}"));
        n += 1;
    }
    if std::fs::rename(path, &dest).is_err() {
        return false;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let body = format!(
        "[Trash Info]\nPath={}\nDeletionDate={stamp}\n",
        path.display()
    );
    std::fs::write(
        info.join(format!(
            "{}.trashinfo",
            dest.file_name().unwrap().to_string_lossy()
        )),
        body,
    )
    .is_ok()
}

pub fn platform_name() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}
