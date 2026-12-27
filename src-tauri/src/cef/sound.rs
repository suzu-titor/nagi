//! How loud one tab is, and whether it can be heard. Muting is Chromium's own. Everything
//! between is done in the page by `volume.js`, as with WebView2, which is only put there once
//! somebody has turned the tab down.
use super::*;
use crate::cef::{frames, view};
use std::{cell::RefCell, collections::HashSet, rc::Rc};
use tauri_runtime_cef::cef::{self, ImplBrowser};

const VOLUME_JS: &str = include_str!("../browser/volume.js");
const GROUP: &str = "volume";

/// Tabs that have been turned down, by the number of their page. Their pages may hold the script.
static TOUCHED: std::sync::LazyLock<Mutex<HashSet<u64>>> = std::sync::LazyLock::new(Mutex::default);

fn touched() -> MutexGuard<'static, HashSet<u64>> {
    TOUCHED.lock().unwrap_or_else(|e| e.into_inner())
}

/// The script for a volume, for a document that is `early`: it has made no sound yet.
fn script(volume: i64, early: bool) -> String {
    let level = volume.clamp(0, 100) as f64 / 100.;
    let script = VOLUME_JS.trim_end().trim_end_matches(';');
    format!("({script})({level},{early})")
}

/// Gives a page the sound its tab was left with. Before it goes anywhere.
pub(super) fn prepare(browser: &cef::Browser, instance: u64, volume: i64, muted: bool) {
    view::mute(browser, muted || volume == 0);
    frames::clear(browser, GROUP);
    if volume != 100 {
        touched().insert(instance);
        frames::add(browser, GROUP, script(volume, true));
    }
}

/// Sets how loud an open page is. `heard` gets an answer from each document: whether its sound
/// could be reached.
pub(super) fn set(
    browser: &cef::Browser,
    instance: u64,
    (volume, muted): (i64, bool),
    heard: mpsc::Sender<bool>,
) {
    prepare(browser, instance, volume, muted);
    // A tab that was never turned down has nothing in its pages, and stays that way.
    if volume == 0 || !touched().contains(&instance) {
        let _ = heard.send(true);
        return;
    }
    frames::everywhere(browser, &script(volume, false), move |reached| {
        let _ = heard.send(reached == true);
    });
}

pub(super) fn forget(app: &AppHandle, id: &str) {
    if let Some(page) = app.state::<Browser>().pages().get(id) {
        touched().remove(&page.instance);
    }
}

/// How many running players of the document are silent.
const SILENT: &str = "[...document.querySelectorAll('video,audio')]\
    .filter(e => !e.paused && (e.muted || !e.volume)).length";
/// The sound can be turned off without an event, so a page that plays is asked now and then.
const ASK_EVERY: Duration = Duration::from_secs(1);

/// The players of a page that run now, by the names DevTools gives them. CEF does not say when
/// a page makes sound, and one that does must not be put to sleep.
pub(crate) struct Players {
    app: AppHandle,
    browser: cef::Browser,
    running: RefCell<HashSet<String>>,
    silent: std::cell::Cell<usize>,
    audible: std::cell::Cell<bool>,
    asking: std::cell::Cell<bool>,
    tell: Box<dyn Fn(bool)>,
}

thread_local! {
    static PLAYERS: RefCell<HashMap<i32, Rc<Players>>> = RefCell::new(HashMap::new());
}

/// Follows what a page plays. `tell` hears when it starts and stops being heard.
pub(crate) fn watch(app: &AppHandle, browser: &cef::Browser, tell: impl Fn(bool) + 'static) {
    let players = Players {
        app: app.clone(),
        browser: browser.clone(),
        running: RefCell::default(),
        silent: Default::default(),
        audible: Default::default(),
        asking: Default::default(),
        tell: Box::new(tell),
    };
    PLAYERS.with_borrow_mut(|all| all.insert(browser.identifier(), Rc::new(players)));
}

fn of(browser: i32) -> Option<Rc<Players>> {
    PLAYERS.with_borrow(|all| all.get(&browser).cloned())
}

pub(crate) fn closed(browser: &cef::Browser) {
    let gone = PLAYERS.with_borrow_mut(|all| all.remove(&browser.identifier()));
    drop(gone);
}

