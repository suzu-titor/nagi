//! The documents of a page. Chromium keeps frames of other sites in processes of their own, and
//! DevTools speaks with each of those apart. This follows them all, so that a script reaches
//! every document there is and every one that comes, before the page's own scripts run in it.
use super::view;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap},
    rc::Rc,
};
use tauri_runtime_cef::cef::*;

/// What DevTools reports: the frame's session, the event, and what it says.
type Heard = Rc<dyn Fn(&Browser, &str, &str, &Value)>;

struct Script {
    number: u64,
    group: &'static str,
    source: String,
}

#[derive(Default)]
struct Session {
    /// The documents, by the number of the world the page's own scripts run in.
    worlds: HashMap<i64, usize>,
    /// The names DevTools gave the scripts here.
    named: HashMap<u64, String>,
}

struct Page {
    /// Kept so that the events go on.
    _watch: Option<Registration>,
    /// The page itself is the one without a name.
    sessions: BTreeMap<String, Session>,
    scripts: Vec<Script>,
    next: u64,
    heard: Heard,
}

thread_local! {
    static PAGES: RefCell<HashMap<i32, Page>> = RefCell::new(HashMap::new());
}

fn with<T>(browser: &Browser, work: impl FnOnce(&mut Page) -> T) -> Option<T> {
    PAGES.with_borrow_mut(|all| all.get_mut(&browser.identifier()).map(work))
}

wrap_dev_tools_message_observer! {
    struct Watch;

    impl DevToolsMessageObserver {
        fn on_dev_tools_message(
            &self,
            browser: Option<&mut Browser>,
            message: Option<&[u8]>,
        ) -> std::os::raw::c_int {
            if let (Some(browser), Some(message)) = (browser, message) {
                if !view::answered(message) {
                    event(browser, message);
                }
            }
            1
        }
    }
}

/// Follows a page from its first moment. Done twice, it changes nothing.
pub(crate) fn follow(
    browser: &Browser,
    heard: impl Fn(&Browser, &str, &str, &Value) + 'static,
) -> bool {
    let id = browser.identifier();
    if PAGES.with_borrow(|all| all.contains_key(&id)) {
        return false;
    }
    let mut watch = Watch::new();
    let watch = browser
        .host()
        .and_then(|host| host.add_dev_tools_message_observer(Some(&mut watch)));
    let page = Page {
        _watch: watch,
        sessions: BTreeMap::new(),
        scripts: Vec::new(),
        next: 0,
        heard: Rc::new(heard),
    };
    PAGES.with_borrow_mut(|all| all.insert(id, page));
    begin(browser, "");
    true
}

pub(crate) fn forget(browser: &Browser) {
    let id = browser.identifier();
    let page = PAGES.with_borrow_mut(|all| all.remove(&id));
    // Outside the borrow: letting go of the watch can call back.
    drop(page);
    view::forget(id);
}

/// A frame that waits to be told how it is followed, or the page itself.
fn begin(browser: &Browser, session: &str) {
    let scripts = with(browser, |page| {
        page.sessions.insert(session.to_owned(), Session::default());
        let all = page.scripts.iter();
        all.map(|s| (s.number, s.source.clone()))
            .collect::<Vec<_>>()
    });
    view::tell(browser, session, "Page.enable", json!({}));
    view::tell(browser, session, "Runtime.enable", json!({}));
    for what in ["Media.enable", "WebAudio.enable"] {
        view::tell(browser, session, what, json!({}));
    }
    // Only frames. A worker that waited here for nobody would never start.
    let frames = json!({
        "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true,
        "filter": [{ "type": "iframe" }],
    });
    view::tell(browser, session, "Target.setAutoAttach", frames);
    for (number, source) in scripts.unwrap_or_default() {
        put(browser, session, number, &source);
    }
    if !session.is_empty() {
        let go = "Runtime.runIfWaitingForDebugger";
        view::tell(browser, session, go, json!({}));
    }
}

