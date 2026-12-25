//! Built-in blocking of ads and trackers. The engine lives here; pages never
//! talk to it. See docs/SECURITY.md for the addresses Nagi asks.
mod engine;
mod http;
mod lists;
#[cfg(windows)]
pub mod webview;

pub use engine::{Compiled, Decision, ListInfo};
pub use lists::{info as list_info, CATALOG};

use crate::{
    error::Result,
    store::{now_ms, Store},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, RwLock,
    },
    time::Instant,
};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::UI_WEBVIEW;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShieldStatus {
    pub on: bool,
    pub ready: bool,
    pub lists: Vec<ListInfo>,
    pub custom: String,
    pub sites_off: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageShield {
    pub tab_id: String,
    pub url: String,
    pub blocked: u32,
    pub on: bool,
    pub site_on: bool,
}

pub struct Shield {
    data: PathBuf,
    engine: RwLock<Option<Arc<Compiled>>>,
    on: AtomicBool,
    ready: AtomicBool,
    sites_off: RwLock<HashSet<String>>,
    pages: RwLock<HashMap<String, PageCount>>,
}

#[derive(Default, Clone)]
struct PageCount {
    url: String,
    blocked: u32,
}

impl Shield {
    /// Leaves list loading to the background thread (`start`) so opening the window never waits.
    pub fn open(data: &Path) -> Self {
        Self {
            data: data.to_owned(),
            engine: RwLock::new(None),
            on: AtomicBool::new(true),
            ready: AtomicBool::new(false),
            sites_off: RwLock::new(HashSet::new()),
            pages: RwLock::new(HashMap::new()),
        }
    }

    pub fn data(&self) -> &Path {
        &self.data
    }

    pub fn engine(&self) -> Arc<Compiled> {
        if let Some(engine) = self
            .engine
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            return engine.clone();
        }
        let mut slot = self.engine.write().unwrap_or_else(|e| e.into_inner());
        if let Some(engine) = slot.as_ref() {
            return engine.clone();
        }
        let compiled = load_compiled(&self.data).unwrap_or_else(Compiled::builtin);
        let arc = Arc::new(compiled);
        *slot = Some(arc.clone());
        arc
    }

    pub fn set_engine(&self, compiled: Compiled) {
        *self.engine.write().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(compiled));
        self.ready.store(true, Ordering::Relaxed);
    }

    pub fn on(&self) -> bool {
        self.on.load(Ordering::Relaxed)
    }

    pub fn set_on(&self, on: bool) {
        self.on.store(on, Ordering::Relaxed);
    }

    pub fn site_blocked(&self, origin: &str) -> bool {
        if !self.on() {
            return false;
        }
        !self
            .sites_off
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .contains(origin)
    }

    pub fn set_site_off(&self, origin: String, off: bool) {
        let mut set = self.sites_off.write().unwrap_or_else(|e| e.into_inner());
        if off {
            set.insert(origin);
        } else {
            set.remove(&origin);
        }
    }

    pub fn sites_off(&self) -> Vec<String> {
        let mut rows: Vec<_> = self
            .sites_off
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect();
        rows.sort();
        rows
    }

    pub fn replace_sites_off(&self, origins: HashSet<String>) {
        *self.sites_off.write().unwrap_or_else(|e| e.into_inner()) = origins;
    }

    pub fn note_page(&self, tab_id: &str, url: &str) {
        let mut pages = self.pages.write().unwrap_or_else(|e| e.into_inner());
        let entry = pages.entry(tab_id.to_owned()).or_default();
        entry.url = url.to_owned();
        entry.blocked = 0;
    }

    pub fn note_block(&self, tab_id: &str) -> u32 {
        let mut pages = self.pages.write().unwrap_or_else(|e| e.into_inner());
        let entry = pages.entry(tab_id.to_owned()).or_default();
        entry.blocked = entry.blocked.saturating_add(1);
        entry.blocked
    }

    pub fn page(&self, tab_id: &str) -> PageShield {
        let pages = self.pages.read().unwrap_or_else(|e| e.into_inner());
        let entry = pages.get(tab_id).cloned().unwrap_or_default();
        let origin = crate::site::normalize_origin(&entry.url).unwrap_or_default();
        PageShield {
            tab_id: tab_id.to_owned(),
            url: entry.url,
            blocked: entry.blocked,
            on: self.on(),
            site_on: origin.is_empty() || self.site_blocked(&origin),
        }
    }

    pub fn forget_page(&self, tab_id: &str) {
        self.pages
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(tab_id);
    }
}

fn load_compiled(data: &Path) -> Option<Compiled> {
    let path = lists::engine_path(data);
    let meta = fs::metadata(&path).ok()?;
    if meta.len() > 64 * 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    Compiled::deserialize(&bytes)
}

pub fn rebuild(data: &Path) -> Compiled {
    let lists = lists::texts_for_engine(data);
    let compiled = Compiled::from_lists(&lists);
    let _ = fs::create_dir_all(lists::shield_dir(data));
    let _ = lists::write_atomic(&lists::engine_path(data), &compiled.serialize());
    compiled
}

pub fn forget_in(app: &AppHandle, id: &str) {
    if let Some(shield) = app.try_state::<Shield>() {
        shield.forget_page(id);
    }
}

