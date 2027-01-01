//! Nagi as the browser that Windows opens links with, written under the person's own keys only.
use super::*;
use crate::error::Result;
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
            ApplicationAssociationRegistration, IApplicationAssociationRegistration, ShellExecuteW,
            AL_EFFECTIVE, AT_URLPROTOCOL,
        },
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};
use windows_core::{w, HSTRING, PCWSTR};

pub const PROD_REG_ROOT: &str = "Software";
/// Previous name kept only so updates migrate existing HKCU browser registrations cleanly.
pub const LEGACY_APP_NAME: &str = "Nagi";
// Keep PROG_ID ("NagiHTML") stable forever so Windows' default-browser UserChoice stays valid.
#[cfg(not(all(feature = "cef", feature = "side-by-side")))]
pub const PROG_ID: &str = "NagiHTML";
#[cfg(all(feature = "cef", feature = "side-by-side"))]
pub const PROG_ID: &str = "NagiChromiumHTML";
// Single visible name constant for Rust (overridable via NAGI_DISPLAY_NAME at build time).
#[cfg(not(all(feature = "cef", feature = "side-by-side")))]
pub const APP_NAME: &str = match option_env!("NAGI_DISPLAY_NAME") {
    Some(name) if !name.is_empty() => name,
    _ => "Nagi",
};
#[cfg(all(feature = "cef", feature = "side-by-side"))]
pub const APP_NAME: &str = match option_env!("NAGI_DISPLAY_NAME") {
    Some(name) if !name.is_empty() => name,
    _ => "Nagi Chromium",
};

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

    set_sz(&class, None, &format!("{APP_NAME} Web Document"))?;
    set_sz(&class, Some("URL Protocol"), "")?;
    set_sz(&format!("{class}\\DefaultIcon"), None, &icon)?;
    set_sz(&format!("{class}\\shell\\open\\command"), None, &launch_url)?;

    set_sz(&reg_apps, Some(APP_NAME), &caps)?;
    // When renamed on the unified product, remove the legacy entry so Windows shows one browser.
    if !cfg!(feature = "side-by-side") && !APP_NAME.eq_ignore_ascii_case(LEGACY_APP_NAME) {
        let _ = delete_value(&reg_apps, LEGACY_APP_NAME);
        let _ = delete_tree(&format!(
            "{root}\\Clients\\StartMenuInternet\\{LEGACY_APP_NAME}"
        ));
    }
    Ok(())
}

/// If a renamed unified build sees an older `"Nagi"` browser registration, move it to `APP_NAME`
/// while preserving `PROG_ID` (`NagiHTML`).
pub fn migrate_legacy_registration_in(root: &str, exe: &Path) -> Result<()> {
    if cfg!(feature = "side-by-side") || APP_NAME.eq_ignore_ascii_case(LEGACY_APP_NAME) {
        return Ok(());
    }
    let has_legacy = read_sz(
        &format!("{root}\\RegisteredApplications"),
        Some(LEGACY_APP_NAME),
    )
    .is_some_and(|v| !v.is_empty());
    if has_legacy {
        register_in(root, exe)?;
    }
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
            if let Ok(prog_id) = aar.QueryCurrentDefault(&scheme_w, AT_URLPROTOCOL, AL_EFFECTIVE) {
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
    let http_default = current_url_default("http").is_some_and(|p| p.eq_ignore_ascii_case(PROG_ID));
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
