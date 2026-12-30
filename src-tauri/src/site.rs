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
mod platform {
    use super::*;
    use crate::error::Result;
    use std::{cell::RefCell, collections::HashMap};
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
    use windows::Win32::{
        Foundation::ERROR_FILE_NOT_FOUND,
        System::{
            Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
            Registry::{
                RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW,
                RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE,
                REG_OPTION_NON_VOLATILE, REG_SZ,
            },
        },
        UI::{
            Shell::{
                ApplicationAssociationRegistration, IApplicationAssociationRegistration,
                ShellExecuteW, AL_EFFECTIVE, AT_URLPROTOCOL,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    };
    use windows_core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};

    pub const PROD_REG_ROOT: &str = "Software";
    pub const PROG_ID: &str = "NagiHTML";
    pub const APP_NAME: &str = "Nagi";

    pub fn to_wv_tracking(level: TrackingLevel) -> COREWEBVIEW2_TRACKING_PREVENTION_LEVEL {
        match level {
            TrackingLevel::Off => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE,
            TrackingLevel::Basic => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BASIC,
            TrackingLevel::Balanced => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED,
            TrackingLevel::Strict => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT,
        }
    }

    pub fn from_wv_tracking(level: COREWEBVIEW2_TRACKING_PREVENTION_LEVEL) -> TrackingLevel {
        match level {
            COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE => TrackingLevel::Off,
            COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BASIC => TrackingLevel::Basic,
            COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT => TrackingLevel::Strict,
            _ => TrackingLevel::Balanced,
        }
    }

    pub fn to_wv_permission_kind(kind: PermissionKind) -> Option<COREWEBVIEW2_PERMISSION_KIND> {
        Some(match kind {
            PermissionKind::Camera => COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            PermissionKind::Microphone => COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
            PermissionKind::Location => COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
            PermissionKind::Notifications => COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            PermissionKind::Clipboard => COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
            PermissionKind::Sensors => COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS,
            PermissionKind::AutoDownloads => {
                COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS
            }
            PermissionKind::FileReadWrite => COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE,
            PermissionKind::Autoplay => COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
            PermissionKind::LocalFonts => COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS,
            PermissionKind::Midi => COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES,
            PermissionKind::WindowManagement => COREWEBVIEW2_PERMISSION_KIND_WINDOW_MANAGEMENT,
            PermissionKind::Popups => return None,
        })
    }

    pub fn from_wv_permission_kind(kind: COREWEBVIEW2_PERMISSION_KIND) -> Option<PermissionKind> {
        Some(match kind {
            COREWEBVIEW2_PERMISSION_KIND_CAMERA => PermissionKind::Camera,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => PermissionKind::Microphone,
            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION => PermissionKind::Location,
            COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => PermissionKind::Notifications,
            COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => PermissionKind::Clipboard,
            COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS => PermissionKind::Sensors,
            COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS => {
                PermissionKind::AutoDownloads
            }
            COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE => PermissionKind::FileReadWrite,
            COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY => PermissionKind::Autoplay,
            COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS => PermissionKind::LocalFonts,
            COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES => PermissionKind::Midi,
            COREWEBVIEW2_PERMISSION_KIND_WINDOW_MANAGEMENT => PermissionKind::WindowManagement,
            _ => return None,
        })
    }

    pub fn to_wv_permission_state(state: PermissionState) -> COREWEBVIEW2_PERMISSION_STATE {
        match state {
            PermissionState::Allow => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
            PermissionState::Deny => COREWEBVIEW2_PERMISSION_STATE_DENY,
            PermissionState::Default => COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
        }
    }

    pub fn from_wv_permission_state(
        state: COREWEBVIEW2_PERMISSION_STATE,
    ) -> Option<PermissionState> {
        match state {
            COREWEBVIEW2_PERMISSION_STATE_ALLOW => Some(PermissionState::Allow),
            COREWEBVIEW2_PERMISSION_STATE_DENY => Some(PermissionState::Deny),
            _ => None,
        }
    }

    pub fn browsing_data_mask(kinds: &[BrowsingDataKind]) -> COREWEBVIEW2_BROWSING_DATA_KINDS {
        let mut mask = 0i32;
        for kind in kinds {
            mask |= match kind {
                BrowsingDataKind::History => COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY.0,
                BrowsingDataKind::Cookies => {
                    COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_DOM_STORAGE.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_FILE_SYSTEMS.0
                }
                BrowsingDataKind::Cache => {
                    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0
                }
                BrowsingDataKind::Downloads => COREWEBVIEW2_BROWSING_DATA_KINDS_DOWNLOAD_HISTORY.0,
            };
        }
        COREWEBVIEW2_BROWSING_DATA_KINDS(mask)
    }

    pub unsafe fn set_tracking_on_core(
        core: &ICoreWebView2,
        level: TrackingLevel,
    ) -> windows_core::Result<()> {
        let profile3 = core
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .cast::<ICoreWebView2Profile3>()?;
        profile3.SetPreferredTrackingPreventionLevel(to_wv_tracking(level))
    }

    pub unsafe fn get_tracking_on_core(
        core: &ICoreWebView2,
    ) -> windows_core::Result<TrackingLevel> {
        let profile3 = core
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .cast::<ICoreWebView2Profile3>()?;
        let mut level = COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED;
        profile3.PreferredTrackingPreventionLevel(&mut level)?;
        Ok(from_wv_tracking(level))
    }

    pub fn clear_browsing_data_profile(
        app: &AppHandle,
        kinds: &[BrowsingDataKind],
        span: BrowsingDataSpan,
        timeout: Duration,
    ) -> Result<()> {
        let mask = browsing_data_mask(kinds);
        let now = now_ms();
        let since_ms = span.since_ms(now);
        let (tx, rx) = mpsc::channel();
        crate::browser::with_pages_profile(app, move |core| unsafe {
            let profile2 = core
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .cast::<ICoreWebView2Profile2>()?;
            let done = ClearBrowsingDataCompletedHandler::create(Box::new(move |status| {
                let _ = tx.send(status);
                Ok(())
            }));
            match since_ms {
                Some(start_ms) => {
                    let start_sec = (start_ms as f64) / 1000.0;
                    let end_sec = ((now + 60_000) as f64) / 1000.0;
                    profile2.ClearBrowsingDataInTimeRange(mask, start_sec, end_sec, &done)
                }
                None => profile2.ClearBrowsingData(mask, &done),
            }
        })?;
        rx.recv_timeout(timeout)
            .map_err(|_| AppError::Unavailable("Clearing browsing data timed out.".into()))?
            .map_err(|e| AppError::Unavailable(format!("Could not clear browsing data ({e}).")))
    }

    pub fn list_wv_permissions(app: &AppHandle) -> Result<Vec<SitePermission>> {
        let (tx, rx) = mpsc::channel();
        crate::browser::with_pages_profile(app, move |core| unsafe {
            let profile4 = core
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .cast::<ICoreWebView2Profile4>()?;
            profile4.GetNonDefaultPermissionSettings(
                &GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
                    move |status, view| {
                        let out = status.and_then(|()| {
                            let mut list = Vec::new();
                            if let Some(view) = view {
                                let mut count = 0u32;
                                view.Count(&mut count)?;
                                for i in 0..count {
                                    let setting = view.GetValueAtIndex(i)?;
                                    let mut raw_kind =
                                        COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                                    setting.PermissionKind(&mut raw_kind)?;
                                    let mut raw_state = COREWEBVIEW2_PERMISSION_STATE_DEFAULT;
                                    setting.PermissionState(&mut raw_state)?;
                                    let mut origin_ptr = PWSTR::null();
                                    setting.PermissionOrigin(&mut origin_ptr)?;
                                    let raw_origin = take_pwstr(origin_ptr);
                                    if let (Some(kind), Some(state), Ok(origin)) = (
                                        from_wv_permission_kind(raw_kind),
                                        from_wv_permission_state(raw_state),
                                        normalize_origin(&raw_origin),
                                    ) {
                                        list.push(SitePermission {
                                            origin,
                                            kind,
                                            state,
                                        });
                                    }
                                }
                            }
                            Ok(list)
                        });
                        let _ = tx.send(out);
                        Ok(())
                    },
                )),
            )
        })?;
        rx.recv_timeout(Duration::from_secs(6))
            .map_err(|_| AppError::Unavailable("Reading site permissions timed out.".into()))?
            .map_err(|e| AppError::Unavailable(format!("Could not read site permissions ({e}).")))
    }

    pub fn set_wv_permission(
        app: &AppHandle,
        origin: String,
        kind: COREWEBVIEW2_PERMISSION_KIND,
        state: COREWEBVIEW2_PERMISSION_STATE,
    ) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        crate::browser::with_pages_profile(app, move |core| unsafe {
            let profile4 = core
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .cast::<ICoreWebView2Profile4>()?;
            let origin_w = HSTRING::from(&origin);
            profile4.SetPermissionState(
                kind,
                &origin_w,
                state,
                &SetPermissionStateCompletedHandler::create(Box::new(move |status| {
                    let _ = tx.send(status);
                    Ok(())
                })),
            )
        })?;
        rx.recv_timeout(Duration::from_secs(6))
            .map_err(|_| AppError::Unavailable("Saving site permission timed out.".into()))?
            .map_err(|e| AppError::Unavailable(format!("Could not save site permission ({e}).")))
    }

    // --- Live permission prompts (main STA thread) ---

    enum PromptBacking {
        WebView2 {
            args: ICoreWebView2PermissionRequestedEventArgs,
            deferral: ICoreWebView2Deferral,
        },
        Popup {
            tab_id: String,
            target_url: String,
        },
    }

    struct PendingPrompt {
        tab_id: String,
        origin: String,
        backing: PromptBacking,
    }

    thread_local! {
        static PENDING_PROMPTS: RefCell<HashMap<String, PendingPrompt>> = RefCell::new(HashMap::new());
    }

    fn resolve_pending_on_sta(
        app: &AppHandle,
        request_id: &str,
        allow: bool,
        remember: bool,
    ) -> Result<()> {
        let Some(pending) = PENDING_PROMPTS.with(|m| m.borrow_mut().remove(request_id)) else {
            return Err(AppError::NotFound(
                "That permission request is no longer waiting.".into(),
            ));
        };
        match pending.backing {
            PromptBacking::WebView2 { args, deferral } => unsafe {
                if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                    let _ = args2.SetHandled(true);
                }
                if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    let _ = args3.SetSavesInProfile(remember);
                }
                let state = if allow {
                    COREWEBVIEW2_PERMISSION_STATE_ALLOW
                } else {
                    COREWEBVIEW2_PERMISSION_STATE_DENY
                };
                let _ = args.SetState(state);
                let _ = deferral.Complete();
            },
            PromptBacking::Popup { tab_id, target_url } => {
                if remember {
                    let _ = set_popup_permission(
                        &app.state::<Store>(),
                        &pending.origin,
                        if allow {
                            PermissionState::Allow
                        } else {
                            PermissionState::Deny
                        },
                    );
                }
                if allow {
                    crate::windowing::tell_about(
                        app,
                        &tab_id,
                        "browser:popup",
                        serde_json::json!({ "tabId": tab_id, "url": target_url }),
                    );
                }
            }
        }
        crate::windowing::tell(
            app,
            "site:permission_closed",
            serde_json::json!({ "requestId": request_id }),
        );
        Ok(())
    }

    fn spawn_timeout(app: AppHandle, request_id: String) {
        std::thread::spawn(move || {
            std::thread::sleep(PERMISSION_TIMEOUT);
            let app_main = app.clone();
            let _ = app.run_on_main_thread(move || {
                // No answer means deny, never remembered.
                let _ = resolve_pending_on_sta(&app_main, &request_id, false, false);
            });
        });
    }

    pub unsafe fn on_permission_requested(
        app: &AppHandle,
        tab_id: &str,
        args: &ICoreWebView2PermissionRequestedEventArgs,
    ) -> windows_core::Result<()> {
        let mut raw_kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
        args.PermissionKind(&mut raw_kind)?;
        let mut uri_ptr = PWSTR::null();
        args.Uri(&mut uri_ptr)?;
        let raw_uri = take_pwstr(uri_ptr);
        let mut user = BOOL::default();
        let _ = args.IsUserInitiated(&mut user);

        let (Some(kind), Ok(origin)) = (
            from_wv_permission_kind(raw_kind),
            normalize_origin(&raw_uri),
        ) else {
            if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                let _ = args2.SetHandled(true);
            }
            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            return Ok(());
        };

        if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
            let _ = args2.SetHandled(true);
        }
        let deferral = args.GetDeferral()?;
        let request_id = new_id();
        PENDING_PROMPTS.with(|m| {
            m.borrow_mut().insert(
                request_id.clone(),
                PendingPrompt {
                    tab_id: tab_id.to_owned(),
                    origin: origin.clone(),
                    backing: PromptBacking::WebView2 {
                        args: args.clone(),
                        deferral,
                    },
                },
            );
        });
        crate::windowing::tell_about(
            app,
            tab_id,
            "site:permission",
            PermissionRequest {
                request_id: request_id.clone(),
                tab_id: tab_id.to_owned(),
                origin,
                kind,
                user_initiated: user.as_bool(),
            },
        );
        spawn_timeout(app.clone(), request_id);
        Ok(())
    }

    pub fn ask_popup_permission(app: &AppHandle, tab_id: &str, origin: String, target_url: String) {
        let request_id = new_id();
        PENDING_PROMPTS.with(|m| {
            m.borrow_mut().insert(
                request_id.clone(),
                PendingPrompt {
                    tab_id: tab_id.to_owned(),
                    origin: origin.clone(),
                    backing: PromptBacking::Popup {
                        tab_id: tab_id.to_owned(),
                        target_url,
                    },
                },
            );
        });
        crate::windowing::tell_about(
            app,
            tab_id,
            "site:permission",
            PermissionRequest {
                request_id: request_id.clone(),
                tab_id: tab_id.to_owned(),
                origin,
                kind: PermissionKind::Popups,
                user_initiated: false,
            },
        );
        spawn_timeout(app.clone(), request_id);
    }

    pub fn respond(app: &AppHandle, request_id: String, allow: bool, remember: bool) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        let app_main = app.clone();
        app.run_on_main_thread(move || {
            let _ = tx.send(resolve_pending_on_sta(
                &app_main,
                &request_id,
                allow,
                remember,
            ));
        })?;
        rx.recv_timeout(Duration::from_secs(4))
            .map_err(|_| AppError::Unavailable("Responding to permission timed out.".into()))?
    }

    pub fn cancel_for_tab(app: &AppHandle, tab_id: String) {
        let app_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let ids: Vec<String> = PENDING_PROMPTS.with(|m| {
                m.borrow()
                    .iter()
                    .filter(|(_, p)| p.tab_id == tab_id)
                    .map(|(id, _)| id.clone())
                    .collect()
            });
            for id in ids {
                let _ = resolve_pending_on_sta(&app_main, &id, false, false);
            }
        });
    }

    pub fn cancel_all(app: &AppHandle) {
        let app_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let ids: Vec<String> = PENDING_PROMPTS.with(|m| m.borrow().keys().cloned().collect());
            for id in ids {
                let _ = resolve_pending_on_sta(&app_main, &id, false, false);
            }
        });
    }

    // --- Windows HKCU Default Browser Registration ---

    fn set_sz(subkey: &str, name: Option<&str>, value: &str) -> Result<()> {
        let subkey_w = HSTRING::from(subkey);
        let name_w = name.map(HSTRING::from);
        let mut wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes =
            unsafe { std::slice::from_raw_parts(wide.as_mut_ptr().cast::<u8>(), wide.len() * 2) };
        unsafe {
            let mut key = HKEY::default();
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &subkey_w,
                None,
                None,
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut key,
                None,
            )
            .ok()
            .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;
            let set_res = RegSetValueExW(
                key,
                name_w
                    .as_ref()
                    .map(|n| PCWSTR(n.as_ptr()))
                    .unwrap_or(PCWSTR::null()),
                None,
                REG_SZ,
                Some(bytes),
            );
            let _ = RegCloseKey(key);
            set_res
                .ok()
                .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))
        }
    }

    pub fn read_sz(subkey: &str, name: Option<&str>) -> Option<String> {
        let subkey_w = HSTRING::from(subkey);
        let name_w = name.map(HSTRING::from);
        unsafe {
            let mut key = HKEY::default();
            if RegOpenKeyExW(HKEY_CURRENT_USER, &subkey_w, None, KEY_READ, &mut key).is_err() {
                return None;
            }
            let name_ptr = name_w
                .as_ref()
                .map(|n| PCWSTR(n.as_ptr()))
                .unwrap_or(PCWSTR::null());
            let mut size = 0u32;
            let ok = RegQueryValueExW(key, name_ptr, None, None, None, Some(&mut size)).is_ok();
            if !ok || size < 2 {
                let _ = RegCloseKey(key);
                return None;
            }
            let mut buf = vec![0u16; (size as usize).div_ceil(2)];
            let read_ok = RegQueryValueExW(
                key,
                name_ptr,
                None,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut size),
            )
            .is_ok();
            let _ = RegCloseKey(key);
            if !read_ok {
                return None;
            }
            while buf.last() == Some(&0) {
                buf.pop();
            }
            Some(String::from_utf16_lossy(&buf))
        }
    }

    fn delete_tree(subkey: &str) -> Result<()> {
        let subkey_w = HSTRING::from(subkey);
        let res = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &subkey_w) };
        if res.is_ok() || res == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(AppError::Io(std::io::Error::other(format!(
                "Could not remove registry key {subkey}: {res:?}"
            ))))
        }
    }

    fn delete_value(subkey: &str, name: &str) -> Result<()> {
        let subkey_w = HSTRING::from(subkey);
        let name_w = HSTRING::from(name);
        unsafe {
            let mut key = HKEY::default();
            let open = RegOpenKeyExW(HKEY_CURRENT_USER, &subkey_w, None, KEY_WRITE, &mut key);
            if open == ERROR_FILE_NOT_FOUND {
                return Ok(());
            }
            open.ok()
                .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;
            let del = RegDeleteValueW(key, &name_w);
            let _ = RegCloseKey(key);
            if del.is_ok() || del == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(AppError::Io(std::io::Error::other(format!(
                    "Could not remove registry value {name}: {del:?}"
                ))))
            }
        }
    }

    /// Registers Nagi's browser capabilities under `HKCU\<root>`.
    /// Never modifies Windows' `UserChoice` keys.
    pub fn register_in(root: &str, exe: &Path) -> Result<()> {
        let exe_str = exe
            .to_str()
            .ok_or_else(|| AppError::Unavailable("Invalid executable path.".into()))?;
        let icon = format!("{exe_str},0");
        let launch_plain = format!("\"{exe_str}\"");
        let launch_url = format!("\"{exe_str}\" \"%1\"");

        let client = format!("{root}\\Clients\\StartMenuInternet\\{APP_NAME}");
        let caps = format!("{client}\\Capabilities");
        let class = format!("{root}\\Classes\\{PROG_ID}");
        let reg_apps = format!("{root}\\RegisteredApplications");

        set_sz(&client, None, APP_NAME)?;
        set_sz(&caps, Some("ApplicationName"), APP_NAME)?;
        set_sz(
            &caps,
            Some("ApplicationDescription"),
            "A private desktop browser and workspace.",
        )?;
        set_sz(&caps, Some("ApplicationIcon"), &icon)?;
        set_sz(
            &format!("{caps}\\Startmenu"),
            Some("StartMenuInternet"),
            APP_NAME,
        )?;
        set_sz(&format!("{caps}\\URLAssociations"), Some("http"), PROG_ID)?;
        set_sz(&format!("{caps}\\URLAssociations"), Some("https"), PROG_ID)?;
        set_sz(&format!("{client}\\DefaultIcon"), None, &icon)?;
        set_sz(
            &format!("{client}\\shell\\open\\command"),
            None,
            &launch_plain,
        )?;

        set_sz(&class, None, "Nagi Web Document")?;
        set_sz(&class, Some("URL Protocol"), "")?;
        set_sz(&format!("{class}\\DefaultIcon"), None, &icon)?;
        set_sz(&format!("{class}\\shell\\open\\command"), None, &launch_url)?;

        set_sz(&reg_apps, Some(APP_NAME), &caps)?;
        Ok(())
    }

    /// Removes Nagi's HKCU browser capability registration under `HKCU\<root>`.
    pub fn unregister_in(root: &str) -> Result<()> {
        delete_value(&format!("{root}\\RegisteredApplications"), APP_NAME)?;
        delete_tree(&format!("{root}\\Clients\\StartMenuInternet\\{APP_NAME}"))?;
        delete_tree(&format!("{root}\\Classes\\{PROG_ID}"))?;
        Ok(())
    }

    pub fn is_registered_in(root: &str) -> bool {
        let expected_caps = format!("{root}\\Clients\\StartMenuInternet\\{APP_NAME}\\Capabilities");
        let has_reg = read_sz(&format!("{root}\\RegisteredApplications"), Some(APP_NAME))
            .is_some_and(|v| v.eq_ignore_ascii_case(&expected_caps));
        let has_cmd = read_sz(
            &format!("{root}\\Classes\\{PROG_ID}\\shell\\open\\command"),
            None,
        )
        .is_some_and(|v| !v.is_empty());
        has_reg && has_cmd
    }

    /// Queries Windows honestly for the current default handler of `http` or `https`.
    fn current_url_default(scheme: &str) -> Option<String> {
        // Primary: IApplicationAssociationRegistration (handles Win 10 & Win 11 24H2+ UserChoiceLatest).
        unsafe {
            if let Ok(aar) = CoCreateInstance::<_, IApplicationAssociationRegistration>(
                &ApplicationAssociationRegistration,
                None,
                CLSCTX_INPROC_SERVER,
            ) {
                let scheme_w = HSTRING::from(scheme);
                if let Ok(prog_id) =
                    aar.QueryCurrentDefault(&scheme_w, AT_URLPROTOCOL, AL_EFFECTIVE)
                {
                    let s = prog_id.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(prog_id.0.cast()));
                    if !s.is_empty() {
                        return Some(s);
                    }
                }
            }
        }
        // Fallback: HKCU UserChoiceLatest / UserChoice ProgId.
        for key in ["UserChoiceLatest\\ProgId", "UserChoice"] {
            let path = format!(
                "Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\{scheme}\\{key}"
            );
            if let Some(prog) = read_sz(&path, Some("ProgId")) {
                return Some(prog);
            }
        }
        None
    }

    pub fn default_status() -> DefaultBrowserStatus {
        let registered = is_registered_in(PROD_REG_ROOT);
        let http_default =
            current_url_default("http").is_some_and(|p| p.eq_ignore_ascii_case(PROG_ID));
        let https_default =
            current_url_default("https").is_some_and(|p| p.eq_ignore_ascii_case(PROG_ID));
        DefaultBrowserStatus {
            registered,
            is_default: http_default && https_default,
            http_default,
            https_default,
        }
    }

    pub fn open_default_apps_settings() -> Result<()> {
        let specific = HSTRING::from(format!(
            "ms-settings:defaultapps?registeredAppUser={APP_NAME}"
        ));
        let rc = unsafe { ShellExecuteW(None, w!("open"), &specific, None, None, SW_SHOWNORMAL) };
        if (rc.0 as isize) > 32 {
            return Ok(());
        }
        let fallback = w!("ms-settings:defaultapps");
        let rc2 = unsafe { ShellExecuteW(None, w!("open"), fallback, None, None, SW_SHOWNORMAL) };
        if (rc2.0 as isize) <= 32 {
            return Err(AppError::Io(std::io::Error::last_os_error()));
        }
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) unsafe fn apply_tracking_on_core(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    level: TrackingLevel,
) {
    let _ = platform::set_tracking_on_core(core, level);
}

