//! Links to other programs, such as a mail address or a meeting. The page only asks, and WebView2
//! never opens one by itself. An address to write to or to call opens at once after a press, as
//! nothing is sent by that. Any other program opens after the person said yes in Nagi.

use super::{tell_about, view, AppError, Result};
use serde_json::json;
use std::{collections::HashMap, sync::Mutex};
use tauri::AppHandle;
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*};
use windows::Win32::UI::{
    Shell::{AssocQueryStringW, ShellExecuteW, ASSOCF_IS_PROTOCOL, ASSOCSTR_FRIENDLYAPPNAME},
    WindowsAndMessaging::SW_SHOWNORMAL,
};
use windows_core::{w, BOOL, HSTRING, PWSTR};

/// Written and called by the person themselves in the program that opens.
const AT_ONCE: [&str; 3] = ["mailto", "tel", "sms"];
/// Parts of Windows that a website has no business with, and ways to run something.
const NEVER: [&str; 26] = [
    "about",
    "blob",
    "data",
    "file",
    "hcp",
    "http",
    "https",
    "ie.http",
    "its",
    "javascript",
    "ldap",
    "mk",
    "ms-appinstaller",
    "ms-cxh",
    "ms-cxh-full",
    "ms-help",
    "ms-its",
    "ms-msdt",
    "ms-officecmd",
    "ms-search",
    "res",
    "search",
    "search-ms",
    "shell",
    "vbscript",
    "view-source",
];
const LONGEST: usize = 8192;

/// What each tab's page asked for last.
static ASKED: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// The kind of a link that may leave Nagi at all.
fn scheme(link: &str) -> Option<String> {
    let scheme = tauri::Url::parse(link).ok()?.scheme().to_owned();
    (link.len() <= LONGEST && !link.contains('\0') && !NEVER.contains(&scheme.as_str()))
        .then_some(scheme)
}

/// What the program that opens such links calls itself.
fn program(scheme: &str) -> Option<String> {
    let mut name = [0u16; 128];
    let mut length = name.len() as u32;
    let found = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_FRIENDLYAPPNAME,
            &HSTRING::from(scheme),
            None,
            Some(PWSTR(name.as_mut_ptr())),
            &mut length,
        )
    };
    let name = String::from_utf16_lossy(&name[..(length as usize).saturating_sub(1).min(127)]);
    (found.is_ok() && !name.trim().is_empty()).then(|| name.trim().to_owned())
}

fn open(link: String) {
    // The program may take its time to start.
    std::thread::spawn(move || unsafe {
        let link = HSTRING::from(link);
        ShellExecuteW(None, w!("open"), &link, None, None, SW_SHOWNORMAL);
    });
}

/// A frame of a page asks. The page itself is heard before, where it sets out for the link.
pub(super) unsafe fn launching(
    app: &AppHandle,
    tab: &str,
    args: &ICoreWebView2LaunchingExternalUriSchemeEventArgs,
) -> windows_core::Result<()> {
    // Refused first, whatever happens next.
    args.SetCancel(true)?;
    let (mut link, mut from) = (PWSTR::null(), PWSTR::null());
    let mut pressed = BOOL::default();
    args.Uri(&mut link)?;
    args.InitiatingOrigin(&mut from)?;
    args.IsUserInitiated(&mut pressed)?;
    asked(
        app,
        tab,
        take_pwstr(link),
        &take_pwstr(from),
        pressed.as_bool(),
    );
    Ok(())
}

/// `from` is the page that has the link, and `pressed` whether the person followed it.
pub(super) fn asked(app: &AppHandle, tab: &str, link: String, from: &str, pressed: bool) {
    let Some(scheme) = scheme(&link) else {
        return;
    };
    let program = program(&scheme);
    if program.is_some() && pressed && AT_ONCE.contains(&scheme.as_str()) {
        return open(link);
    }
    if program.is_some() {
        let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
        asked.get_or_insert_default().insert(tab.to_owned(), link);
    } else if !pressed {
        return;
    }
    let told = json!({ "tabId": tab, "from": from, "scheme": scheme, "program": program });
    tell_about(app, tab, "browser:outside", told);
}

/// The link that waits for a tab. A page may have asked for another program since the question
/// was put, and the yes was not meant for that one.
fn waiting(all: &mut HashMap<String, String>, tab: &str, asked: &str) -> Option<String> {
    all.remove(tab)
        .filter(|link| scheme(link).as_deref() == Some(asked))
}

/// The person said yes to what the page of this tab asked for.
#[tauri::command(async)]
pub fn browser_open_outside(app: AppHandle, id: String, scheme: String) -> Result<()> {
    view(&app, &id)?;
    let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    let link = asked
        .as_mut()
        .and_then(|all| waiting(all, &id, &scheme))
        .ok_or_else(|| AppError::NotFound("That link is no longer waiting.".into()))?;
    open(link);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_yes_counts_for_the_program_that_was_named() {
        let mut all = HashMap::from([("tab".into(), "spotify:track:1".into())]);
        assert_eq!(waiting(&mut all, "other", "spotify"), None);
        assert_eq!(waiting(&mut all, "tab", "zoommtg"), None);
        assert_eq!(
            waiting(&mut all, "tab", "spotify"),
            None,
            "it is asked for again"
        );
        all.insert("tab".into(), "spotify:track:1".into());
        assert!(waiting(&mut all, "tab", "spotify").is_some());
    }

    #[test]
    fn a_page_reaches_programs_but_not_windows_itself() {
        for (link, kind) in [
            ("mailto:harbour@example.org", "mailto"),
            ("MAILTO:harbour@example.org", "mailto"),
            ("zoommtg://example.org/join?confno=1", "zoommtg"),
            ("spotify:track:1", "spotify"),
        ] {
            assert_eq!(scheme(link).as_deref(), Some(kind), "{link}");
        }
        for link in [
            "ms-msdt:/id PCWDiagnostic",
            "Search-MS:query=a",
            "file:///C:/Windows",
            "javascript:alert(1)",
            "https://example.org",
            "no scheme",
            "zoommtg:a\0b",
        ] {
            assert_eq!(scheme(link), None, "{link}");
        }
        assert_eq!(scheme(&format!("zoommtg:{}", "a".repeat(LONGEST))), None);
    }

    #[test]
    fn a_link_no_program_opens_has_no_name() {
        assert_eq!(program("nagi-nobody-has-this"), None);
    }
}
