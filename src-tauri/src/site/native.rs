//! What WebView2 keeps for a site, in the profile that every page shares.
use super::*;
use crate::error::Result;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{Interface, BOOL, HSTRING, PWSTR};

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
        PermissionKind::AutoDownloads => COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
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
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS => PermissionKind::AutoDownloads,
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

pub fn from_wv_permission_state(state: COREWEBVIEW2_PERMISSION_STATE) -> Option<PermissionState> {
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

pub fn set_tracking_on_core(
    core: &ICoreWebView2,
    level: TrackingLevel,
) -> windows_core::Result<()> {
    unsafe {
        let profile3 = core
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .cast::<ICoreWebView2Profile3>()?;
        profile3.SetPreferredTrackingPreventionLevel(to_wv_tracking(level))
    }
}

pub fn get_tracking_on_core(core: &ICoreWebView2) -> windows_core::Result<TrackingLevel> {
    unsafe {
        let profile3 = core
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .cast::<ICoreWebView2Profile3>()?;
        let mut level = COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED;
        profile3.PreferredTrackingPreventionLevel(&mut level)?;
        Ok(from_wv_tracking(level))
    }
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

pub fn list_permissions(app: &AppHandle) -> Result<Vec<SitePermission>> {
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
                                let mut raw_kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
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

pub fn set_permission(
    app: &AppHandle,
    origin: String,
    kind: PermissionKind,
    state: PermissionState,
) -> Result<()> {
    let kind = to_wv_permission_kind(kind)
        .ok_or_else(|| AppError::Invalid("Unknown permission kind.".into()))?;
    let state = to_wv_permission_state(state);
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

/// Asks the person for what a page wants, and refuses what Nagi has no name for.
pub(crate) unsafe fn handle_permission_requested(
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

    if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
        let _ = args2.SetHandled(true);
    }
    let (Some(kind), Ok(origin)) = (
        from_wv_permission_kind(raw_kind),
        normalize_origin(&raw_uri),
    ) else {
        return args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
    };
    let deferral = args.GetDeferral()?;
    let args = args.clone();
    let answer = move |allow: bool, remember: bool| unsafe {
        if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
            let _ = args3.SetSavesInProfile(remember);
        }
        let _ = args.SetState(if allow {
            COREWEBVIEW2_PERMISSION_STATE_ALLOW
        } else {
            COREWEBVIEW2_PERMISSION_STATE_DENY
        });
        let _ = deferral.Complete();
    };
    prompts::ask(app, tab_id, origin, kind, user.as_bool(), answer);
    Ok(())
}