/// Loads lists in the background so the window is no slower to appear.
pub fn start(app: AppHandle) {
    let data = app.state::<Store>().1.clone();
    let app_bg = app.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        if app_bg.try_state::<Shield>().is_none() {
            return;
        }
        let _ = fs::create_dir_all(lists::shield_dir(&data));
        let cached = load_compiled(&data);
        let had_cache = cached.is_some();
        if let Some(shield) = app_bg.try_state::<Shield>() {
            shield.set_engine(cached.unwrap_or_else(Compiled::builtin));
        }
        let fetched = lists::update(&data, false).unwrap_or(0);
        if fetched > 0 || !had_cache {
            let compiled = rebuild(&data);
            if let Some(shield) = app_bg.try_state::<Shield>() {
                shield.set_engine(compiled);
            }
        }
        let ms = started.elapsed().as_millis();
        let _ = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(lists::shield_dir(&data).join("start.log"))
            .and_then(|mut file| {
                use std::io::Write;
                writeln!(
                    file,
                    "background {ms} ms cached={had_cache} fetched={fetched} at {}",
                    now_ms()
                )
            });
        let _ = app_bg.emit_to(UI_WEBVIEW, "shield:ready", ());
    });
}

pub fn load_prefs(store: &Store, shield: &Shield) {
    let stored = store
        .conn()
        .query_row("SELECT on_flag FROM shield_switch WHERE id = 1", [], |r| {
            r.get::<_, i64>(0)
        })
        .ok();
    let on = if let Some(flag) = stored {
        flag != 0
    } else if let Ok(value) = crate::workspace::preferences(store) {
        value
            .get("privacy")
            .and_then(|p| p.get("shield"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true)
    } else {
        true
    };
    shield.set_on(on);
    if let Ok(rows) = list_sites_off(store) {
        shield.replace_sites_off(rows.into_iter().collect());
    }
}

pub fn store_switch(store: &Store, on: bool) -> Result<()> {
    store.conn().execute(
        "INSERT INTO shield_switch (id, on_flag) VALUES (1, ?1)
         ON CONFLICT(id) DO UPDATE SET on_flag = excluded.on_flag",
        [if on { 1 } else { 0 }],
    )?;
    Ok(())
}

pub fn list_sites_off(store: &Store) -> Result<Vec<String>> {
    let conn = store.conn();
    let mut stmt = match conn.prepare("SELECT origin FROM shield_sites_off ORDER BY origin") {
        Ok(s) => s,
        Err(_) => return Ok(Vec::new()),
    };
    let rows = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(rows)
}

pub fn set_site_off_store(store: &Store, origin: &str, off: bool) -> Result<String> {
    let origin = crate::site::normalize_origin(origin)?;
    if off {
        store.conn().execute(
            "INSERT INTO shield_sites_off (origin, updated_at) VALUES (?1, ?2)
             ON CONFLICT(origin) DO UPDATE SET updated_at = excluded.updated_at",
            rusqlite::params![origin, crate::store::now_ms()],
        )?;
    } else {
        store
            .conn()
            .execute("DELETE FROM shield_sites_off WHERE origin = ?1", [&origin])?;
    }
    Ok(origin)
}

#[tauri::command]
pub fn shield_status(store: State<'_, Store>, shield: State<'_, Shield>) -> ShieldStatus {
    ShieldStatus {
        on: shield.on(),
        ready: shield.ready.load(Ordering::Relaxed),
        lists: lists::info(shield.data()),
        custom: lists::load_custom(shield.data()),
        sites_off: list_sites_off(&store).unwrap_or_default(),
    }
}

#[tauri::command]
pub fn shield_page(tab_id: String, shield: State<'_, Shield>) -> PageShield {
    shield.page(&tab_id)
}

#[tauri::command]
pub fn shield_set_on(
    app: AppHandle,
    store: State<'_, Store>,
    shield: State<'_, Shield>,
    on: bool,
) -> Result<ShieldStatus> {
    shield.set_on(on);
    store_switch(&store, on)?;
    let mut saved = crate::workspace::preferences(&store)?;
    if let Some(privacy) = saved.get_mut("privacy").and_then(|v| v.as_object_mut()) {
        privacy.insert("shield".into(), serde_json::json!(on));
    } else if let Some(root) = saved.as_object_mut() {
        root.insert("privacy".into(), serde_json::json!({ "shield": on }));
    }
    store.conn().execute(
        "INSERT OR REPLACE INTO settings VALUES('preferences',?)",
        [saved.to_string()],
    )?;
    Ok(shield_status(store, shield).tap_emit(&app))
}

trait TapEmit {
    fn tap_emit(self, app: &AppHandle) -> Self;
}
impl TapEmit for ShieldStatus {
    fn tap_emit(self, app: &AppHandle) -> Self {
        let _ = app.emit_to(UI_WEBVIEW, "shield:changed", &self);
        self
    }
}

#[tauri::command]
pub fn shield_set_site(
    app: AppHandle,
    store: State<'_, Store>,
    shield: State<'_, Shield>,
    origin: String,
    on: bool,
) -> Result<ShieldStatus> {
    let origin = set_site_off_store(&store, &origin, !on)?;
    shield.set_site_off(origin, !on);
    Ok(shield_status(store, shield).tap_emit(&app))
}

#[tauri::command(async)]
pub fn shield_set_custom(
    app: AppHandle,
    store: State<'_, Store>,
    shield: State<'_, Shield>,
    text: String,
) -> Result<ShieldStatus> {
    lists::save_custom(shield.data(), &text)?;
    shield.set_engine(rebuild(shield.data()));
    Ok(shield_status(store, shield).tap_emit(&app))
}

#[tauri::command(async)]
pub fn shield_update(
    app: AppHandle,
    store: State<'_, Store>,
    shield: State<'_, Shield>,
) -> Result<ShieldStatus> {
    lists::update(shield.data(), true)?;
    shield.set_engine(rebuild(shield.data()));
    Ok(shield_status(store, shield).tap_emit(&app))
}

#[cfg(test)]
mod tests;
