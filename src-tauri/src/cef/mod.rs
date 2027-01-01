//! Nagi on a Chromium of its own, through the Chromium Embedded Framework. See docs/CEF.md.
//!
//! CEF's `bootstrap.exe`, renamed to `nagi.exe`, loads this library and calls `RunWinMain` with
//! the sandbox it made. Chromium starts the same program again for each page, the graphics card
//! and the network.
//!
//! The files beside this one do for Chromium what others do for WebView2, and take their place
//! in the tree: `page.rs` that of `browser/native.rs`, for one.
pub(crate) mod chrome;
pub(crate) mod course;
pub(crate) mod frames;
pub(crate) mod icon;
pub(crate) mod migrate;
mod once;
pub(crate) mod refuse;
pub(crate) mod ui;
pub(crate) mod view;

pub(crate) use crate::{browser::sound, shield::webview as mist};
pub(crate) use once::{closing, follow_me, no_longer_than_this};

use crate::{prefs::Prefs, users::Users};
use rusqlite::{Connection, OpenFlags};
use std::{
    ffi::c_void,
    path::{Path, PathBuf},
    ptr::NonNull,
    sync::{Mutex, PoisonError},
};
use tauri_runtime_cef::{
    run_cef_helper_process, with_windows_bootstrap, Cef, RemoteDebugging, SandboxPolicy,
};

/// Keep in step with `identifier` in src-cef/tauri.conf.json and src-cef/edition.mjs.
#[cfg(feature = "side-by-side")]
const IDENTIFIER: &str = "app.nagi.chromium";
#[cfg(not(feature = "side-by-side"))]
const IDENTIFIER: &str = "app.nagi.desktop";

/// Chromium talks to Google by itself: for components, experiments, usage and more. Nagi
/// promises to contact nobody but the sites a person opens. docs/CEF.md lists what this gives
/// up. The dashes matter: without them the runtime passes a name on as plain text, which
/// Chromium ignores.
const QUIET: &[&str] = &[
    "--disable-background-networking",
    "--disable-client-side-phishing-detection",
    "--disable-crash-reporter",
    "--disable-domain-reliability",
    "--disable-field-trial-config",
    "--disable-sync",
    "--no-default-browser-check",
    "--no-pings",
];
const QUIET_FEATURES: &[&str] = &[
    "AimEligibilityComponentExtension",
    "AimEnabled",
    "AimServerEligibilityEnabled",
    "AimServerRequestOnStartupEnabled",
    "AutofillServerCommunication",
    "CertificateTransparencyComponentUpdater",
    "MediaRouter",
    "NetworkTimeServiceQuerying",
    "OptimizationHints",
    "Reporting",
    "TranslateRankerEnforcement",
    "TranslateRankerQuery",
];
/// Some components are fetched even with updates turned off. This address answers nobody.
const NO_UPDATES: &str = "url-source=https://127.0.0.1:1/";

/// Whose Nagi this is. Chromium has to know their folder before anything else begins, and
/// Nagi's own start asks for it later.
static OPENED: Mutex<Option<(Users, PathBuf)>> = Mutex::new(None);

/// The switch that makes Chromium follow Windows' animation setting. None when Windows
/// does not say.
fn windows_motion() -> Option<&'static str> {
    #[cfg(windows)]
    {
        use windows::{
            core::BOOL,
            Win32::UI::WindowsAndMessaging::{
                SystemParametersInfoW, SPI_GETCLIENTAREAANIMATION,
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
            },
        };
        let mut on = BOOL(1);
        let read = unsafe {
            SystemParametersInfoW(
                SPI_GETCLIENTAREAANIMATION,
                0,
                Some((&mut on as *mut BOOL).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
        };
        if read.is_ok() {
            return Some(if on.as_bool() {
                "--force-prefers-no-reduced-motion"
            } else {
                "--force-prefers-reduced-motion"
            });
        }
    }
    None
}

fn root() -> PathBuf {
    match std::env::var_os("NAGI_DATA_DIR") {
        Some(dir) => dir.into(),
        None => {
            PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join(IDENTIFIER)
        }
    }
}

pub(crate) fn users() -> std::io::Result<(Users, PathBuf)> {
    let opened = OPENED.lock().unwrap_or_else(PoisonError::into_inner).take();
    opened.map_or_else(|| Users::open(root()), Ok)
}

/// Has Chromium write down the cookies it would otherwise keep in memory for up to half a minute.
pub(crate) fn keep_cookies(app: &tauri::AppHandle) {
    use tauri_runtime_cef::cef::{
        ImplBrowser, ImplBrowserHost, ImplCookieManager, ImplRequestContext,
    };
    for page in tauri::Manager::webviews(app).values() {
        let _ = tauri_runtime_cef::WebviewCefExt::with_cef_webview(page, |view| {
            let context = view
                .browser()
                .host()
                .and_then(|host| host.request_context());
            if let Some(cookies) = context.and_then(|context| context.cookie_manager(None)) {
                cookies.flush_store(None);
            }
        });
    }
}

/// Whether pages may be drawn by the graphics card. Chromium is only told when it starts.
/// Only looked at here: whoever opens the storage first also mends it, and says so.
fn accelerated(data: &Path) -> bool {
    let saved = Connection::open_with_flags(data.join("nagi.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|storage| {
            let ask = "SELECT value FROM settings WHERE key='preferences'";
            storage.query_row(ask, [], |row| row.get::<_, String>(0))
        });
    let saved = saved
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    Prefs::from_json(&saved).performance.hardware_acceleration
}

/// Programs can register an extension for Chrome with Windows, and Chromium would fetch it for
/// Nagi too. It reads whether it may before anybody can tell it, so a profile begins with that.
fn only_chosen_extensions(chromium: &Path) -> std::io::Result<()> {
    const NONE: &str = r#"{"extensions":{"block_external_extensions":true}}"#;
    for name in ["Default", "pages", "ui", "build-view"] {
        let profile = chromium.join(name);
        let file = profile.join("Preferences");
        if !file.exists() {
            std::fs::create_dir_all(&profile)?;
            std::fs::write(file, NONE)?;
        }
    }
    Ok(())
}

/// Normal runs persist `devtools.remote_debugging.allowed = false` in Chromium's `Local State`.
/// When a separate test run explicitly launches with `NAGI_DATA_DIR` and `--remote-debugging-port`
/// against an already-opened folder (such as right after an update), clear that persisted refusal
/// before `CefInitialize` reads `Local State`. Normal runs still pin it off.
fn allow_remote_debugging_in_local_state(chromium: &Path) {
    let path = chromium.join("Local State");
    let Ok(bytes) = std::fs::read(&path) else {
        return;
    };
    let Ok(mut json) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return;
    };
    let Some(flag) = json.pointer_mut("/devtools/remote_debugging/allowed") else {
        return;
    };
    if *flag == serde_json::Value::Bool(false) {
        *flag = serde_json::Value::Bool(true);
        if let Ok(updated) = serde_json::to_vec(&json) {
            let _ = std::fs::write(&path, updated);
        }
    }
}