/// Whether the page can be heard, as it was last known.
pub(crate) fn audible(browser: &cef::Browser) -> bool {
    of(browser.identifier()).is_some_and(|p| p.audible.get())
}

/// A new document: the players of the last one are gone.
pub(crate) fn arrived(browser: &cef::Browser) {
    if let Some(players) = of(browser.identifier()) {
        players.running.borrow_mut().clear();
        settle(&players);
    }
}

pub(crate) fn heard(browser: &cef::Browser, session: &str, event: &str, params: &Value) {
    let Some(players) = of(browser.identifier()) else {
        return;
    };
    if event == "Target.detachedFromTarget" {
        if let Some(frame) = params["sessionId"].as_str() {
            let of = format!("{frame}/");
            players
                .running
                .borrow_mut()
                .retain(|name| !name.starts_with(&of));
            settle(&players);
        }
        return;
    }
    let Some((name, runs)) = player(session, event, params) else {
        return;
    };
    if runs {
        players.running.borrow_mut().insert(name);
    } else {
        players.running.borrow_mut().remove(&name);
    }
    settle(&players);
    if runs && !players.asking.replace(true) {
        ask(&players);
    }
}

fn settle(players: &Players) {
    let audible = players.running.borrow().len() > players.silent.get();
    if players.audible.replace(audible) != audible {
        (players.tell)(audible);
    }
}

/// Counts the silent players of every document, again and again until nothing plays.
fn ask(players: &Rc<Players>) {
    if players.running.borrow().is_empty() {
        players.asking.set(false);
        players.silent.set(0);
        return settle(players);
    }
    let count = Rc::new(std::cell::Cell::new(0));
    let (sum, own) = (count.clone(), Rc::downgrade(players));
    frames::everywhere(&players.browser, SILENT, move |n| {
        sum.set(sum.get() + n.as_u64().unwrap_or(0) as usize);
        if let Some(players) = own.upgrade() {
            players.silent.set(sum.get());
            settle(&players);
        }
    });
    let (app, id) = (players.app.clone(), players.browser.identifier());
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(ASK_EVERY);
        let _ = app.run_on_main_thread(move || {
            if let Some(players) = of(id) {
                ask(&players);
            }
        });
    });
}

/// Which player an event is about, and whether it runs now.
fn player(session: &str, event: &str, params: &Value) -> Option<(String, bool)> {
    let (id, runs) = match event {
        "Media.playerEventsAdded" => {
            let runs = params["events"].as_array()?.iter().rev().find_map(|e| {
                let detail: Value = serde_json::from_str(e["value"].as_str()?).ok()?;
                match detail["event"].as_str()? {
                    "kPlay" => Some(true),
                    // Not "kEnded": sound on repeat reports it each time around.
                    "kPause" | "kWebMediaPlayerDestroyed" => Some(false),
                    _ => None,
                }
            })?;
            (&params["playerId"], runs)
        }
        "WebAudio.contextCreated" | "WebAudio.contextChanged" => (
            &params["context"]["contextId"],
            params["context"]["contextState"] == "running",
        ),
        "WebAudio.contextWillBeDestroyed" => (&params["contextId"], false),
        _ => return None,
    };
    Some((format!("{session}/{}", id.as_str()?), runs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_what_plays_and_what_has_stopped() {
        let media = |event: &str| {
            let value = json!({ "event": event }).to_string();
            let params = json!({
                "playerId": "a",
                "events": [{ "value": value }, { "value": "{\"event\":\"kSeek\"}" }],
            });
            player("frame", "Media.playerEventsAdded", &params)
        };
        let a = |runs| Some(("frame/a".to_owned(), runs));
        assert_eq!(media("kPlay"), a(true));
        assert_eq!(media("kPause"), a(false));
        assert_eq!(media("kWebMediaPlayerDestroyed"), a(false));
        assert_eq!(media("kEnded"), None, "a song on repeat goes on");
        let context = |state: &str| {
            let params = json!({ "context": { "contextId": "b", "contextState": state } });
            player("", "WebAudio.contextChanged", &params)
        };
        assert_eq!(context("running"), Some(("/b".into(), true)));
        assert_eq!(context("suspended"), Some(("/b".into(), false)));
    }
}