wrap_task! {
    struct Begin {
        browser: Browser,
        session: String,
    }

    impl Task {
        fn execute(&self) {
            begin(&self.browser, &self.session);
        }
    }
}

fn put(browser: &Browser, session: &str, number: u64, source: &str) {
    let (again, name) = (browser.clone(), session.to_owned());
    let method = "Page.addScriptToEvaluateOnNewDocument";
    view::ask(
        browser,
        session,
        method,
        json!({ "source": source }),
        move |raw| {
            let given =
                view::read(raw).and_then(|answer| answer["identifier"].as_str().map(str::to_owned));
            let Some(given) = given else { return };
            let late = with(&again, |page| {
                let wanted = page.scripts.iter().any(|s| s.number == number);
                match page.sessions.get_mut(&name).filter(|_| wanted) {
                    Some(session) => {
                        session.named.insert(number, given.clone());
                        false
                    }
                    None => true,
                }
            });
            // Taken back before DevTools had a name for it.
            if late == Some(true) {
                take(&again, &name, &given);
            }
        },
    );
}

fn take(browser: &Browser, session: &str, given: &str) {
    let method = "Page.removeScriptToEvaluateOnNewDocument";
    view::tell(browser, session, method, json!({ "identifier": given }));
}

/// Runs a script in every document that comes from now on, until its group is cleared.
pub(crate) fn add(browser: &Browser, group: &'static str, source: String) {
    let known = with(browser, |page| {
        page.next += 1;
        let number = page.next;
        let sessions: Vec<_> = page.sessions.keys().cloned().collect();
        page.scripts.push(Script {
            number,
            group,
            source: source.clone(),
        });
        (number, sessions)
    });
    if let Some((number, sessions)) = known {
        for session in sessions {
            put(browser, &session, number, &source);
        }
    }
}

pub(crate) fn clear(browser: &Browser, group: &'static str) {
    let named = with(browser, |page| {
        let gone: Vec<u64> = page
            .scripts
            .extract_if(.., |s| s.group == group)
            .map(|s| s.number)
            .collect();
        let mut named = Vec::new();
        for (session, state) in &mut page.sessions {
            let these = gone.iter().filter_map(|number| state.named.remove(number));
            named.extend(these.map(|given| (session.clone(), given)));
        }
        named
    });
    for (session, given) in named.unwrap_or_default() {
        take(browser, &session, &given);
    }
}

/// Runs a script in every document that is there. `each` hears what each one answers.
pub(crate) fn everywhere(browser: &Browser, js: &str, each: impl Fn(Value) + Clone + 'static) {
    let worlds = with(browser, |page| {
        let all = page.sessions.iter();
        all.flat_map(|(name, session)| session.worlds.keys().map(|w| (name.clone(), *w)))
            .collect::<Vec<_>>()
    });
    for (session, world) in worlds.unwrap_or_default() {
        let params = json!({ "expression": js, "contextId": world, "returnByValue": true });
        let each = each.clone();
        view::ask(browser, &session, "Runtime.evaluate", params, move |raw| {
            let mut answer = view::read(raw).unwrap_or_default();
            each(answer["result"]["value"].take());
        });
    }
}

/// Document zero is always the main document. Use its default context directly and skip
/// it in the enumeration below so a button press reaches it only once.
pub(crate) fn media(
    browser: &Browser,
    js: &str,
    only: Option<usize>,
    tx: std::sync::mpsc::Sender<(usize, String)>,
) {
    let ask = |session: &str, at: usize, params: Value| {
        if only.is_some_and(|n| n != at) {
            return;
        }
        let tx = tx.clone();
        view::ask(browser, session, "Runtime.evaluate", params, move |raw| {
            let Some(answer) = view::read(raw.filter(|bytes| bytes.len() < 20 * 1024)) else {
                return;
            };
            let _ = tx.send((at, answer["result"]["value"].to_string()));
        });
    };
    ask(
        "",
        0,
        json!({"expression":js, "returnByValue":true, "timeout":500}),
    );
    let worlds = with(browser, |page| {
        page.sessions
            .iter()
            .flat_map(|(name, session)| {
                session
                    .worlds
                    .iter()
                    .map(|(&id, &at)| (name.clone(), id, at))
            })
            .collect::<Vec<_>>()
    });
    let expression = format!("window === top ? null : ({js})");
    for (session, id, at) in worlds.unwrap_or_default() {
        ask(
            &session,
            at,
            json!({"expression":expression, "contextId":id, "returnByValue":true, "timeout":500}),
        );
    }
}

