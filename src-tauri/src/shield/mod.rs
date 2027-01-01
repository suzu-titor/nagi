//! Mist: built-in blocking of ads and trackers. The engine lives here; pages never
//! talk to it. See docs/SECURITY.md for the addresses Nagi asks.
mod engine;
mod helpers;
mod http;
mod lists;
pub mod tally;
#[cfg(windows)]
#[cfg_attr(feature = "cef", path = "../cef/mist.rs")]
pub mod webview;

pub use engine::{Compiled, Decision, ListInfo};
pub use lists::{info as list_info, CATALOG};

use crate::{
    error::{AppError, Result},
    store::Store,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, RwLock,
    },
};
use tauri::{AppHandle, Manager, State};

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
    /// Whether the rules came from the lists of an earlier start.
    cached: AtomicBool,
    /// Lists are being fetched. One at a time is enough.
    updating: AtomicBool,
    /// New rules are made one after another, each from what is on disk by then.
    making: Mutex<()>,
    sites_off: RwLock<HashSet<String>>,
    pages: RwLock<HashMap<String, PageCount>>,
    pub tally: tally::Tally,
    /// Pages whose latest number is about to be told.
    telling: Mutex<HashSet<String>>,
}

#[derive(Default)]
struct PageCount {
    url: String,
    blocked: u32,
    trackers: tally::Counts,
}

impl Shield {
    /// Leaves list loading to the background thread (`start`) so opening the window never waits.
    pub fn open(data: &Path) -> Self {
        Self {
            data: data.to_owned(),
            engine: RwLock::new(None),
            on: AtomicBool::new(true),
            ready: AtomicBool::new(false),
            cached: AtomicBool::new(false),
            updating: AtomicBool::new(false),
            making: Mutex::new(()),
            sites_off: RwLock::new(HashSet::new()),
            pages: RwLock::new(HashMap::new()),
            tally: tally::Tally::default(),
            telling: Mutex::new(HashSet::new()),
        }
    }

    pub fn data(&self) -> &Path {
        &self.data
    }

    /// The rules. Whoever comes first reads them, and anyone else waits for that one reading:
    /// a page is never let through because it was quicker than the lists.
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
        let saved = load_compiled(&self.data);
        self.cached.store(saved.is_some(), Ordering::Relaxed);
        let engine = Arc::new(saved.unwrap_or_else(|| {
            // Rules that an earlier Nagi made are made anew from the same lists.
            if lists::load_cached(&self.data).is_empty() {
                Compiled::builtin()
            } else {
                self.cached.store(true, Ordering::Relaxed);
                rebuild(&self.data)
            }
        }));
        *slot = Some(engine.clone());
        self.ready.store(true, Ordering::Relaxed);
        engine
    }

    /// Makes the rules again from the saved lists and the person's own rules.
    pub fn remake(&self) {
        let _turn = self.making.lock().unwrap_or_else(|e| e.into_inner());
        self.set_engine(rebuild(&self.data));
        self.cached.store(true, Ordering::Relaxed);
    }

    pub fn set_engine(&self, compiled: Compiled) {
        *self.engine.write().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(compiled));
        self.ready.store(true, Ordering::Relaxed);
    }

    /// Whether a window that a page wants to open is only there for an ad.
    pub fn stops_window(&self, url: &str, page: &str) -> bool {
        let origin = crate::site::normalize_origin(page).unwrap_or_default();
        self.site_blocked(&origin)
            && self.engine().decide(url, page, "popup", "GET", false) != Decision::Allow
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
        entry.trackers.clear();
    }

    pub fn note_block(&self, tab_id: &str, tracker: &str) -> u32 {
        let mut pages = self.pages.write().unwrap_or_else(|e| e.into_inner());
        let entry = pages.entry(tab_id.to_owned()).or_default();
        entry.blocked = entry.blocked.saturating_add(1);
        tally::count_on_page(&mut entry.trackers, tracker);
        entry.blocked
    }

    pub fn page(&self, tab_id: &str) -> PageShield {
        let pages = self.pages.read().unwrap_or_else(|e| e.into_inner());
        let (url, blocked) = pages
            .get(tab_id)
            .map(|p| (p.url.clone(), p.blocked))
            .unwrap_or_default();
        drop(pages);
        let origin = crate::site::normalize_origin(&url).unwrap_or_default();
        PageShield {
            tab_id: tab_id.to_owned(),
            url,
            blocked,
            on: self.on(),
            site_on: origin.is_empty() || self.site_blocked(&origin),
        }
    }

    /// The address of a page, without counting what was stopped on it.
    pub fn page_url(&self, tab_id: &str) -> String {
        let pages = self.pages.read().unwrap_or_else(|e| e.into_inner());
        pages.get(tab_id).map(|p| p.url.clone()).unwrap_or_default()
    }

    fn page_trackers(&self, tab_id: &str) -> (tally::Counts, u32) {
        let pages = self.pages.read().unwrap_or_else(|e| e.into_inner());
        pages
            .get(tab_id)
            .map(|p| (p.trackers.clone(), p.blocked))
            .unwrap_or_default()
    }

    /// True for whoever should tell the number, false while somebody is about to.
    pub fn tell(&self, tab_id: &str) -> bool {
        self.telling
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(tab_id.to_owned())
    }

    pub fn told(&self, tab_id: &str) {
        self.telling
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(tab_id);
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
    Compiled::deserialize(&bytes, helpers::load(data))
}

