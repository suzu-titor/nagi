//! Opening a trusted project's working folder or file in an external editor or shell.
use crate::{
    commits,
    error::{AppError, Result},
    files::{plain, project_root, require_trusted, resolve},
    store::Store,
};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::State;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkApp {
    pub id: String,
    pub name: String,
}

struct KnownApp {
    id: &'static str,
    name: &'static str,
    program: PathBuf,
}

fn on_path(names: &[&str]) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(windows)]
fn local_app(rel: &str) -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    let p = PathBuf::from(base).join(rel);
    p.is_file().then_some(p)
}

fn detect_apps() -> Vec<KnownApp> {
    let mut apps = Vec::new();
    #[cfg(windows)]
    {
        apps.push(KnownApp {
            id: "explorer",
            name: "File Explorer",
            program: PathBuf::from("explorer.exe"),
        });
        if let Some(p) = local_app(r"Programs\Microsoft VS Code\Code.exe")
            .or_else(|| on_path(&["code.cmd", "code.exe"]))
        {
            apps.push(KnownApp {
                id: "vscode",
                name: "VS Code",
                program: p,
            });
        }
        if let Some(p) = local_app(r"Programs\cursor\Cursor.exe")
            .or_else(|| on_path(&["cursor.cmd", "cursor.exe"]))
        {
            apps.push(KnownApp {
                id: "cursor",
                name: "Cursor",
                program: p,
            });
        }
        if let Some(p) = local_app(r"Programs\Windsurf\Windsurf.exe")
            .or_else(|| on_path(&["windsurf.cmd", "windsurf.exe"]))
        {
            apps.push(KnownApp {
                id: "windsurf",
                name: "Windsurf",
                program: p,
            });
        }
        if let Some(p) = local_app(r"Programs\Zed\Zed.exe").or_else(|| on_path(&["zed.exe"])) {
            apps.push(KnownApp {
                id: "zed",
                name: "Zed",
                program: p,
            });
        }
        if let Some(p) = local_app(r"Microsoft\WindowsApps\wt.exe").or_else(|| on_path(&["wt.exe"]))
        {
            apps.push(KnownApp {
                id: "wt",
                name: "Windows Terminal",
                program: p,
            });
        }
        apps.push(KnownApp {
            id: "powershell",
            name: "PowerShell",
            program: PathBuf::from("powershell.exe"),
        });
    }
    #[cfg(not(windows))]
    {
        if let Some(p) = on_path(&["code"]) {
            apps.push(KnownApp {
                id: "vscode",
                name: "VS Code",
                program: p,
            });
        }
    }
    apps
}

pub fn available_apps() -> Vec<WorkApp> {
    detect_apps()
        .into_iter()
        .map(|a| WorkApp {
            id: a.id.into(),
            name: a.name.into(),
        })
        .collect()
}

fn resolve_target(root: &Path, relative: Option<&str>) -> Result<PathBuf> {
    let canonical = std::fs::canonicalize(root)
        .map_err(|_| AppError::NotFound("The working folder was moved or deleted.".into()))?;
    match relative.map(str::trim).filter(|s| !s.is_empty()) {
        Some(rel) => resolve(&canonical, rel),
        None => Ok(canonical),
    }
}

fn launch(app: &KnownApp, target: &Path) -> Result<()> {
    let target = plain(target);
    let dir = if target.is_dir() {
        target.clone()
    } else {
        target.parent().unwrap_or(&target).to_path_buf()
    };
    let mut cmd = match app.id {
        "explorer" => {
            let mut c = Command::new(&app.program);
            if target.is_file() {
                c.arg(format!("/select,{}", target.display()));
            } else {
                c.arg(&target);
            }
            c
        }
        "wt" => {
            let mut c = Command::new(&app.program);
            c.args(["-d"]).arg(&dir);
            c
        }
        "powershell" => {
            let mut c = Command::new(&app.program);
            c.arg("-NoExit").current_dir(&dir);
            c
        }
        _ => {
            let mut c = Command::new(&app.program);
            c.arg(&target);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                // Avoid a brief console flash when launching `.cmd` shims like `code.cmd`.
                if app
                    .program
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("cmd"))
                {
                    c.creation_flags(0x0800_0000);
                }
            }
            c
        }
    };
    cmd.spawn()
        .map_err(|e| AppError::Unavailable(format!("Could not open {}: {e}", app.name)))?;
    Ok(())
}

fn open_root(store: &Store, thread_id: &str, workspace_id: Option<&str>) -> Result<PathBuf> {
    if !thread_id.trim().is_empty() {
        if let Ok(work) = commits::work_of(store, thread_id) {
            return Ok(work.folder);
        }
    }
    if let Some(wid) = workspace_id.filter(|s| !s.trim().is_empty()) {
        require_trusted(store, wid)?;
        return project_root(store, wid);
    }
    // Try resolving thread_id directly so missing/untrusted errors surface clearly.
    Ok(commits::work_of(store, thread_id)?.folder)
}

#[tauri::command(async)]
pub fn work_apps() -> Vec<WorkApp> {
    available_apps()
}

#[tauri::command(async)]
pub fn work_open_in(
    store: State<'_, Store>,
    thread_id: String,
    app: String,
    path: Option<String>,
    workspace_id: Option<String>,
) -> Result<()> {
    let root = open_root(&store, &thread_id, workspace_id.as_deref())?;
    let target = resolve_target(&root, path.as_deref())?;
    let apps = detect_apps();
    let chosen = apps
        .iter()
        .find(|a| a.id == app)
        .ok_or_else(|| AppError::Invalid("That application is not available.".into()))?;
    launch(chosen, &target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_paths_that_escape_or_touch_git() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("a.txt"), "hi").unwrap();
        assert!(resolve_target(&app, None).is_ok());
        assert!(resolve_target(&app, Some("a.txt")).is_ok());
        assert!(resolve_target(&app, Some("../secret.txt")).is_err());
        assert!(resolve_target(&app, Some(".git/config")).is_err());
        assert!(resolve_target(&app, Some("CON")).is_err());
    }

    #[test]
    fn refuses_untrusted_workspace() {
        let store = Store::in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES ('w1', 'Untrusted', ?1, 0, 1, 1)",
                [dir.path().to_string_lossy().as_ref()],
            )
            .unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO threads (id, workspace_id, title, origin, created_at, updated_at)
                 VALUES ('t1', 'w1', 'Test', 'build', 1, 1)",
                [],
            )
            .unwrap();
        assert!(matches!(
            open_root(&store, "t1", Some("w1")),
            Err(AppError::Untrusted)
        ));
    }

    #[cfg(windows)]
    #[test]
    fn detects_at_least_file_explorer() {
        let apps = available_apps();
        assert!(apps.iter().any(|a| a.id == "explorer"));
    }
}
