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
pub(crate) fn row(r: &Row) -> rusqlite::Result<Workspace> {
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
    let w = {
        let conn = store.conn();
        let w = conn.query_row(
            "UPDATE workspaces SET last_opened_at=? WHERE id=? RETURNING *",
            params![now_ms(), id],
            row,
        )?;
        crate::spaces::entered(&conn, &id)?;
        w
    };
    crate::browser::activate(&app, window.label(), Some(id.clone()))?;
    crate::windowing::project_changed(&window, &id, follows == Some(true));
    // A window that had a terminal may have closed before it could end it.
    let shown = app.state::<crate::browser::Browser>().gate().shown();
    let terminals = terminals.inner().clone();
    std::thread::spawn(move || terminals.close_where(|project| !shown.contains(project)));
    crate::t3::projects_changed(&app);
    Ok(w)
}
#[tauri::command(async)]
pub fn workspace_set_trusted(
    app: AppHandle,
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
    crate::t3::projects_changed(&app);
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
            "SELECT * FROM workspaces WHERE id = ?1",
            [crate::spaces::usual_home(&conn)?],
            row,
        )
        .optional()?
    {
        return Ok(existing);
    }
    let now = now_ms();
    Ok(conn.query_row(
        "INSERT INTO workspaces 
         SELECT ?1,name,NULL,0,?2,?2 FROM spaces WHERE id='internet' RETURNING *",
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
    crate::t3::require_idle(&app, &id)?;
    crate::agent::forget(&store, &agents, &id)?;
    terminals.close_where(|project| project == id);
    crate::browser::forget(&app, &id)?;
    let path: Option<String> = {
        let conn = store.conn();
        // Asked again with the database held, so that no run slips in.
        crate::agent::require_idle(&agents, &id)?;
        let path = conn
            .query_row("SELECT path FROM workspaces WHERE id=?", [&id], |r| {
                r.get(0)
            })
            .optional()?
            .flatten();
        conn.execute("DELETE FROM workspaces WHERE id=?", [&id])?;
        crate::notes::sweep(&store, &conn);
        path
    };
    if let Some(path) = path {
        remove_sample_dir(&store.1, Path::new(&path));
    }
    crate::t3::projects_changed(&app);
    Ok(())
}

/// Puts a sample project's own folder into the Recycle Bin, because the person may have built in
/// it. Only one that lies directly inside `samples/`.
fn remove_sample_dir(data_dir: &Path, path: &Path) {
    let Ok(samples) = fs::canonicalize(data_dir.join("samples")) else {
        return;
    };
    let Ok(target) = fs::canonicalize(path) else {
        return;
    };
    if target.parent() == Some(samples.as_path()) && target.is_dir() {
        // A test leaves nothing in the bin of the person whose PC it runs on.
        let _ = if cfg!(test) {
            fs::remove_dir_all(&target).map_err(Into::into)
        } else {
            crate::files::move_to_recycle_bin(&crate::files::plain(&target))
        };
    }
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
fn try_git_init(dir: &Path) {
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
            c.creation_flags(0x0800_0000);
        }
        for (k, _) in std::env::vars_os() {
            if k.to_string_lossy().starts_with("GIT_") {
                c.env_remove(k);
            }
        }
        let ok = c
            .current_dir(dir)
            .args(["-c", "core.hooksPath=/dev/null"])
            .args(args)
            .output()
            .is_ok_and(|o| o.status.success());
        if !ok {
            return;
        }
    }
}

fn sample_block(
    id: &str,
    kind: crate::browser::BlockKind,
    level: Option<u8>,
    text: &str,
) -> crate::browser::PageBlock {
    crate::browser::PageBlock {
        id: id.into(),
        kind,
        level,
        text: text.into(),
    }
}

