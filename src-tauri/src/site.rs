//! Privacy & site services: clearing browsing data, tracking prevention, site permissions
//! (including live prompts and per-origin pop-ups), and Windows HKCU default-browser registration.
use crate::{
    error::{AppError, Result},
    prefs::TrackingLevel,
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager, State};

const PERMISSION_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BrowsingDataKind {
    History,
    Cookies,
    Cache,
    Downloads,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BrowsingDataSpan {
    Hour,
    Day,
    Week,
    Month,
    All,
}

impl BrowsingDataSpan {
    /// Milliseconds cutoff since Unix epoch, or `None` for all time.
    pub fn since_ms(self, now: i64) -> Option<i64> {
        let delta = match self {
            Self::Hour => 3_600_000i64,
            Self::Day => 86_400_000,
            Self::Week => 7 * 86_400_000,
            Self::Month => 30 * 86_400_000,
            Self::All => return None,
        };
        Some(now.saturating_sub(delta))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionKind {
    Camera,
    Microphone,
    Location,
    Notifications,
    Clipboard,
    Popups,
    Sensors,
    AutoDownloads,
    FileReadWrite,
    Autoplay,
    LocalFonts,
    Midi,
    WindowManagement,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionState {
    Default,
    Allow,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SitePermission {
    pub origin: String,
    pub kind: PermissionKind,
    pub state: PermissionState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    pub request_id: String,
    pub tab_id: String,
    pub origin: String,
    pub kind: PermissionKind,
    pub user_initiated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultBrowserStatus {
    pub registered: bool,
    pub is_default: bool,
    pub http_default: bool,
    pub https_default: bool,
}

/// Normalizes an http(s) URL or origin into its canonical ASCII origin (`scheme://host[:port]`).
pub fn normalize_origin(raw: &str) -> Result<String> {
    let url = crate::browser::web_url(raw)?;
    let origin = url.origin().ascii_serialization();
    if origin == "null" {
        return Err(AppError::Invalid("Enter a valid website origin.".into()));
    }
    Ok(origin)
}

pub fn get_popup_permission(store: &Store, origin: &str) -> Result<PermissionState> {
    let state: Option<String> = store
        .conn()
        .query_row(
            "SELECT state FROM site_permissions WHERE origin = ?1 AND kind = 'popups'",
            [origin],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match state.as_deref() {
        Some("allow") => PermissionState::Allow,
        Some("deny") => PermissionState::Deny,
        _ => PermissionState::Default,
    })
}

pub fn set_popup_permission(store: &Store, origin: &str, state: PermissionState) -> Result<()> {
    let origin = normalize_origin(origin)?;
    match state {
        PermissionState::Default => {
            store.conn().execute(
                "DELETE FROM site_permissions WHERE origin = ?1 AND kind = 'popups'",
                [origin],
            )?;
        }
        PermissionState::Allow | PermissionState::Deny => {
            let value = if state == PermissionState::Allow {
                "allow"
            } else {
                "deny"
            };
            store.conn().execute(
                "INSERT INTO site_permissions (origin, kind, state, updated_at)
                 VALUES (?1, 'popups', ?2, ?3)
                 ON CONFLICT(origin, kind) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
                params![origin, value, now_ms()],
            )?;
        }
    }
    Ok(())
}

pub fn list_popup_permissions(store: &Store) -> Result<Vec<SitePermission>> {
    let conn = store.conn();
    let mut stmt = conn.prepare(
        "SELECT origin, state FROM site_permissions WHERE kind = 'popups' ORDER BY origin",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let origin: String = r.get(0)?;
            let raw: String = r.get(1)?;
            let state = if raw == "allow" {
                PermissionState::Allow
            } else {
                PermissionState::Deny
            };
            Ok(SitePermission {
                origin,
                kind: PermissionKind::Popups,
                state,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

#[cfg(windows)]
#[cfg_attr(feature = "cef", path = "cef/site.rs")]
#[cfg_attr(not(feature = "cef"), path = "site/native.rs")]
mod platform;
#[cfg(windows)]
mod prompts;
#[cfg(windows)]
mod register;

#[cfg(all(windows, not(feature = "cef")))]
pub(crate) use platform::handle_permission_requested;
#[cfg(all(windows, feature = "cef"))]
pub(crate) use platform::{left, permissions, Rule};

#[cfg(windows)]
pub(crate) fn apply_tracking_on_core(core: &crate::engine::Core, level: TrackingLevel) {
    let _ = platform::set_tracking_on_core(core, level);
}

#[cfg(windows)]
pub(crate) fn ask_popup_permission(
    app: &AppHandle,
    tab_id: &str,
    origin: String,
    target_url: String,
) {
    prompts::ask_popup(app, tab_id, origin, target_url);
}

pub fn cancel_prompts_for_tab(app: &AppHandle, tab_id: &str) {
    #[cfg(windows)]
    prompts::cancel(app, Some(tab_id.to_owned()));
    #[cfg(not(windows))]
    let _ = (app, tab_id);
}

pub fn shutdown(app: &AppHandle) {
    #[cfg(windows)]
    prompts::cancel(app, None);
    #[cfg(not(windows))]
    let _ = app;
}

pub fn apply_tracking_if_live(app: &AppHandle, level: TrackingLevel) -> Result<()> {
    #[cfg(windows)]
    {
        crate::browser::with_live_pages_core(app, move |core| {
            platform::set_tracking_on_core(core, level)
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (app, level);
        Ok(())
    }
}

/// WebView2 usually clears a profile within a second, but now and then takes ten or more.
const CLEAR_LIMIT: Duration = Duration::from_secs(60);
/// Shorter on the way out, so Nagi still closes if the engine never answers.
const CLEAR_ON_CLOSE_LIMIT: Duration = Duration::from_secs(20);

pub fn clear_browsing_data(
    app: &AppHandle,
    store: &Store,
    kinds: &[BrowsingDataKind],
    span: BrowsingDataSpan,
    timeout: Duration,
) -> Result<()> {
    if kinds.is_empty() {
        return Err(AppError::Invalid(
            "Choose at least one kind of data to clear.".into(),
        ));
    }
    let since = span.since_ms(now_ms());
    if kinds.contains(&BrowsingDataKind::History) {
        if let Some(browser) = app.try_state::<crate::browser::Browser>() {
            browser.flush();
        }
        if let Some(shield) = app.try_state::<crate::shield::Shield>() {
            shield.tally.drop_waiting();
        }
        match since {
            Some(ts) => {
                crate::history::delete_range(store, ts, None)?;
            }
            None => {
                crate::history::clear_all(store)?;
            }
        }
        crate::browser::clear_zoom(app, since)?;
    }
    if kinds.contains(&BrowsingDataKind::Downloads) {
        crate::downloads::let_go(app, crate::downloads::clear_list(store, since)?);
    }
    #[cfg(windows)]
    {
        platform::clear_browsing_data_profile(app, kinds, span, timeout)?;
    }
    #[cfg(not(windows))]
    let _ = (app, timeout);
    Ok(())
}

/// Runs when Nagi closes if `privacy.clearOnClose` is turned on.
pub fn clear_on_close_if_enabled(app: &AppHandle) {
    let enabled = app
        .try_state::<crate::prefs::PrefsState>()
        .is_some_and(|p| p.get().privacy.clear_on_close);
    if !enabled {
        return;
    }
    // The wait below should not be spent looking at a window that no longer answers.
    if let Some(window) = app.get_window(crate::MAIN_WINDOW) {
        let _ = window.hide();
    }
    let store = app.state::<Store>();
    let all = [
        BrowsingDataKind::History,
        BrowsingDataKind::Cookies,
        BrowsingDataKind::Cache,
        BrowsingDataKind::Downloads,
    ];
    let _ = clear_browsing_data(
        app,
        &store,
        &all,
        BrowsingDataSpan::All,
        CLEAR_ON_CLOSE_LIMIT,
    );
    // Also one that was still coming in, which would be in the list as interrupted.
    let _ = crate::downloads::clear_all(&store);
}

#[tauri::command(async)]
pub fn browsing_data_clear(
    app: AppHandle,
    store: State<'_, Store>,
    kinds: Vec<BrowsingDataKind>,
    span: BrowsingDataSpan,
) -> Result<()> {
    clear_browsing_data(&app, &store, &kinds, span, CLEAR_LIMIT)
}

#[tauri::command(async)]
pub fn privacy_tracking_get(app: AppHandle) -> Result<TrackingLevel> {
    #[cfg(windows)]
    {
        let (tx, rx) = mpsc::channel();
        crate::browser::with_pages_profile(&app, move |core| {
            let level = platform::get_tracking_on_core(core)?;
            let _ = tx.send(level);
            Ok(())
        })?;
        rx.recv_timeout(Duration::from_secs(4))
            .map_err(|_| AppError::Unavailable("Reading tracking prevention timed out.".into()))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(TrackingLevel::Balanced)
    }
}

#[tauri::command(async)]
pub fn privacy_tracking_set(app: AppHandle, level: TrackingLevel) -> Result<TrackingLevel> {
    #[cfg(windows)]
    {
        let (tx, rx) = mpsc::channel();
        crate::browser::with_pages_profile(&app, move |core| {
            platform::set_tracking_on_core(core, level)?;
            let actual = platform::get_tracking_on_core(core)?;
            let _ = tx.send(actual);
            Ok(())
        })?;
        rx.recv_timeout(Duration::from_secs(4))
            .map_err(|_| AppError::Unavailable("Updating tracking prevention timed out.".into()))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(level)
    }
}

#[cfg(feature = "cef")]
pub(crate) use platform::apply_migrated_permission;

#[tauri::command(async)]
pub fn permissions_list(app: AppHandle, store: State<'_, Store>) -> Result<Vec<SitePermission>> {
    #[cfg(feature = "cef")]
    crate::cef::migrate::apply_if_pending(&app);
    let mut all = list_popup_permissions(&store)?;
    #[cfg(windows)]
    {
        all.extend(platform::list_permissions(&app)?);
    }
    #[cfg(not(windows))]
    let _ = app;
    all.sort_by(|a, b| a.origin.cmp(&b.origin).then_with(|| a.kind.cmp(&b.kind)));
    Ok(all)
}

#[tauri::command(async)]
pub fn permissions_set(
    app: AppHandle,
    store: State<'_, Store>,
    origin: String,
    kind: PermissionKind,
    state: PermissionState,
) -> Result<()> {
    let origin = normalize_origin(&origin)?;
    if kind == PermissionKind::Popups {
        return set_popup_permission(&store, &origin, state);
    }
    #[cfg(windows)]
    {
        platform::set_permission(&app, origin, kind, state)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, origin, kind, state);
        Err(AppError::Unavailable(
            "Site permissions are only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn permission_respond(
    app: AppHandle,
    request_id: String,
    allow: bool,
    remember: bool,
) -> Result<()> {
    #[cfg(windows)]
    {
        prompts::respond(&app, request_id, allow, remember)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, request_id, allow, remember);
        Err(AppError::Unavailable(
            "Site permissions are only supported on Windows.".into(),
        ))
    }
}

/// If this build was renamed on the unified product, moves an existing `"Nagi"` HKCU browser
/// registration to `APP_NAME` while keeping `PROG_ID` (`NagiHTML`) intact.
pub fn migrate_legacy_registration() {
    #[cfg(windows)]
    if let Ok(exe) = std::env::current_exe() {
        let _ = register::migrate_legacy_registration_in(register::PROD_REG_ROOT, &exe);
    }
}

#[tauri::command(async)]
pub fn default_browser_status() -> Result<DefaultBrowserStatus> {
    #[cfg(windows)]
    {
        Ok(register::default_status())
    }
    #[cfg(not(windows))]
    {
        Ok(DefaultBrowserStatus {
            registered: false,
            is_default: false,
            http_default: false,
            https_default: false,
        })
    }
}

#[tauri::command(async)]
pub fn default_browser_register() -> Result<DefaultBrowserStatus> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe()?;
        register::register_in(register::PROD_REG_ROOT, &exe)?;
        Ok(register::default_status())
    }
    #[cfg(not(windows))]
    {
        Err(AppError::Unavailable(
            "Default browser registration is only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn default_browser_unregister() -> Result<DefaultBrowserStatus> {
    #[cfg(windows)]
    {
        register::unregister_in(register::PROD_REG_ROOT)?;
        Ok(register::default_status())
    }
    #[cfg(not(windows))]
    {
        Err(AppError::Unavailable(
            "Default browser registration is only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn default_browser_open_settings() -> Result<()> {
    #[cfg(windows)]
    {
        register::open_default_apps_settings()
    }
    #[cfg(not(windows))]
    {
        Err(AppError::Unavailable(
            "Default apps settings are only supported on Windows.".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_origins_and_rejects_unsafe_schemes() {
        assert_eq!(
            normalize_origin("https://Example.Invalid:443/path?a=1#frag").unwrap(),
            "https://example.invalid"
        );
        assert_eq!(
            normalize_origin("http://127.0.0.1:8080/page").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(normalize_origin("javascript:alert(1)").is_err());
        assert!(normalize_origin("file:///C:/a.html").is_err());
        assert!(normalize_origin("http://tauri.localhost/").is_err());
    }

    #[test]
    fn popup_permissions_persist_and_reset() {
        let store = Store::in_memory().unwrap();
        assert_eq!(
            get_popup_permission(&store, "https://example.invalid").unwrap(),
            PermissionState::Default
        );
        set_popup_permission(
            &store,
            "https://example.invalid/page",
            PermissionState::Allow,
        )
        .unwrap();
        assert_eq!(
            get_popup_permission(&store, "https://example.invalid").unwrap(),
            PermissionState::Allow
        );
        set_popup_permission(&store, "https://example.invalid", PermissionState::Deny).unwrap();
        let list = list_popup_permissions(&store).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].state, PermissionState::Deny);

        set_popup_permission(&store, "https://example.invalid", PermissionState::Default).unwrap();
        assert!(list_popup_permissions(&store).unwrap().is_empty());
    }

    #[test]
    fn browsing_data_spans_compute_expected_cutoffs() {
        let now = 10_000_000_000i64;
        assert_eq!(BrowsingDataSpan::All.since_ms(now), None);
        assert_eq!(BrowsingDataSpan::Hour.since_ms(now), Some(now - 3_600_000));
        assert_eq!(BrowsingDataSpan::Day.since_ms(now), Some(now - 86_400_000));
        assert_eq!(
            BrowsingDataSpan::Week.since_ms(now),
            Some(now - 7 * 86_400_000)
        );
        assert_eq!(
            BrowsingDataSpan::Month.since_ms(now),
            Some(now - 30 * 86_400_000)
        );
    }

    #[cfg(windows)]
    #[test]
    fn default_browser_registers_and_unregisters_under_isolated_test_key() {
        struct TestKeyGuard(String);
        impl Drop for TestKeyGuard {
            fn drop(&mut self) {
                let _ = register::unregister_in(&self.0);
                // Clean up the test root itself.
                let root_w = windows_core::HSTRING::from(&self.0);
                unsafe {
                    let _ = windows::Win32::System::Registry::RegDeleteTreeW(
                        windows::Win32::System::Registry::HKEY_CURRENT_USER,
                        &root_w,
                    );
                }
            }
        }

        let test_root = format!("Software\\NagiTest\\{}", new_id());
        let _guard = TestKeyGuard(test_root.clone());
        let fake_exe = std::path::Path::new("C:\\Program Files\\Nagi\\nagi.exe");

        assert!(!register::is_registered_in(&test_root));
        register::register_in(&test_root, fake_exe).unwrap();
        assert!(register::is_registered_in(&test_root));

        let cmd = register::read_sz(
            &format!("{test_root}\\Classes\\NagiHTML\\shell\\open\\command"),
            None,
        )
        .unwrap();
        assert_eq!(cmd, "\"C:\\Program Files\\Nagi\\nagi.exe\" \"%1\"");

        let http_assoc = register::read_sz(
            &format!(
                "{test_root}\\Clients\\StartMenuInternet\\Nagi\\Capabilities\\URLAssociations"
            ),
            Some("http"),
        )
        .unwrap();
        assert_eq!(http_assoc, "NagiHTML");

        let reg_app = register::read_sz(
            &format!("{test_root}\\RegisteredApplications"),
            Some("Nagi"),
        )
        .unwrap();
        assert!(reg_app.ends_with("\\Clients\\StartMenuInternet\\Nagi\\Capabilities"));

        register::unregister_in(&test_root).unwrap();
        assert!(!register::is_registered_in(&test_root));
        assert!(register::read_sz(
            &format!("{test_root}\\Classes\\NagiHTML\\shell\\open\\command"),
            None
        )
        .is_none());
    }
}
