//! What Chromium keeps for a site, in the profile that every page shares.
use super::*;
use crate::{
    cef::{
        chrome::{self, Room},
        view,
    },
    engine::Done,
    error::Result,
};
use std::{cell::RefCell, collections::HashMap, os::raw::c_int, rc::Rc, sync::Arc};
use tauri_runtime_cef::cef::*;

/// Which cookies of other sites a page may use: 0 is all and 1 is none.
const COOKIES: &str = "profile.cookie_controls_mode";

/// Chromium has no lists of trackers as WebView2 does. Mist has, and here the choice is whether
/// other sites may keep cookies in a page.
pub fn set_tracking_on_core(browser: &Browser, level: TrackingLevel) -> Done {
    let mode = i32::from(level == TrackingLevel::Strict);
    view::prefer(browser, COOKIES, mode.into());
    Ok(())
}

pub fn get_tracking_on_core(browser: &Browser) -> windows_core::Result<TrackingLevel> {
    let strict = view::preference(browser, COOKIES) == Some(1.into());
    Ok(if strict {
        TrackingLevel::Strict
    } else {
        TrackingLevel::Off
    })
}

pub fn clear_browsing_data_profile(
    app: &AppHandle,
    kinds: &[BrowsingDataKind],
    span: BrowsingDataSpan,
    timeout: Duration,
) -> Result<()> {
    let names: Vec<&str> = kinds
        .iter()
        .filter_map(|kind| match kind {
            BrowsingDataKind::Cookies => Some("browser.clear_data.cookies"),
            BrowsingDataKind::Cache => Some("browser.clear_data.cache"),
            BrowsingDataKind::Downloads => Some("browser.clear_data.download_history"),
            // Chromium keeps none here. Nagi's own is cleared by itself.
            BrowsingDataKind::History => None,
        })
        .collect();
    if names.is_empty() {
        return Ok(());
    }
    // `browsing_data::TimePeriod`. Its month has four weeks.
    let period = match span {
        BrowsingDataSpan::Hour => 0,
        BrowsingDataSpan::Day => 1,
        BrowsingDataSpan::Week => 2,
        BrowsingDataSpan::Month => 3,
        BrowsingDataSpan::All => 4,
    };
    let names = serde_json::to_string(&names).unwrap_or_default();
    // The part of the page that clears ends all of Chromium when it answers without having been
    // started, as its own dialog does when it opens.
    let js = format!(
        "import('chrome://resources/js/cr.js')\
         .then(cr => cr.sendWithPromise('initializeClearBrowsingData')\
         .then(() => cr.sendWithPromise('clearBrowsingData', {names}, {period})))\
         .then(() => true)"
    );
    chrome::ask(app, Room::Settings, None, &js, timeout).map(|_| ())
}

/// What Chromium calls each of the permissions: for itself, and in its settings.
const KINDS: &[(PermissionKind, ContentSettingTypes, &str)] = &[
    (
        PermissionKind::Camera,
        ContentSettingTypes::MEDIASTREAM_CAMERA,
        "media_stream_camera",
    ),
    (
        PermissionKind::Microphone,
        ContentSettingTypes::MEDIASTREAM_MIC,
        "media_stream_mic",
    ),
    (
        PermissionKind::Location,
        ContentSettingTypes::GEOLOCATION,
        "geolocation",
    ),
    (
        PermissionKind::Notifications,
        ContentSettingTypes::NOTIFICATIONS,
        "notifications",
    ),
    (
        PermissionKind::Clipboard,
        ContentSettingTypes::CLIPBOARD_READ_WRITE,
        "clipboard",
    ),
    (
        PermissionKind::Sensors,
        ContentSettingTypes::SENSORS,
        "sensors",
    ),
    (
        PermissionKind::AutoDownloads,
        ContentSettingTypes::AUTOMATIC_DOWNLOADS,
        "automatic_downloads",
    ),
    (
        PermissionKind::FileReadWrite,
        ContentSettingTypes::FILE_SYSTEM_WRITE_GUARD,
        "file_system_write_guard",
    ),
    (
        PermissionKind::Autoplay,
        ContentSettingTypes::AUTOPLAY,
        "autoplay",
    ),
    (
        PermissionKind::LocalFonts,
        ContentSettingTypes::LOCAL_FONTS,
        "local_fonts",
    ),
    (
        PermissionKind::Midi,
        ContentSettingTypes::MIDI_SYSEX,
        "midi_sysex",
    ),
    (
        PermissionKind::WindowManagement,
        ContentSettingTypes::WINDOW_MANAGEMENT,
        "window_placement",
    ),
];

