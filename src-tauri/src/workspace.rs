use crate::{
    agent::Agents,
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
    terminal::Terminals,
};
use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};
use tauri::{AppHandle, Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub trusted: bool,
    pub created_at: i64,
    pub last_opened_at: i64,
}
fn row(r: &Row) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: r.get("id")?,
        name: r.get("name")?,
        path: r.get("path")?,
        trusted: r.get("trusted")?,
        created_at: r.get("created_at")?,
        last_opened_at: r.get("last_opened_at")?,
    })
}
#[tauri::command(async)]
pub fn workspace_list(store: State<'_, Store>) -> Result<Vec<Workspace>> {
    let c = store.conn();
    let mut q = c.prepare("SELECT * FROM workspaces ORDER BY last_opened_at DESC")?;
    let rows = q.query_map([], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
pub(crate) fn open(store: &Store, path: &Path, trusted: bool) -> Result<Workspace> {
    let path = crate::files::plain(&fs::canonicalize(path)?);
    if !path.is_dir() {
        return Err(AppError::Invalid("Choose a folder.".into()));
    }
    let name = path
        .file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy();
    let path = path
        .to_str()
        .ok_or_else(|| AppError::Invalid("Choose a folder with a Unicode path.".into()))?;
    let c = store.conn();
    // GetFinalPathNameByHandle (canonicalize) resolves junctions and returns the disk spelling.
    Ok(c.query_row("INSERT INTO workspaces VALUES(?1,?2,?3,?4,?5,?5) ON CONFLICT(path) DO UPDATE SET last_opened_at=excluded.last_opened_at RETURNING *",params![new_id(),name,path,trusted,now_ms()],row)?)
}
#[tauri::command(async)]
pub fn workspace_open_folder(store: State<'_, Store>, path: String) -> Result<Workspace> {
    open(&store, Path::new(&path), false)
}
#[tauri::command(async)]
pub fn workspace_touch(
    app: AppHandle,
    window: tauri::Window,
    store: State<'_, Store>,
    terminals: State<'_, Terminals>,
    id: String,
    // Set by a window that goes along with another one, which must not lead the others back.
    follows: Option<bool>,
) -> Result<Workspace> {
    let w = store.conn().query_row(
        "UPDATE workspaces SET last_opened_at=? WHERE id=? RETURNING *",
        params![now_ms(), id],
        row,
    )?;
    crate::browser::activate(&app, window.label(), Some(id.clone()))?;
    crate::windowing::project_changed(&window, &id, follows == Some(true));
    // A window that had a terminal may have closed before it could end it.
    let shown = app.state::<crate::browser::Browser>().gate().shown();
    let terminals = terminals.inner().clone();
    std::thread::spawn(move || terminals.close_where(|project| !shown.contains(project)));
    Ok(w)
}
#[tauri::command(async)]
pub fn workspace_set_trusted(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    terminals: State<'_, Terminals>,
    id: String,
    trusted: bool,
) -> Result<Workspace> {
    let changed = set_trusted(&store, &agents, &id, trusted)?;
    if !trusted {
        terminals.close_where(|project| project == id);
    }
    Ok(changed)
}
pub fn set_trusted(store: &Store, agents: &Agents, id: &str, trusted: bool) -> Result<Workspace> {
    let workspace = {
        let conn = store.conn();
        let path: Option<Option<String>> = conn
            .query_row("SELECT path FROM workspaces WHERE id=?", [id], |r| r.get(0))
            .optional()?;
        let path =
            path.ok_or_else(|| AppError::NotFound("That workspace no longer exists.".into()))?;
        if trusted && path.is_none() {
            return Err(AppError::Invalid(
                "This workspace has no project folder.".into(),
            ));
        }
        conn.query_row(
            "UPDATE workspaces SET trusted=? WHERE id=? RETURNING *",
            params![trusted, id],
            row,
        )?
    };
    // Nothing new can start from here on, so what is still running can end.
    if !trusted {
        agents.stop_project(store, id);
    }
    Ok(workspace)
}
pub fn browsing(store: &Store) -> Result<Workspace> {
    let conn = store.conn();
    if let Some(existing) = conn
        .query_row(
            "SELECT * FROM workspaces WHERE path IS NULL LIMIT 1",
            [],
            row,
        )
        .optional()?
    {
        return Ok(existing);
    }
    let now = now_ms();
    Ok(conn.query_row(
        "INSERT INTO workspaces VALUES(?1,'Browsing',NULL,0,?2,?2) RETURNING *",
        params![new_id(), now],
        row,
    )?)
}
#[tauri::command(async)]
pub fn workspace_browsing(store: State<'_, Store>) -> Result<Workspace> {
    browsing(&store)
}
#[tauri::command(async)]
pub fn workspace_forget(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    terminals: State<'_, Terminals>,
    id: String,
) -> Result<()> {
    crate::agent::forget(&store, &agents, &id)?;
    terminals.close_where(|project| project == id);
    crate::browser::forget(&app, &id)?;
    let conn = store.conn();
    // Asked again with the database held, so that no run slips in.
    crate::agent::require_idle(&agents, &id)?;
    conn.execute("DELETE FROM workspaces WHERE id=?", [id])?;
    crate::notes::sweep(&store, &conn);
    drop(conn);
    crate::browser::driven::tidy(&app);
    Ok(())
}
#[tauri::command(async)]
pub fn workspace_create_sample(store: State<'_, Store>) -> Result<Workspace> {
    sample(&store)
}
/// The project `scripts/sample.mjs` also makes.
const SAMPLE: [(&str, &str); 5] = [
    (
        "index.html",
        include_str!("../../scripts/sample/index.html"),
    ),
    (
        "styles.css",
        include_str!("../../scripts/sample/styles.css"),
    ),
    ("app.js", include_str!("../../scripts/sample/app.js")),
    ("README.md", include_str!("../../scripts/sample/README.md")),
    (
        "docs/guide.html",
        include_str!("../../scripts/sample/docs/guide.html"),
    ),
];
fn sample(store: &Store) -> Result<Workspace> {
    let base = store.1.join("samples");
    fs::create_dir_all(&base)?;
    // An earlier sample may hold someone's changes, so it is never reused.
    let dir = (1..)
        .map(|n| match n {
            1 => base.join("Harbour tides"),
            n => base.join(format!("Harbour tides {n}")),
        })
        .find(|d| !d.exists())
        .expect("a free name");
    fs::create_dir_all(dir.join("docs"))?;
    for (name, text) in SAMPLE {
        fs::write(dir.join(name), text)?;
    }
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["config", "--local", "user.name", "Nagi sample"],
        &["config", "--local", "user.email", "sample@nagi.invalid"],
        &["config", "--local", "core.autocrlf", "false"],
        &["add", "."],
        &[
            "commit",
            "--no-gpg-sign",
            "-qm",
            "Add the harbour timetable",
        ],
    ] {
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
        if !c
            .current_dir(&dir)
            .args(["-c", "core.hooksPath=/dev/null"])
            .args(args)
            .output()?
            .status
            .success()
        {
            return Err(AppError::Unavailable(
                "Git could not create the sample project.".into(),
            ));
        }
    }
    open(store, &dir, true)
}

fn strings(v: &Value, names: &[&str]) -> bool {
    names.iter().all(|k| v[*k].is_string())
}
fn optional_nullable_string(v: &Value, key: &str) -> bool {
    v.get(key).is_none_or(|s| s.is_null() || s.is_string())
}
fn valid_session(v: &Value) -> bool {
    v["version"] == 1
        && matches!(v["layout"].as_str(), Some("browse" | "research" | "build"))
        && [
            "activeTabId",
            "splitTabId",
            "openNoteId",
            "activeFile",
            "previewUrl",
        ]
        .iter()
        .all(|k| v.get(*k).is_some_and(|s| s.is_null() || s.is_string()))
        && optional_nullable_string(v, "threadId")
        && optional_nullable_string(v, "openNotebookId")
        && v.get("buildTool").is_none_or(|b| {
            b.is_null()
                || matches!(
                    b.as_str(),
                    Some(
                        "browser"
                            | "files"
                            | "editor"
                            | "changes"
                            | "terminal"
                            | "preview"
                            | "side"
                    )
                )
        })
        && v["openFiles"]
            .as_array()
            .is_some_and(|a| a.iter().all(Value::is_string))
        && v["drafts"]
            .as_object()
            .is_some_and(|a| a.values().all(|d| strings(d, &["text", "baseHash"])))
        && ["browse", "research", "build"].iter().all(|k| {
            let p = &v["panels"][*k];
            ["rail", "right", "bottom", "split"]
                .iter()
                .all(|key| p[*key].is_number())
                && p["railOpen"].is_boolean()
                && p["bottomOpen"].is_boolean()
                && p.get("rightPanel").is_some_and(|r| {
                    r.is_null() || matches!(r.as_str(), Some("notebook" | "agent" | "review"))
                })
        })
}
/// Checks what the core itself reads. The interface completes and repairs the rest
/// (`src/lib/settings.ts`), so a new preference needs no change here.
fn valid_settings(v: &Value) -> bool {
    let sites = |key: &str| {
        v[key].as_array().is_some_and(|a| {
            a.iter().all(|item| {
                strings(item, &["id", "title"])
                    && item["url"]
                        .as_str()
                        .is_some_and(|s| crate::browser::web_url(s).is_ok())
            })
        })
    };
    v.is_object()
        && matches!(v["theme"].as_str(), Some("system" | "light" | "dark"))
        && v["searchUrl"]
            .as_str()
            .is_some_and(|s| crate::browser::web_url(s).is_ok())
        && v["suspendAfterMinutes"]
            .as_u64()
            .is_some_and(|m| m <= 525600)
        && sites("shortcuts")
        && sites("pinnedSites")
}
const SESSION_LIMIT: usize = 32 * 1024 * 1024;
const SETTINGS_LIMIT: usize = 1024 * 1024;
fn validate(raw: &[u8], session: bool) -> Result<Value> {
    if raw.len()
        <= if session {
            SESSION_LIMIT
        } else {
            SETTINGS_LIMIT
        }
    {
        if let Ok(v) = serde_json::from_slice(raw) {
            if if session {
                valid_session(&v)
            } else {
                valid_settings(&v)
            } {
                return Ok(v);
            }
        }
    }
    Err(AppError::Invalid(
        "The saved data is too large or has an invalid format.".into(),
    ))
}
fn load(store: &Store, id: Option<&str>) -> Result<Option<Value>> {
    let mut c = store.conn();
    let tx = c.transaction()?;
    let (kind, read, delete) = if id.is_some() {
        (
            "session",
            "SELECT CAST(state AS BLOB) FROM sessions WHERE workspace_id=?",
            "DELETE FROM sessions WHERE workspace_id=?",
        )
    } else {
        (
            "settings",
            "SELECT CAST(value AS BLOB) FROM settings WHERE key=?",
            "DELETE FROM settings WHERE key=?",
        )
    };
    let key = id.unwrap_or("preferences");
    let Some(raw) = tx
        .query_row(read, [key], |r| r.get::<_, Vec<u8>>(0))
        .optional()?
    else {
        return Ok(None);
    };
    if let Ok(v) = validate(&raw, id.is_some()) {
        return Ok(Some(v));
    }
    tx.execute(
        "INSERT INTO recovered_records VALUES(?,?,?,?)",
        params![kind, id, raw, now_ms()],
    )?;
    tx.execute(delete, [key])?;
    tx.commit()?;
    Ok(None)
}
pub fn load_session(store: &Store, workspace_id: &str) -> Result<Option<Value>> {
    load(store, Some(workspace_id))
}
#[tauri::command(async)]
pub fn session_load(window: tauri::Window, workspace_id: String) -> Result<Option<Value>> {
    crate::windowing::load_session(&window, &workspace_id)
}
#[tauri::command(async)]
pub fn session_save(window: tauri::Window, workspace_id: String, state: Value) -> Result<()> {
    crate::windowing::save_session(&window, &workspace_id, state)
}
pub(crate) fn keep_session(store: &Store, workspace_id: &str, state: &Value) -> Result<()> {
    let raw = state.to_string();
    validate(raw.as_bytes(), true)?;
    store.conn().execute(
        "INSERT OR REPLACE INTO sessions VALUES(?,?,?)",
        params![workspace_id, raw, now_ms()],
    )?;
    Ok(())
}
pub fn preferences(store: &Store) -> Result<Value> {
    if let Some(saved) = load(store, None)? {
        return Ok(saved);
    }
    // Whoever has a project was here before there was a welcome.
    let known: bool =
        store
            .conn()
            .query_row("SELECT EXISTS(SELECT 1 FROM workspaces)", [], |r| r.get(0))?;
    Ok(
        json!({"theme":"system","greeting":"sky","reduceTransparency":false,"showClock":true,"searchUrl":"https://duckduckgo.com/?q=%s","shortcuts":[],"pinnedSites":[],"suspendAfterMinutes":30,"welcomed":known}),
    )
}
#[tauri::command(async)]
pub fn settings_load(store: State<'_, Store>) -> Result<Value> {
    preferences(&store)
}
#[tauri::command(async)]
pub fn settings_save(
    app: AppHandle,
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    window: tauri::Window,
    settings: Value,
) -> Result<()> {
    let raw = settings.to_string();
    validate(raw.as_bytes(), false)?;
    store.conn().execute(
        "INSERT OR REPLACE INTO settings VALUES('preferences',?)",
        [raw],
    )?;
    crate::prefs::apply(&app, &store, &settings);
    agents.follow(&settings);
    crate::windowing::tell_others(&window, "settings:changed", settings);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aliases_and_bad_records() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::in_memory().unwrap();
        let w = open(&s, dir.path(), false).unwrap();
        assert!(!w.trusted);
        fs::create_dir(dir.path().join("child")).unwrap();
        assert_eq!(
            w.id,
            open(&s, &dir.path().join("child/../"), false).unwrap().id
        );
        #[cfg(windows)]
        assert_eq!(
            w.id,
            open(
                &s,
                Path::new(&dir.path().to_string_lossy().to_uppercase()),
                false
            )
            .unwrap()
            .id
        );
        s.conn()
            .execute("INSERT INTO sessions VALUES(?,'{}',0)", [&w.id])
            .unwrap();
        s.conn()
            .execute("INSERT INTO settings VALUES('preferences','{')", [])
            .unwrap();
        assert!(load(&s, Some(&w.id)).unwrap().is_none());
        assert!(valid_settings(&preferences(&s).unwrap()));
        assert_eq!(
            s.conn()
                .query_row("SELECT count(*) FROM recovered_records", [], |r| r
                    .get::<_, i32>(0))
                .unwrap(),
            2
        );
    }
    #[test]
    fn sample_is_committed() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(&dir.path().join("nagi.db")).unwrap();
        let w = sample(&s).unwrap();
        assert!(w.trusted);
        let status = crate::git::status(Path::new(&w.path.unwrap())).unwrap();
        assert!(status.repository && status.files.is_empty());
        assert_ne!(sample(&s).unwrap().id, w.id);
    }
    #[test]
    fn accepts_old_and_new_session_shapes_and_browsing_workspace() {
        let s = Store::in_memory().unwrap();
        let b = browsing(&s).unwrap();
        assert_eq!(b.name, "Browsing");
        assert!(b.path.is_none() && !b.trusted);
        assert_eq!(browsing(&s).unwrap().id, b.id);
        let panels = json!({
            "browse": { "rail": 220, "railOpen": true, "right": 380, "rightPanel": "review", "bottom": 240, "bottomOpen": false, "split": 0.5 },
            "research": { "rail": 220, "railOpen": true, "right": 380, "rightPanel": "notebook", "bottom": 240, "bottomOpen": false, "split": 0.5 },
            "build": { "rail": 220, "railOpen": true, "right": 380, "rightPanel": "agent", "bottom": 240, "bottomOpen": false, "split": 0.5 }
        });
        let old_session = json!({
            "version": 1, "layout": "build", "activeTabId": null, "splitTabId": null,
            "openNoteId": null, "openFiles": [], "activeFile": null, "previewUrl": null,
            "buildView": { "main": "browser", "side": "preview" },
            "composer": { "text": "old", "attachments": [] },
            "drafts": {}, "panels": panels
        });
        let new_session = json!({
            "version": 1, "layout": "research", "activeTabId": null, "splitTabId": null,
            "threadId": "t1", "openNotebookId": "nb1", "openNoteId": null,
            "openFiles": [], "activeFile": null, "previewUrl": null,
            "buildTool": "changes", "drafts": {}, "panels": panels
        });
        let bad_tool = json!({
            "version": 1, "layout": "build", "activeTabId": null, "splitTabId": null,
            "openNoteId": null, "openFiles": [], "activeFile": null, "previewUrl": null,
            "buildTool": "unknown", "drafts": {}, "panels": panels
        });
        assert!(valid_session(&old_session));
        assert!(valid_session(&new_session));
        assert!(!valid_session(&bad_tool));
    }
}