pub(crate) fn runtime() -> Cef {
    let (users, data) = Users::open(root()).expect("Nagi could not open its folder");
    migrate::before_cef(&data);
    let chromium = data.join("chromium");
    only_chosen_extensions(&chromium).expect("Nagi could not open its folder");
    let mut cef = Cef::default()
        .root_cache_path(chromium.clone())
        // Nagi does not start rather than show a page without the sandbox.
        .sandbox(SandboxPolicy::Required)
        // It has no Google key to work with, so it would ask and protect nobody.
        .safe_browsing(false)
        .component_updates(false)
        .disable_features(QUIET_FEATURES.iter().copied())
        .command_line_args(QUIET.iter().map(|name| (*name, None::<String>)))
        .command_line_arg("--component-updater", Some(NO_UPDATES))
        .persist_session_cookies(true);
    if !accelerated(&data) {
        cef = cef.command_line_arg("--disable-gpu", None::<String>);
    }
    // Chromium treats a remote session as reduced motion when it cannot read the Windows
    // setting. Follow that setting, so Match Windows means what Windows says.
    if let Some(flag) = windows_motion() {
        cef = cef.command_line_arg(flag, None::<String>);
    }
    *OPENED.lock().unwrap_or_else(PoisonError::into_inner) = Some((users, data));
    // Only a separate copy, such as a test, may change how Chromium runs.
    let extra: Vec<String> = std::env::var("NAGI_CHROMIUM_ARGUMENTS")
        .ok()
        .filter(|_| std::env::var_os("NAGI_DATA_DIR").is_some())
        .and_then(|list| serde_json::from_str(&list).ok())
        .unwrap_or_default();
    extra.into_iter().fold(cef, |cef, argument| {
        let (name, value) = match argument.split_once('=') {
            Some((name, value)) => (name.to_owned(), Some(value.to_owned())),
            None => (argument, None),
        };
        match (name.as_str(), value.as_deref()) {
            ("--remote-debugging-port", Some(port)) => match port.parse() {
                Ok(port) => {
                    allow_remote_debugging_in_local_state(&chromium);
                    cef.remote_debugging(RemoteDebugging::Port {
                        port,
                        allowed_origins: vec!["*".into()],
                    })
                    .global_preference("devtools.remote_debugging.allowed", true)
                }
                Err(_) => cef,
            },
            // Passed as a switch, it would replace CEF's own list, which CEF cannot start
            // without.
            ("--disable-features", Some(names)) => cef.disable_features(names.split(',')),
            _ => cef.command_line_arg(name, value),
        }
    })
}

/// # Safety
/// Called once by CEF's bootstrap, which owns `sandbox` until this returns.
#[no_mangle]
pub unsafe extern "C" fn RunWinMain(
    _instance: *mut c_void,
    _command_line: *const u16,
    _show: i32,
    sandbox: *mut u8,
    _version: *mut c_void,
) -> i32 {
    // The last guard, for every process: whatever asked for it, no part of Chromium runs
    // without its sandbox.
    if std::env::args().any(|a| a == "--no-sandbox") {
        eprintln!("Nagi does not run without its sandbox.");
        return 1;
    }
    if crate::side_job() {
        return 0;
    }
    let Some(sandbox) = NonNull::new(sandbox) else {
        return 1;
    };
    let helper = std::env::args().any(|a| a.starts_with("--type="));
    if !helper {
        once::wait_for_the_last();
    }
    let _profile = if helper {
        None
    } else {
        match once::acquire(&root()) {
            Ok(Some(file)) => Some(file),
            Ok(None) => return 0,
            Err(error) => {
                eprintln!("Could not open the Chromium profile: {error}");
                return 1;
            }
        }
    };
    if !helper {
        once::end_at_once_on_exit();
        once::let_nothing_starve();
    }
    with_windows_bootstrap(sandbox, || {
        if helper {
            run_cef_helper_process()
        } else {
            crate::run()
        }
    });
    if !helper {
        once::end();
    }
    0
}