fn seed_sample(store: &Store, ws: &Workspace) -> Result<()> {
    let now = now_ms();
    let title = "Wrenmouth Harbour sill rules";
    let question = "When can a boat drawing 1.5 m cross the Wrenmouth Harbour sill?";
    let research = crate::research::create(
        store,
        &ws.id,
        title,
        question,
        crate::notes::Cover::cloth("teal", "wave"),
    )?;
    let _ = crate::research::update(
        store,
        &ws.id,
        &research.id,
        title,
        question,
        crate::research::ResearchStatus::Done,
        false,
    )?;

    let omitted = crate::browser::PageOmitted {
        truncated: false,
        frames: 0,
        fields: 0,
        scans: None,
        transcript: None,
    };
    let guide = crate::research::add_source(
        store,
        &ws.id,
        &research.id,
        crate::research::NewSource {
            kind: crate::research::SourceKind::File,
            url: None,
            path: Some("docs/guide.html".into()),
            note_id: None,
            title: "Wrenmouth Harbour guide".into(),
            text: crate::research::SourceText {
                captured_at: now,
                blocks: vec![
                    sample_block("p1", crate::browser::BlockKind::Heading, Some(2), "Arriving"),
                    sample_block(
                        "p2",
                        crate::browser::BlockKind::Paragraph,
                        None,
                        "Call the harbour office on VHF channel 12 when you pass the Kittiwake buoy. Approach with the white beacon just open of the chapel roof, and keep the green posts to starboard.",
                    ),
                    sample_block(
                        "p3",
                        crate::browser::BlockKind::Heading,
                        Some(2),
                        "Crossing the sill",
                    ),
                    sample_block(
                        "p4",
                        crate::browser::BlockKind::Paragraph,
                        None,
                        "A stone sill lies across the harbour mouth and holds water in the inner basin. A boat drawing 1.5 m or more may cross it only around high water: 4.6 m or higher gives 1 hour 30 minutes before to 1 hour 30 minutes after high water; 4.0 m to 4.5 m gives 45 minutes before to 45 minutes after; below 4.0 m, do not cross on that tide.",
                    ),
                    sample_block(
                        "p5",
                        crate::browser::BlockKind::Paragraph,
                        None,
                        "Harbour notices give each window as two clock times, such as 09:15 to 12:15, and say \"Sill closed\" for a high water that is too low. The gauge on the north pier shows the live depth over the sill; if it disagrees with the timetable, believe the gauge.",
                    ),
                    sample_block(
                        "p6",
                        crate::browser::BlockKind::Heading,
                        Some(2),
                        "Moorings and supplies",
                    ),
                    sample_block(
                        "p7",
                        crate::browser::BlockKind::Paragraph,
                        None,
                        "Visitors lie against the east wall, rafted no more than three deep. Fresh water is on the quay, diesel comes by can from the chandlery, and the harbour office is the small blue hut at the head of the east wall.",
                    ),
                ],
                omitted: omitted.clone(),
            },
        },
    )?;
    let readme = crate::research::add_source(
        store,
        &ws.id,
        &research.id,
        crate::research::NewSource {
            kind: crate::research::SourceKind::File,
            url: None,
            path: Some("README.md".into()),
            note_id: None,
            title: "Harbour timetable project notes".into(),
            text: crate::research::SourceText {
                captured_at: now,
                blocks: vec![
                    sample_block(
                        "p1",
                        crate::browser::BlockKind::Heading,
                        Some(1),
                        "Wrenmouth Harbour tides",
                    ),
                    sample_block(
                        "p2",
                        crate::browser::BlockKind::Paragraph,
                        None,
                        "A week of tides for an invented harbour. Plain HTML, CSS and JavaScript with no dependencies and no build step: open index.html, or serve the folder.",
                    ),
                    sample_block(
                        "p3",
                        crate::browser::BlockKind::Paragraph,
                        None,
                        "Next change: show the sill crossing window beside every high water on the timetable, following Crossing the sill in the harbour guide.",
                    ),
                ],
                omitted,
            },
        },
    )?;

    let _ = crate::research::add_highlight(
        store,
        &ws.id,
        &guide.source.id,
        &crate::research::Place {
            block_id: "p4".into(),
            start: 151,
            end_block_id: "p4".into(),
            end: 318,
        },
        "amber",
        "Core crossing windows to show on the timetable.",
    );

    let guide_url = format!("nagi:source/{}", guide.source.id);
    let readme_url = format!("nagi:source/{}", readme.source.id);
    let note = crate::notes::create(
        store,
        &ws.id,
        research.notebook_id.as_deref(),
        "Sill crossing windows",
        "Boats drawing 1.5 m or more can cross the Wrenmouth Harbour sill only around high water [^sill01]:\n\n\
         - **4.6 m or higher:** 1 hour 30 minutes before to 1 hour 30 minutes after high water\n\
         - **4.0 m to 4.5 m:** 45 minutes before to 45 minutes after high water\n\
         - **Below 4.0 m:** Sill closed\n\n\
         Notices show each window as two clock times (for example `09:15 to 12:15`), and the north pier gauge overrides the timetable [^gauge01].\n\n\
         Next step for Build: display each crossing window beside every high water in the timetable [^next01].",
        vec![
            crate::notes::PageSource {
                id: "sill01".into(),
                url: guide_url.clone(),
                title: "Wrenmouth Harbour guide".into(),
                captured_at: now,
                excerpt: Some(
                    "4.6 m or higher gives 1 hour 30 minutes before to 1 hour 30 minutes after high water; 4.0 m to 4.5 m gives 45 minutes before to 45 minutes after; below 4.0 m, do not cross on that tide."
                        .into(),
                ),
            },
            crate::notes::PageSource {
                id: "gauge01".into(),
                url: guide_url,
                title: "Wrenmouth Harbour guide".into(),
                captured_at: now,
                excerpt: Some(
                    "The gauge on the north pier shows the live depth over the sill; if it disagrees with the timetable, believe the gauge."
                        .into(),
                ),
            },
            crate::notes::PageSource {
                id: "next01".into(),
                url: readme_url,
                title: "Harbour timetable project notes".into(),
                captured_at: now,
                excerpt: Some(
                    "Show the sill crossing window beside every high water on the timetable."
                        .into(),
                ),
            },
        ],
    )?;

    let thread =
        crate::agent::threads::create_thread(store, &ws.id, crate::agent::threads::Origin::Browse)?;
    let _ = crate::agent::threads::rename_thread(store, &thread.id, "Try asking about the harbour");
    let mut draft = crate::agent::threads::ThreadDraft::empty("ask");
    draft.text = "Summarize when a boat drawing 1.5 m can cross the sill on this page.".into();
    let _ = crate::agent::threads::save_draft(store, &thread.id, &draft);
    let _ = crate::research::set_thread(store, &ws.id, &research.id, &thread.id);

    let panels = json!({
        "browse": { "rail": 220, "railOpen": true, "right": 380, "left": 380, "rightPanel": null, "otherPanel": null, "bottom": 240, "bottomOpen": false, "split": 0.5 },
        "research": { "rail": 220, "railOpen": true, "right": 380, "left": 380, "rightPanel": "notebook", "otherPanel": null, "bottom": 240, "bottomOpen": false, "split": 0.5 },
        "build": { "rail": 240, "railOpen": true, "right": 540, "left": 380, "rightPanel": null, "otherPanel": null, "bottom": 260, "bottomOpen": false, "split": 0.5 }
    });
    let talk = |tid: Option<&str>| json!({ "threadId": tid, "filter": "mode", "provider": null, "model": null, "effort": null });
    let initial = json!({
        "version": 1,
        "layout": "browse",
        "activeTabId": null,
        "splitTabId": null,
        "talks": { "browse": talk(Some(&thread.id)), "research": talk(Some(&thread.id)), "build": talk(None) },
        "openNotebookId": research.notebook_id,
        "openNoteId": note.id,
        "notebookFull": false,
        "research": { "id": research.id, "view": "desk", "sourceId": guide.source.id, "beside": [], "list": "sources" },
        "openFiles": ["index.html"],
        "activeFile": "index.html",
        "previewUrl": null,
        "drafts": {},
        "aside": [],
        "buildTool": "preview",
        "buildFrames": {},
        "youTime": null,
        "panels": panels
    });
    let _ = keep_session(store, &ws.id, &initial);
    Ok(())
}

