//! Typed access to saved settings JSON and immediate application of live changes.
use crate::{error::Result, passwords::Keeper, store::Store};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};
use tauri::{AppHandle, Manager, State};

pub const DEFAULT_SUSPEND_MINUTES: u64 = 30;
pub const MAX_SUSPEND_MINUTES: u64 = 525_600;
pub const DEFAULT_HISTORY_DAYS: u32 = 90;
pub const MAX_HISTORY_DAYS: u32 = 3_650;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum StartupMode {
    #[default]
    Greeting,
    Resume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum TrackingLevel {
    Off,
    Basic,
    #[default]
    Balanced,
    Strict,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeneralPrefs {
    pub startup: StartupMode,
    pub restore_tabs: bool,
    pub downloads: Option<String>,
    pub ask_where_to_save: bool,
}

impl Default for GeneralPrefs {
    fn default() -> Self {
        Self {
            startup: StartupMode::Greeting,
            restore_tabs: true,
            downloads: None,
            ask_where_to_save: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrivacyPrefs {
    pub history: bool,
    pub history_days: u32,
    pub tracking: TrackingLevel,
    pub clear_on_close: bool,
    pub shield: bool,
    /// Checks addresses and downloads with Microsoft SmartScreen.
    pub smart_screen: bool,
    /// Who keeps the passwords.
    pub passwords: Keeper,
}

impl Default for PrivacyPrefs {
    fn default() -> Self {
        Self {
            history: true,
            history_days: DEFAULT_HISTORY_DAYS,
            tracking: TrackingLevel::Balanced,
            clear_on_close: false,
            shield: true,
            smart_screen: false,
            passwords: Keeper::None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformancePrefs {
    pub save_memory: bool,
    pub hardware_acceleration: bool,
}

impl Default for PerformancePrefs {
    fn default() -> Self {
        Self {
            save_memory: true,
            hardware_acceleration: true,
        }
    }
}

/// The native-relevant subset of saved settings, always complete and in range.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prefs {
    pub suspend_after_minutes: u64,
    pub general: GeneralPrefs,
    pub privacy: PrivacyPrefs,
    pub performance: PerformancePrefs,
    /// How large pages are unless the person chose otherwise for a site, in percent.
    pub page_zoom: u32,
    /// False only while the welcome of a first start is not finished.
    pub welcomed: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            suspend_after_minutes: DEFAULT_SUSPEND_MINUTES,
            general: GeneralPrefs::default(),
            privacy: PrivacyPrefs::default(),
            performance: PerformancePrefs::default(),
            page_zoom: 100,
            welcomed: true,
        }
    }
}

fn non_empty_string(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn bool_or(v: Option<&Value>, default: bool) -> bool {
    v.and_then(Value::as_bool).unwrap_or(default)
}

impl Prefs {
    /// Parses settings JSON saved by any version, repairing missing or invalid fields.
    pub fn from_json(saved: &Value) -> Self {
        let Some(root) = saved.as_object() else {
            return Self::default();
        };
        let suspend_after_minutes = root
            .get("suspendAfterMinutes")
            .and_then(|v| {
                v.as_u64().or_else(|| {
                    v.as_f64()
                        .filter(|f| f.is_finite() && *f >= 0.0)
                        .map(|f| f as u64)
                })
            })
            .unwrap_or(DEFAULT_SUSPEND_MINUTES)
            .min(MAX_SUSPEND_MINUTES);

        let general = match root.get("general").and_then(Value::as_object) {
            Some(g) => GeneralPrefs {
                startup: match g.get("startup").and_then(Value::as_str) {
                    Some("resume") => StartupMode::Resume,
                    _ => StartupMode::Greeting,
                },
                restore_tabs: bool_or(g.get("restoreTabs"), true),
                downloads: non_empty_string(g.get("downloads")),
                ask_where_to_save: bool_or(g.get("askWhereToSave"), false),
            },
            None => GeneralPrefs::default(),
        };

        let privacy = match root.get("privacy").and_then(Value::as_object) {
            Some(p) => PrivacyPrefs {
                history: bool_or(p.get("history"), true),
                history_days: p
                    .get("historyDays")
                    .and_then(|v| {
                        v.as_u64().or_else(|| {
                            v.as_f64()
                                .filter(|f| f.is_finite() && *f >= 0.0)
                                .map(|f| f.round() as u64)
                        })
                    })
                    .unwrap_or(u64::from(DEFAULT_HISTORY_DAYS))
                    .min(u64::from(MAX_HISTORY_DAYS)) as u32,
                tracking: match p.get("tracking").and_then(Value::as_str) {
                    Some("off") => TrackingLevel::Off,
                    Some("basic") => TrackingLevel::Basic,
                    Some("strict") => TrackingLevel::Strict,
                    _ => TrackingLevel::Balanced,
                },
                clear_on_close: bool_or(p.get("clearOnClose"), false),
                shield: bool_or(p.get("shield"), true),
                smart_screen: bool_or(p.get("smartScreen"), false),
                passwords: Keeper::parse(p.get("passwords").and_then(Value::as_str)),
            },
            None => PrivacyPrefs::default(),
        };

        let performance = match root.get("performance").and_then(Value::as_object) {
            Some(perf) => PerformancePrefs {
                save_memory: bool_or(perf.get("saveMemory"), true),
                hardware_acceleration: bool_or(perf.get("hardwareAcceleration"), true),
            },
            None => PerformancePrefs::default(),
        };

        let page_zoom = root
            .get("pages")
            .and_then(|pages| pages.get("zoom"))
            .and_then(Value::as_f64)
            .map_or(100, |z| {
                (crate::browser::whole(z / 100.0) * 100.0).round() as u32
            });

        Self {
            suspend_after_minutes,
            general,
            privacy,
            performance,
            page_zoom,
            welcomed: bool_or(root.get("welcomed"), true),
        }
    }

    pub fn load(store: &Store) -> Self {
        crate::workspace::preferences(store)
            .map(|v| Self::from_json(&v))
            .unwrap_or_default()
    }
}

/// Live settings cache plus startup facts read before any webview exists.
pub struct PrefsState {
    current: RwLock<Prefs>,
    hardware_acceleration_active: bool,
    smart_screen_active: bool,
    pages_browser_args: Option<String>,
    launch_urls: Vec<String>,
}

impl PrefsState {
    pub fn new(initial: Prefs, launch_urls: Vec<String>, existing_env: Option<&str>) -> Self {
        let hardware_acceleration_active = initial.performance.hardware_acceleration;
        // A preference saved with WebView2 does not give Chromium SmartScreen.
        let smart_screen_active = !crate::engine::CHROMIUM && initial.privacy.smart_screen;
        let pages_browser_args = browser_args(
            hardware_acceleration_active,
            smart_screen_active,
            existing_env,
        );
        Self {
            current: RwLock::new(initial),
            hardware_acceleration_active,
            smart_screen_active,
            pages_browser_args,
            launch_urls,
        }
    }

    fn read_lock(&self) -> RwLockReadGuard<'_, Prefs> {
        self.current.read().unwrap_or_else(|e| e.into_inner())
    }

    fn write_lock(&self) -> RwLockWriteGuard<'_, Prefs> {
        self.current.write().unwrap_or_else(|e| e.into_inner())
    }

    pub fn get(&self) -> Prefs {
        self.read_lock().clone()
    }

    pub fn hardware_acceleration_active(&self) -> bool {
        self.hardware_acceleration_active
    }

    pub fn smart_screen_active(&self) -> bool {
        self.smart_screen_active
    }

    /// Exact additional browser arguments shared by every webview in the `pages` data folder.
    /// Frozen at startup so WebView2 never rejects a second webview with 0x8007139F.
    /// Returns `None` when SmartScreen is off and hardware acceleration is on (wry's defaults).
    pub fn pages_browser_args(&self) -> Option<&str> {
        self.pages_browser_args.as_deref()
    }

    pub fn launch_urls(&self) -> Vec<String> {
        self.launch_urls.clone()
    }

    /// Replaces cached preferences and returns `(previous, next)`.
    pub fn replace(&self, next: Prefs) -> (Prefs, Prefs) {
        let mut guard = self.write_lock();
        let prev = std::mem::replace(&mut *guard, next.clone());
        (prev, next)
    }
}

/// Default WebView2 arguments that wry passes when no custom args are provided.
const WRY_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
/// Features wry disables to suppress mini-menus; SmartScreen is omitted when opted in.
const BASE_DISABLED_FEATURES: &[&str] = &["msWebOOUI", "msPdfOOUI"];
const SMARTSCREEN_FEATURE: &str = "msSmartScreenProtection";

/// Computes WebView2 additional browser arguments when SmartScreen is off:
/// returns `None` when hardware acceleration is on (leaving wry defaults untouched).
fn browser_args_for_hw_accel(
    hardware_acceleration: bool,
    existing_env: Option<&str>,
) -> Option<String> {
    if hardware_acceleration {
        return None;
    }
    let base = existing_env
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(WRY_DEFAULT_ARGS);
    if base.split_whitespace().any(|tok| tok == "--disable-gpu") {
        Some(base.to_owned())
    } else {
        Some(format!("{base} --disable-gpu"))
    }
}

/// Splits a WebView2 argument string into whitespace-delimited tokens while keeping
/// quoted values (such as `--host-resolver-rules="..."`) intact.
fn split_args(raw: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for ch in raw.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                current.push(ch);
            }
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn merge_browser_args(
    hardware_acceleration: bool,
    smart_screen: bool,
    existing_env: Option<&str>,
) -> String {
    let mut needed: Vec<&str> = BASE_DISABLED_FEATURES.to_vec();
    if !smart_screen {
        needed.push(SMARTSCREEN_FEATURE);
    }

    let mut tokens = existing_env
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(split_args)
        .unwrap_or_default();

    let mut merged_disable = false;
    for tok in &mut tokens {
        if let Some(rest) = tok.strip_prefix("--disable-features=") {
            let mut features: Vec<String> = rest
                .split(',')
                .map(str::trim)
                .filter(|f| !f.is_empty())
                .map(str::to_owned)
                .collect();
            for feat in &needed {
                if !features.iter().any(|f| f == feat) {
                    features.push((*feat).to_owned());
                }
            }
            *tok = format!("--disable-features={}", features.join(","));
            merged_disable = true;
            break;
        }
    }
    if !merged_disable {
        tokens.push(format!("--disable-features={}", needed.join(",")));
    }

    if !hardware_acceleration && !tokens.iter().any(|t| t == "--disable-gpu") {
        tokens.push("--disable-gpu".to_owned());
    }

    tokens.join(" ")
}

/// Computes WebView2 additional browser arguments for the `pages` webview environment.
/// When `smart_screen` is false (default), matches wry/hw-accel defaults exactly.
pub fn browser_args(
    hardware_acceleration: bool,
    smart_screen: bool,
    existing_env: Option<&str>,
) -> Option<String> {
    if !smart_screen {
        return browser_args_for_hw_accel(hardware_acceleration, existing_env);
    }
    Some(merge_browser_args(
        hardware_acceleration,
        true,
        existing_env,
    ))
}

/// Computes WebView2 additional browser arguments for the `ui` webview.
/// Keeps SmartScreen off for `ui` even when `pages` has opted in.
pub fn ui_browser_args(
    hardware_acceleration: bool,
    pages_smart_screen: bool,
    existing_env: Option<&str>,
) -> Option<String> {
    if !pages_smart_screen {
        return browser_args_for_hw_accel(hardware_acceleration, existing_env);
    }
    Some(merge_browser_args(
        hardware_acceleration,
        false,
        existing_env,
    ))
}

/// Extracts validated http(s) URLs from process arguments, ignoring flags and internal hosts.
pub fn parse_launch_urls<I, S>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = Vec::new();
    for raw in args.into_iter().skip(1) {
        let s = raw.as_ref().trim();
        if s.is_empty() || s.starts_with('-') {
            continue;
        }
        if let Ok(url) = crate::browser::web_url(s) {
            let clean: String = url.into();
            if !out.contains(&clean) {
                out.push(clean);
            }
        }
    }
    out
}

/// Applies saved settings immediately after `settings_save` persists them.
pub fn apply(app: &AppHandle, store: &Store, saved: &Value) {
    let next = Prefs::from_json(saved);
    let prev = if let Some(state) = app.try_state::<PrefsState>() {
        state.replace(next.clone()).0
    } else {
        Prefs::default()
    };

    if prev.privacy.history_days != next.privacy.history_days && next.privacy.history_days > 0 {
        let _ = crate::history::expire(store, next.privacy.history_days);
    }
    if prev.privacy.passwords != next.privacy.passwords || prev.welcomed != next.welcomed {
        crate::passwords::follow(app, next.privacy.passwords);
    }
    if prev.privacy.tracking != next.privacy.tracking {
        let _ = crate::site::apply_tracking_if_live(app, next.privacy.tracking);
    }
    if let Some(on) = saved
        .get("privacy")
        .and_then(|p| p.get("shield"))
        .and_then(|v| v.as_bool())
    {
        if let Some(shield) = app.try_state::<crate::shield::Shield>() {
            let came_on = on && !shield.on();
            shield.set_on(on);
            if came_on {
                crate::shield::start(app.clone());
            }
        }
        let _ = crate::shield::store_switch(store, on);
    }
    if prev.general.downloads != next.general.downloads {
        let _ =
            crate::downloads::apply_default_folder_if_live(app, next.general.downloads.as_deref());
    }
    if prev.performance.save_memory != next.performance.save_memory {
        crate::browser::apply_save_memory(app, next.performance.save_memory);
    }
    if prev.page_zoom != next.page_zoom {
        crate::browser::set_usual_zoom(app, next.page_zoom);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupInfo {
    pub startup: StartupMode,
    pub restore_tabs: bool,
    pub hardware_acceleration_active: bool,
    pub smart_screen_active: bool,
    pub last_workspace_id: Option<String>,
    pub launch_urls: Vec<String>,
    /// The interface stopped working and was loaded again while Nagi kept running.
    pub recovered: bool,
}

impl StartupInfo {
    /// Back to the project that was open, whatever a launch would show.
    fn recovered(self, open: Option<String>) -> Self {
        Self {
            startup: match open {
                Some(_) => StartupMode::Resume,
                None => StartupMode::Greeting,
            },
            last_workspace_id: open,
            launch_urls: Vec::new(),
            recovered: true,
            ..self
        }
    }
}

pub fn startup_info(store: &Store, state: &PrefsState) -> Result<StartupInfo> {
    let prefs = state.get();
    let last_workspace_id: Option<String> = {
        use rusqlite::OptionalExtension;
        store
            .conn()
            .query_row(
                "SELECT id FROM workspaces ORDER BY last_opened_at DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?
    };
    Ok(StartupInfo {
        startup: prefs.general.startup,
        restore_tabs: prefs.general.restore_tabs,
        hardware_acceleration_active: state.hardware_acceleration_active(),
        smart_screen_active: state.smart_screen_active(),
        last_workspace_id,
        launch_urls: state.launch_urls(),
        recovered: false,
    })
}

#[tauri::command(async)]
pub fn app_startup(
    store: State<'_, Store>,
    prefs: State<'_, PrefsState>,
    recovery: State<'_, crate::recover::Recovery>,
) -> Result<StartupInfo> {
    let info = startup_info(&store, &prefs)?;
    Ok(match recovery.take() {
        Some(open) => info.recovered(open),
        None => info,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fills_defaults_for_missing_or_corrupt_sections() {
        assert_eq!(Prefs::from_json(&json!({})), Prefs::default());
        assert_eq!(Prefs::from_json(&json!(null)), Prefs::default());
        let repaired = Prefs::from_json(&json!({
            "suspendAfterMinutes": 999_999_999,
            "general": { "startup": "invalid", "restoreTabs": "yes", "downloads": "   ", "askWhereToSave": 1 },
            "privacy": { "history": 1, "historyDays": 99_999, "tracking": "turbo", "clearOnClose": "no", "smartScreen": "yes" },
            "performance": { "saveMemory": "off", "hardwareAcceleration": null },
            "pages": { "zoom": 9000 }
        }));
        assert_eq!(repaired.suspend_after_minutes, MAX_SUSPEND_MINUTES);
        assert_eq!(repaired.general, GeneralPrefs::default());
        assert!(repaired.privacy.history);
        assert_eq!(repaired.privacy.history_days, MAX_HISTORY_DAYS);
        assert_eq!(repaired.privacy.tracking, TrackingLevel::Balanced);
        assert!(!repaired.privacy.clear_on_close);
        assert!(!repaired.privacy.smart_screen);
        assert!(!Prefs::default().privacy.smart_screen);
        assert_eq!(repaired.performance, PerformancePrefs::default());
        assert_eq!(repaired.page_zoom, 500);
        let text = Prefs::from_json(&json!({ "pages": { "zoom": "big" } }));
        assert_eq!(text.page_zoom, 100);
    }

    #[test]
    fn parses_valid_sections_accurately() {
        let p = Prefs::from_json(&json!({
            "suspendAfterMinutes": 15,
            "general": {
                "startup": "resume",
                "restoreTabs": false,
                "downloads": "C:\\Downloads",
                "askWhereToSave": true
            },
            "privacy": {
                "history": false,
                "historyDays": 30,
                "tracking": "strict",
                "clearOnClose": true,
                "smartScreen": true
            },
            "performance": {
                "saveMemory": false,
                "hardwareAcceleration": false
            }
        }));
        assert_eq!(p.suspend_after_minutes, 15);
        assert_eq!(p.general.startup, StartupMode::Resume);
        assert!(!p.general.restore_tabs);
        assert_eq!(p.general.downloads.as_deref(), Some("C:\\Downloads"));
        assert!(p.general.ask_where_to_save);
        assert!(!p.privacy.history);
        assert_eq!(p.privacy.history_days, 30);
        assert_eq!(p.privacy.tracking, TrackingLevel::Strict);
        assert!(p.privacy.clear_on_close);
        assert!(p.privacy.smart_screen);
        assert!(!p.performance.save_memory);
        assert!(!p.performance.hardware_acceleration);
    }

    #[test]
    fn browser_args_controls_smartscreen_and_gpu_without_clobbering_existing() {
        // Default (SmartScreen off): leaves wry defaults alone when HW accel is on.
        assert_eq!(browser_args(true, false, None), None);
        assert_eq!(
            browser_args(true, false, Some("--remote-debugging-port=0")),
            None
        );
        assert_eq!(ui_browser_args(true, false, None), None);
        let hw_off_default = browser_args(false, false, None).unwrap();
        assert!(hw_off_default.contains("--disable-gpu"));
        assert!(hw_off_default.contains("msSmartScreenProtection"));
        assert_eq!(
            browser_args(false, false, Some("--remote-debugging-port=0")).as_deref(),
            Some("--remote-debugging-port=0 --disable-gpu")
        );

        // Opt-in (SmartScreen on): omits msSmartScreenProtection for pages, keeps it off for ui.
        assert_eq!(
            browser_args(true, true, None).as_deref(),
            Some("--disable-features=msWebOOUI,msPdfOOUI")
        );
        assert_eq!(
            ui_browser_args(true, true, None).as_deref(),
            Some("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection")
        );
        assert_eq!(
            browser_args(false, true, None).as_deref(),
            Some("--disable-features=msWebOOUI,msPdfOOUI --disable-gpu")
        );
        let with_env = browser_args(
            false,
            true,
            Some("--remote-debugging-port=0 --disable-features=CalculateNativeWinOcclusion --host-resolver-rules=\"MAP * ~NOTFOUND\""),
        );
        assert_eq!(
            with_env.as_deref(),
            Some("--remote-debugging-port=0 --disable-features=CalculateNativeWinOcclusion,msWebOOUI,msPdfOOUI --host-resolver-rules=\"MAP * ~NOTFOUND\" --disable-gpu")
        );
        let ui_with_env = ui_browser_args(
            true,
            true,
            Some("--remote-debugging-port=0 --disable-features=CalculateNativeWinOcclusion"),
        );
        assert_eq!(
            ui_with_env.as_deref(),
            Some("--remote-debugging-port=0 --disable-features=CalculateNativeWinOcclusion,msWebOOUI,msPdfOOUI,msSmartScreenProtection")
        );
        let dedup = browser_args(false, true, Some("--disable-gpu --foo"));
        assert_eq!(
            dedup.as_deref(),
            Some("--disable-gpu --foo --disable-features=msWebOOUI,msPdfOOUI")
        );
    }

    #[test]
    fn parse_launch_urls_filters_unsafe_and_flags() {
        let urls = parse_launch_urls([
            "nagi.exe",
            "--flag",
            "javascript:alert(1)",
            "file:///C:/secret.txt",
            "http://tauri.localhost/",
            "https://example.invalid/page?q=1",
            "https://example.invalid/page?q=1",
            "http://127.0.0.1:8080/test",
        ]);
        assert_eq!(
            urls,
            vec![
                "https://example.invalid/page?q=1",
                "http://127.0.0.1:8080/test",
            ]
        );
    }

    #[test]
    fn startup_info_reads_last_workspace_and_flags() {
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute_batch(
                "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                 VALUES ('w1','Old',NULL,0,1,10), ('w2','Recent',NULL,0,1,20);",
            )
            .unwrap();
        let mut initial = Prefs::default();
        initial.general.startup = StartupMode::Resume;
        initial.general.restore_tabs = false;
        initial.performance.hardware_acceleration = false;
        initial.privacy.smart_screen = false;
        let state = PrefsState::new(initial, vec!["https://example.invalid/".into()], None);
        let info = startup_info(&store, &state).unwrap();
        assert_eq!(info.startup, StartupMode::Resume);
        assert!(!info.restore_tabs);
        assert!(!info.hardware_acceleration_active);
        assert!(!info.smart_screen_active);
        assert_eq!(info.last_workspace_id.as_deref(), Some("w2"));
        assert_eq!(info.launch_urls, vec!["https://example.invalid/"]);
    }
}