#[cfg(windows)]
pub(crate) unsafe fn handle_permission_requested(
    app: &AppHandle,
    tab_id: &str,
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2PermissionRequestedEventArgs,
) -> windows_core::Result<()> {
    platform::on_permission_requested(app, tab_id, args)
}

#[cfg(windows)]
pub(crate) fn ask_popup_permission(
    app: &AppHandle,
    tab_id: &str,
    origin: String,
    target_url: String,
) {
    platform::ask_popup_permission(app, tab_id, origin, target_url);
}

pub fn cancel_prompts_for_tab(app: &AppHandle, tab_id: &str) {
    #[cfg(windows)]
    platform::cancel_for_tab(app, tab_id.to_owned());
    #[cfg(not(windows))]
    let _ = (app, tab_id);
}

pub fn shutdown(app: &AppHandle) {
    #[cfg(windows)]
    platform::cancel_all(app);
    #[cfg(not(windows))]
    let _ = app;
}

pub fn apply_tracking_if_live(app: &AppHandle, level: TrackingLevel) -> Result<()> {
    #[cfg(windows)]
    {
        crate::browser::with_live_pages_core(app, move |core| unsafe {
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
        crate::browser::with_pages_profile(&app, move |core| unsafe {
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
        crate::browser::with_pages_profile(&app, move |core| unsafe {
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

#[tauri::command(async)]
pub fn permissions_list(app: AppHandle, store: State<'_, Store>) -> Result<Vec<SitePermission>> {
    let mut all = list_popup_permissions(&store)?;
    #[cfg(windows)]
    {
        all.extend(platform::list_wv_permissions(&app)?);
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
        let wv_kind = platform::to_wv_permission_kind(kind)
            .ok_or_else(|| AppError::Invalid("Unknown permission kind.".into()))?;
        platform::set_wv_permission(
            &app,
            origin,
            wv_kind,
            platform::to_wv_permission_state(state),
        )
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
        platform::respond(&app, request_id, allow, remember)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, request_id, allow, remember);
        Err(AppError::Unavailable(
            "Site permissions are only supported on Windows.".into(),
        ))
    }
}

#[tauri::command(async)]
pub fn default_browser_status() -> Result<DefaultBrowserStatus> {
    #[cfg(windows)]
    {
        Ok(platform::default_status())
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
        platform::register_in(platform::PROD_REG_ROOT, &exe)?;
        Ok(platform::default_status())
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
        platform::unregister_in(platform::PROD_REG_ROOT)?;
        Ok(platform::default_status())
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
        platform::open_default_apps_settings()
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
                let _ = platform::unregister_in(&self.0);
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

        assert!(!platform::is_registered_in(&test_root));
        platform::register_in(&test_root, fake_exe).unwrap();
        assert!(platform::is_registered_in(&test_root));

        let cmd = platform::read_sz(
            &format!("{test_root}\\Classes\\NagiHTML\\shell\\open\\command"),
            None,
        )
        .unwrap();
        assert_eq!(cmd, "\"C:\\Program Files\\Nagi\\nagi.exe\" \"%1\"");

        let http_assoc = platform::read_sz(
            &format!(
                "{test_root}\\Clients\\StartMenuInternet\\Nagi\\Capabilities\\URLAssociations"
            ),
            Some("http"),
        )
        .unwrap();
        assert_eq!(http_assoc, "NagiHTML");

        let reg_app = platform::read_sz(
            &format!("{test_root}\\RegisteredApplications"),
            Some("Nagi"),
        )
        .unwrap();
        assert!(reg_app.ends_with("\\Clients\\StartMenuInternet\\Nagi\\Capabilities"));

        platform::unregister_in(&test_root).unwrap();
        assert!(!platform::is_registered_in(&test_root));
        assert!(platform::read_sz(
            &format!("{test_root}\\Classes\\NagiHTML\\shell\\open\\command"),
            None
        )
        .is_none());
    }
}