fn sample(store: &Store) -> Result<Workspace> {
    sample_with_git(store, true)
}

fn sample_with_git(store: &Store, init_git: bool) -> Result<Workspace> {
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
    // Git is optional so someone without Git installed can still try the sample project.
    if init_git {
        try_git_init(&dir);
    }
    let ws = open(store, &dir, true)?;
    // Most tests begin with a project that has nothing in it.
    if std::env::var_os("NAGI_PLAIN_SAMPLE").is_none_or(|plain| plain.is_empty()) {
        seed_sample(store, &ws)?;
    }
    Ok(ws)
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
                    Some("browser" | "files" | "editor" | "changes" | "terminal" | "preview")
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
        json!({"theme":"system","greeting":"sky","reduceTransparency":false,"showClock":true,"searchUrl":"https://duckduckgo.com/?q=%s","shortcuts":[],"pinnedSites":[],"suspendAfterMinutes":30,"welcomed":known,"general":{"askHintSeen":known}}),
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
    use std::path::PathBuf;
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
    fn sample_is_committed_and_seeded_and_works_without_git() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(&dir.path().join("nagi.db")).unwrap();
        let w = sample(&s).unwrap();
        assert!(w.trusted);
        let ws_path = PathBuf::from(w.path.as_ref().unwrap());
        let status = crate::git::status(&ws_path).unwrap();
        assert!(status.repository && status.files.is_empty());

        let research = crate::research::list(&s, &w.id).unwrap();
        assert_eq!(research.len(), 1);
        assert_eq!(research[0].status, crate::research::ResearchStatus::Done);
        assert_eq!(research[0].sources, 2);
        let sources = crate::research::sources(&s, &w.id, Some(&research[0].id)).unwrap();
        assert!(sources.iter().all(|src| src.characters > 100));
        let notes = crate::notes::list(&s, &w.id, None).unwrap();
        assert_eq!(notes.len(), 1);
        assert!(!notes[0].sources.is_empty());

        let no_git = sample_with_git(&s, false).unwrap();
        assert_ne!(no_git.id, w.id);
        let no_git_path = PathBuf::from(no_git.path.as_ref().unwrap());
        assert!(no_git_path.join("index.html").is_file());
        assert!(!no_git_path.join(".git").exists());

        remove_sample_dir(&s.1, &no_git_path);
        assert!(!no_git_path.exists());
    }
    #[test]
    fn accepts_old_and_new_session_shapes_and_browsing_workspace() {
        let s = Store::in_memory().unwrap();
        let b = browsing(&s).unwrap();
        assert_eq!(b.name, "Internet");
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