fn setting_of(kind: PermissionKind) -> Option<ContentSettingTypes> {
    let row = KINDS.iter().find(|(own, ..)| *own == kind)?;
    Some(row.1)
}

/// The site of a rule that Chromium wrote down, as "https://a.com:443,*".
fn site_of(pattern: &str) -> Option<String> {
    let site = pattern.split(',').next()?;
    // A rule for every address, or for many at once, is not one of Nagi's.
    if site.contains('*') {
        return None;
    }
    normalize_origin(site).ok()
}

pub fn list_permissions(app: &AppHandle) -> Result<Vec<SitePermission>> {
    let (tx, rx) = mpsc::channel();
    crate::browser::with_pages_profile(app, move |browser| {
        let mut list = Vec::new();
        for (kind, _, name) in KINDS {
            let name = format!("profile.content_settings.exceptions.{name}");
            let rules = view::preference(browser, &name).unwrap_or_default();
            for (pattern, rule) in rules.as_object().into_iter().flatten() {
                let state = match rule["setting"].as_i64() {
                    Some(1) => PermissionState::Allow,
                    Some(2) => PermissionState::Deny,
                    _ => continue,
                };
                if let Some(origin) = site_of(pattern) {
                    list.push(SitePermission {
                        origin,
                        kind: *kind,
                        state,
                    });
                }
            }
        }
        let _ = tx.send(list);
        Ok(())
    })?;
    rx.recv_timeout(Duration::from_secs(6))
        .map_err(|_| AppError::Unavailable("Reading site permissions timed out.".into()))
}

fn write(browser: &Browser, origin: &str, setting: ContentSettingTypes, state: PermissionState) {
    let Some(context) = browser.host().and_then(|host| host.request_context()) else {
        return;
    };
    let site = CefString::from(origin);
    let value = match state {
        PermissionState::Allow => ContentSettingValues::ALLOW,
        PermissionState::Deny => ContentSettingValues::BLOCK,
        PermissionState::Default => ContentSettingValues::DEFAULT,
    };
    context.set_content_setting(Some(&site), Some(&site), setting, value);
}

pub(crate) fn apply_migrated_permission(
    browser: &Browser,
    origin: &str,
    pref_name: &str,
    state: PermissionState,
) -> bool {
    let Some((_, setting, _)) = KINDS.iter().find(|(_, _, name)| *name == pref_name) else {
        return false;
    };
    let Some(context) = browser.host().and_then(|host| host.request_context()) else {
        return false;
    };
    let site = CefString::from(origin);
    let value = match state {
        PermissionState::Allow => ContentSettingValues::ALLOW,
        PermissionState::Deny => ContentSettingValues::BLOCK,
        PermissionState::Default => ContentSettingValues::DEFAULT,
    };
    context.set_content_setting(Some(&site), Some(&site), *setting, value);
    context.content_setting(Some(&site), Some(&site), *setting) == value
}

pub fn set_permission(
    app: &AppHandle,
    origin: String,
    kind: PermissionKind,
    state: PermissionState,
) -> Result<()> {
    let setting =
        setting_of(kind).ok_or_else(|| AppError::Invalid("Unknown permission kind.".into()))?;
    crate::browser::with_pages_profile(app, move |browser| {
        write(browser, &origin, setting, state);
        Ok(())
    })
}