/// The name of an event, if it is one Nagi follows. Pages can cause a great many others, which
/// are dropped before they are read.
fn wanted(message: &[u8]) -> Option<&str> {
    let rest = message.strip_prefix(b"{\"method\":\"")?;
    let end = rest.iter().take(64).position(|b| *b == b'"')?;
    let name = std::str::from_utf8(&rest[..end]).ok()?;
    matches!(
        name,
        "Runtime.executionContextCreated"
            | "Runtime.executionContextDestroyed"
            | "Runtime.executionContextsCleared"
            | "Runtime.bindingCalled"
            | "Target.attachedToTarget"
            | "Page.lifecycleEvent"
            | "Target.detachedFromTarget"
            | "Media.playerEventsAdded"
            | "WebAudio.contextCreated"
            | "WebAudio.contextChanged"
            | "WebAudio.contextWillBeDestroyed"
    )
    .then_some(name)
}

fn event(browser: &Browser, message: &[u8]) {
    let Some(name) = wanted(message) else { return };
    let whole: Value = serde_json::from_slice(message).unwrap_or_default();
    let session = whole["sessionId"].as_str().unwrap_or_default();
    let params = &whole["params"];
    let in_session = |work: &dyn Fn(&mut Session)| {
        with(browser, |page| page.sessions.get_mut(session).map(work));
    };
    match name {
        "Runtime.executionContextCreated" => {
            let context = &params["context"];
            if context["auxData"]["isDefault"] == true {
                if let Some(id) = context["id"].as_i64() {
                    in_session(&|s| {
                        // Context numbers repeat between renderer processes and navigations.
                        static NEXT: std::sync::atomic::AtomicUsize =
                            std::sync::atomic::AtomicUsize::new(1);
                        s.worlds
                            .insert(id, NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
                    });
                }
            }
        }
        "Runtime.executionContextDestroyed" => {
            if let Some(id) = params["executionContextId"].as_i64() {
                in_session(&|s| {
                    s.worlds.remove(&id);
                });
            }
        }
        "Runtime.executionContextsCleared" => in_session(&|s| s.worlds.clear()),
        "Target.attachedToTarget" => {
            if let Some(new) = params["sessionId"].as_str() {
                // It can only be spoken to once Chromium is through with telling of it.
                let mut later = Begin::new(browser.clone(), new.to_owned());
                post_task(ThreadId::UI, Some(&mut later));
            }
        }
        "Target.detachedFromTarget" => {
            if let Some(gone) = params["sessionId"].as_str() {
                with(browser, |page| page.sessions.remove(gone));
            }
        }
        _ => {}
    }
    if let Some(heard) = with(browser, |page| page.heard.clone()) {
        heard(browser, session, name, params);
    }
}

#[cfg(test)]
mod tests {
    use super::wanted;

    #[test]
    fn only_events_nagi_follows_are_read() {
        let created = br#"{"method":"Runtime.executionContextCreated","params":{}}"#;
        assert_eq!(wanted(created), Some("Runtime.executionContextCreated"));
        assert_eq!(
            wanted(br#"{"method":"Runtime.consoleAPICalled","params":{}}"#),
            None
        );
        assert_eq!(wanted(br#"{"id":4,"result":{}}"#), None);
        assert_eq!(wanted(br#"{"method":"Media.playerEv"#), None);
    }
}