pub fn rebuild(data: &Path) -> Compiled {
    let lists = lists::texts_for_engine(data);
    let compiled = Compiled::from_lists(&lists, helpers::load(data));
    let _ = fs::create_dir_all(lists::shield_dir(data));
    let _ = lists::write_atomic(&lists::engine_path(data), &compiled.serialize());
    // The rules as an earlier Nagi kept them.
    let _ = fs::remove_file(lists::shield_dir(data).join("engine.bin"));
    compiled
}

pub fn forget_in(app: &AppHandle, id: &str) {
    if let Some(shield) = app.try_state::<Shield>() {
        shield.forget_page(id);
    }
}

/// Reads the rules away from the window, then fetches lists that are missing or a day old.
/// Someone who has turned blocking off asks nobody for anything.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let Some(shield) = app.try_state::<Shield>() else {
            return;
        };
        if !shield.on() || shield.updating.swap(true, Ordering::AcqRel) {
            return;
        }
        shield.engine();
        let fetched = lists::update(&shield.data, false, || shield.on()).unwrap_or(0);
        if fetched > 0 || !shield.cached.load(Ordering::Relaxed) {
            shield.remake();
        }
        shield.updating.store(false, Ordering::Release);
        crate::windowing::tell(&app, "shield:ready", ());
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

/// What Mist stopped on a page and in the last thirty days.
#[tauri::command(async)]
pub fn shield_report(
    store: State<'_, Store>,
    shield: State<'_, Shield>,
    tab_id: Option<String>,
) -> Result<tally::Report> {
    shield.tally.write(&store)?;
    let (page, stopped) = tab_id
        .map(|id| shield.page_trackers(&id))
        .unwrap_or_default();
    tally::report(&store, page, stopped)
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
    start(app.clone());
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
    // Every window has the settings, and saves all of them when one changes. With the old answer
    // in it, the next change of anything would turn this back.
    crate::windowing::tell(&app, "settings:changed", saved);
    Ok(shield_status(store, shield).tap_emit(&app))
}

trait TapEmit {
    fn tap_emit(self, app: &AppHandle) -> Self;
}
impl TapEmit for ShieldStatus {
    fn tap_emit(self, app: &AppHandle) -> Self {
        crate::windowing::tell(app, "shield:changed", &self);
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
    shield.remake();
    Ok(shield_status(store, shield).tap_emit(&app))
}

#[tauri::command(async)]
pub fn shield_update(
    app: AppHandle,
    store: State<'_, Store>,
    shield: State<'_, Shield>,
) -> Result<ShieldStatus> {
    if !shield.on() {
        return Err(AppError::Invalid(
            "Turn Mist on before fetching its lists.".into(),
        ));
    }
    lists::update(shield.data(), true, || shield.on())?;
    shield.remake();
    Ok(shield_status(store, shield).tap_emit(&app))
}

#[cfg(test)]
mod tests;