/// Who answers when a page wants something.
pub(crate) enum Rule {
    /// The person, about the page of this tab or app.
    Ask(String),
    /// Nagi, each time anew.
    Say(bool),
    /// Chromium asks in its own way, in a window where Nagi has no room to.
    Chromium,
}

type Rules = Arc<dyn Fn(PermissionKind, &str) -> Rule + Send + Sync>;

/// Allowed for as long as a page is there. Chromium itself would remember it for ever.
struct Once {
    browser: Browser,
    origin: String,
    setting: ContentSettingTypes,
}

thread_local! {
    static ONCE: RefCell<HashMap<i32, Vec<Once>>> = RefCell::new(HashMap::new());
}

/// Takes back what a page was allowed only this once. It goes to another address, or closes.
pub(crate) fn left(browser: &Browser) {
    let gone = ONCE.with_borrow_mut(|all| all.remove(&browser.identifier()));
    for once in gone.unwrap_or_default() {
        write(
            &once.browser,
            &once.origin,
            once.setting,
            PermissionState::Default,
        );
    }
}

/// What a page wants, as Nagi names it. None when a part of it has no name here.
fn wanted(bits: u32, table: &[(u32, PermissionKind)]) -> Option<Vec<PermissionKind>> {
    let known = table.iter().fold(0, |all, (bit, _)| all | bit);
    let kinds = table.iter().filter(|(bit, _)| bits & bit != 0);
    (bits & !known == 0 && bits != 0).then(|| kinds.map(|(_, kind)| *kind).collect())
}

/// `cef_permission_request_types_t`.
const PROMPTS: &[(u32, PermissionKind)] = &[
    (1 << 2, PermissionKind::Camera),
    (1 << 4, PermissionKind::Clipboard),
    (1 << 7, PermissionKind::LocalFonts),
    (1 << 8, PermissionKind::Location),
    (1 << 12, PermissionKind::Microphone),
    (1 << 13, PermissionKind::Midi),
    (1 << 14, PermissionKind::AutoDownloads),
    (1 << 15, PermissionKind::Notifications),
    (1 << 23, PermissionKind::WindowManagement),
    (1 << 24, PermissionKind::FileReadWrite),
    (1 << 28, PermissionKind::Sensors),
];
/// `cef_media_access_permission_types_t`, without what is on the screen.
const DEVICES: &[(u32, PermissionKind)] =
    &[(1, PermissionKind::Microphone), (2, PermissionKind::Camera)];

struct Asked {
    app: AppHandle,
    browser: Browser,
    origin: String,
    rules: Rules,
    /// Whether Chromium itself writes down what is answered.
    noted: bool,
}

type Done1 = Box<dyn FnOnce(bool)>;

/// Asks for one thing after another. The first that is refused ends it.
fn each(asked: Rc<Asked>, mut kinds: Vec<PermissionKind>, done: Done1) {
    let Some(kind) = kinds.pop() else {
        return done(true);
    };
    let Some(setting) = setting_of(kind) else {
        return done(false);
    };
    let next = {
        let asked = asked.clone();
        move |allow: bool, remember: bool| {
            let (browser, origin) = (&asked.browser, &asked.origin);
            if remember {
                let state = if allow {
                    PermissionState::Allow
                } else {
                    PermissionState::Deny
                };
                write(browser, origin, setting, state);
            } else if asked.noted && allow {
                let once = Once {
                    browser: browser.clone(),
                    origin: origin.clone(),
                    setting,
                };
                ONCE.with_borrow_mut(|all| {
                    all.entry(browser.identifier()).or_default().push(once);
                });
            }
            if allow {
                each(asked, kinds, done);
            } else {
                done(false);
            }
        }
    };
    match (asked.rules)(kind, &asked.origin) {
        Rule::Say(allow) => next(allow, false),
        // Asked before only by what Chromium does not look up itself.
        _ if !asked.noted && kept(&asked, setting).is_some() => {
            next(kept(&asked, setting) == Some(true), false);
        }
        Rule::Ask(id) => {
            let (app, origin) = (asked.app.clone(), asked.origin.clone());
            prompts::ask(&app, &id, origin, kind, true, next);
        }
        Rule::Chromium => next(false, false),
    }
}

fn kept(asked: &Asked, setting: ContentSettingTypes) -> Option<bool> {
    let context = asked.browser.host()?.request_context()?;
    let site = CefString::from(asked.origin.as_str());
    match context.content_setting(Some(&site), Some(&site), setting) {
        ContentSettingValues::ALLOW => Some(true),
        ContentSettingValues::BLOCK => Some(false),
        _ => None,
    }
}

wrap_permission_handler! {
    struct Permissions {
        app: AppHandle,
        rules: Rules,
    }

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            origin: Option<&CefString>,
            wants: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> c_int {
            let Some(callback) = callback.cloned() else { return 0 };
            let kinds = wanted(wants, DEVICES);
            // Chromium has a window of its own to choose a screen in.
            let (Some(kinds), Some(asked)) = (kinds, self.asked(browser, origin, false)) else {
                return 0;
            };
            if self.is_chromiums(&kinds, &asked) {
                return 0;
            }
            each(Rc::new(asked), kinds, Box::new(move |allow| {
                callback.cont(if allow { wants } else { 0 });
            }));
            1
        }

        fn on_show_permission_prompt(
            &self,
            browser: Option<&mut Browser>,
            _prompt: u64,
            origin: Option<&CefString>,
            wants: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> c_int {
            let Some(callback) = callback.cloned() else { return 0 };
            let kinds = wanted(wants, PROMPTS);
            let (Some(kinds), Some(asked)) = (kinds, self.asked(browser, origin, true)) else {
                callback.cont(PermissionRequestResult::DISMISS);
                return 1;
            };
            if self.is_chromiums(&kinds, &asked) {
                return 0;
            }
            each(Rc::new(asked), kinds, Box::new(move |allow| {
                // Dismissed, not denied: Chromium remembers that a site was denied.
                callback.cont(if allow {
                    PermissionRequestResult::ACCEPT
                } else {
                    PermissionRequestResult::DISMISS
                });
            }));
            1
        }
    }
}

impl Permissions {
    fn asked(
        &self,
        browser: Option<&mut Browser>,
        origin: Option<&CefString>,
        noted: bool,
    ) -> Option<Asked> {
        Some(Asked {
            app: self.app.clone(),
            browser: browser?.clone(),
            origin: normalize_origin(&origin?.to_string()).ok()?,
            rules: self.rules.clone(),
            noted,
        })
    }
    fn is_chromiums(&self, kinds: &[PermissionKind], asked: &Asked) -> bool {
        let mut rules = kinds.iter().map(|kind| (self.rules)(*kind, &asked.origin));
        rules.any(|rule| matches!(rule, Rule::Chromium))
    }
}

/// Answers what a page asks for by these rules.
pub(crate) fn permissions(
    app: &AppHandle,
    rules: impl Fn(PermissionKind, &str) -> Rule + Send + Sync + 'static,
) -> PermissionHandler {
    Permissions::new(app.clone(), Arc::new(rules))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_is_read_from_the_rule_that_was_written_for_it() {
        assert_eq!(
            site_of("https://a.example:443,*").as_deref(),
            Some("https://a.example")
        );
        assert_eq!(
            site_of("http://localhost:8080,*").as_deref(),
            Some("http://localhost:8080")
        );
        assert_eq!(site_of("[*.]a.example,*"), None);
        assert_eq!(site_of("*,*"), None);
    }

    #[test]
    fn what_has_no_name_here_is_not_asked_for() {
        assert_eq!(
            wanted(3, DEVICES),
            Some(vec![PermissionKind::Microphone, PermissionKind::Camera])
        );
        assert_eq!(
            wanted(1 << 8, PROMPTS),
            Some(vec![PermissionKind::Location])
        );
        // Location together with something that Nagi does not know.
        assert_eq!(wanted(1 << 8 | 1 << 21, PROMPTS), None);
        assert_eq!(wanted(0, PROMPTS), None);
    }
}
