//! What an assistant can do with its page, one step at a time.
//!
//! Clicks and keys are the engine's own input and go to this page alone. What a page says comes
//! back apart from what Nagi says, so that it can be marked as the page's words.
use super::{keys::Key, *};
use crate::error::Result;

mod acts;

const WAIT: Duration = Duration::from_secs(10);
const LOADS_WITHIN: Duration = Duration::from_secs(20);
/// How long the assistant waits for the person to give the page back.
const GIVEN_BACK_WITHIN: Duration = Duration::from_secs(30 * 60);
const MOST_WAIT: f64 = 30.0;
const MOST_REPLY: usize = 4 * 1024 * 1024;
const MOST_PICTURE: usize = 8 * 1024 * 1024;
/// The most that is read at once, in characters.
const MOST_READ: usize = 16_000;
const FIRST_READ: usize = 6_000;
const MOST_TYPED: usize = 20_000;
/// The longer side of a picture, in pixels.
const MOST_SIDE: f64 = 1280.0;
/// How long the part is marked for whoever watches, before it is clicked.
const MARKED: Duration = Duration::from_millis(260);
const SCRIPT: &str = include_str!("../driven.js");
const WORLD: &str = "nagi_driven";

pub(crate) type Said<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Step {
    Open(String),
    /// From this character on.
    Read(usize),
    Click(String),
    Type {
        part: String,
        text: String,
        enter: bool,
    },
    Press(String),
    Scroll {
        to: Option<To>,
        part: Option<String>,
    },
    Wait {
        text: Option<String>,
        gone: bool,
        seconds: f64,
    },
    Picture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum To {
    Up,
    Down,
    Top,
    Bottom,
}

/// Whose page it is, and the build that uses it.
pub(crate) struct Who {
    pub thread: String,
    pub workspace: String,
    pub run: String,
}

/// What came of a step.
#[derive(Debug, Default)]
pub(crate) struct Did {
    /// Nagi's own words.
    pub words: String,
    /// Everything from here on was written by the page.
    pub address: String,
    pub title: String,
    pub notes: Vec<String>,
    pub text: Option<String>,
    /// A JPEG in base64.
    pub picture: Option<String>,
}

pub(super) fn cdp(w: &Webview, method: &str, params: Value) -> Result<Value> {
    native::call_cdp(w, method, &params, Instant::now() + WAIT, MOST_REPLY)
}
fn silent(_: AppError) -> String {
    "The page did not respond. Try again, or open it again.".into()
}
const GONE: &str = "That part is not on the page any more. Read the page again.";

struct Hand<'a> {
    app: &'a AppHandle,
    who: &'a Who,
    w: Webview,
    /// Asks the person about a site, by its name and the whole address.
    ask: &'a dyn Fn(&str, &Url) -> bool,
}
impl Drop for Hand<'_> {
    fn drop(&mut self) {
        change(self.app, &self.who.thread, |p| p.shown.doing = None);
    }
}

/// Whether an address needs no question: allowed before, or the project's own.
fn known(app: &AppHandle, who: &Who, url: &Url) -> bool {
    let name = site(url);
    if pages()
        .get(&who.thread)
        .is_some_and(|p| p.sites.contains(&name))
    {
        return true;
    }
    let port = url.port_or_known_default();
    let own = on_this_computer(url)
        && port.is_some_and(|port| crate::servers::belongs(app, &who.workspace, port));
    if own {
        change(app, &who.thread, |p| {
            p.sites.insert(name);
        });
    }
    own
}

fn address(raw: &str) -> Said<Url> {
    let raw = raw.trim();
    let whole = match raw.contains("://") {
        true => raw.to_string(),
        false => {
            let guess = format!("http://{raw}");
            let near = Url::parse(&guess).is_ok_and(|u| on_this_computer(&u));
            if near {
                guess
            } else {
                format!("https://{raw}")
            }
        }
    };
    web_url(&whole).map_err(|_| "Give a whole http or https address.".into())
}

/// Does one step with the page of a conversation. Blocks while the person has the page.
pub(crate) fn run(
    app: &AppHandle,
    who: &Who,
    step: &Step,
    doing: String,
    ask: &dyn Fn(&str, &Url) -> bool,
) -> Said<Did> {
    let thread = &who.thread;
    let to = match step {
        Step::Open(raw) => Some(address(raw)?),
        _ => None,
    };
    let mut asked = false;
    let w = match (webview(app, thread), &to) {
        (Some(w), _) => w,
        (None, None) => return Err("You have no page open. Open one with browser_open.".into()),
        (None, Some(url)) => {
            let name = site(url);
            let free = on_this_computer(url)
                && (url.port_or_known_default())
                    .is_some_and(|port| crate::servers::belongs(app, &who.workspace, port));
            if !free && !ask(&name, url) {
                return Err(refused(&name));
            }
            let w = create(app, thread, &who.run).map_err(|e| e.to_string())?;
            change(app, thread, |p| {
                p.sites.insert(name);
            });
            asked = true;
            w
        }
    };
    let turn = pages().get(thread).map(|p| p.turn.clone());
    let turn = turn.ok_or("The page was closed.")?;
    let _turn = turn.lock().unwrap_or_else(|e| e.into_inner());
    change(app, thread, |p| {
        // Another message of the person's gives the page back with it.
        if p.run != who.run {
            p.run = who.run.clone();
            p.shown.held = false;
        }
        p.used = Instant::now();
    });
    let hand = Hand { app, who, w, ask };
    if hand.held() {
        hand.wait_until_given_back()?;
        return Ok(Did {
            words: "The person had the page and has given it back. This step was not done. \
                    The page may have changed, so read it before you go on."
                .into(),
            ..hand.whereabouts(vec![])
        });
    }
    if !asked {
        hand.permitted(to.as_ref())?;
    }
    hand.check()?;
    change(app, thread, |p| {
        p.shown.doing = Some(doing);
        p.refused.clear();
        p.turned_away = None;
        p.aside = None;
    });
    let did = hand.act(step, to);
    change(app, thread, |p| p.used = Instant::now());
    did
}

fn refused(site: &str) -> String {
    format!("The person did not allow {site}. Do not try it another way. Go on without it.")
}

impl Hand<'_> {
    fn held(&self) -> bool {
        pages().get(&self.who.thread).is_some_and(|p| p.shown.held)
    }
    fn stopped(&self) -> bool {
        !working(self.app, &self.who.run)
    }
    /// Before everything that touches the page, so that nothing happens after a stop.
    fn check(&self) -> Said<()> {
        if self.stopped() {
            return Err("This build was stopped.".into());
        }
        if self.held() {
            return Err(
                "The person has taken over the page, so this step was broken off. They give it \
                 back when they are done. Your next step with the page waits for that."
                    .into(),
            );
        }
        if webview(self.app, &self.who.thread).is_none() {
            return Err("The person closed the page.".into());
        }
        Ok(())
    }
    fn pause(&self, time: Duration) -> Said<()> {
        let end = Instant::now() + time;
        loop {
            self.check()?;
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            std::thread::sleep(left.min(Duration::from_millis(60)));
        }
    }
    fn wait_until_given_back(&self) -> Said<()> {
        let end = Instant::now() + GIVEN_BACK_WITHIN;
        while self.held() {
            if self.stopped() {
                return Err("This build was stopped.".into());
            }
            if Instant::now() > end {
                return Err("The person still has the page. Go on without it.".into());
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        self.check()
    }

    /// Where it goes, or for every other step where it is.
    fn permitted(&self, to: Option<&Url>) -> Said<()> {
        let here = pages()
            .get(&self.who.thread)
            .map(|p| p.shown.url.clone())
            .unwrap_or_default();
        let url = match to {
            Some(url) => url.clone(),
            None => web_url(&here).map_err(|_| "Nothing is open yet. Use browser_open.")?,
        };
        if known(self.app, self.who, &url) {
            return Ok(());
        }
        let name = site(&url);
        if !(self.ask)(&name, &url) {
            return Err(refused(&name));
        }
        change(self.app, &self.who.thread, |p| {
            p.sites.insert(name);
        });
        Ok(())
    }

    /// Waits for what a step has set off, and goes along where the page may go.
    fn settle(&self) -> Said<Vec<String>> {
        let mut notes = Vec::new();
        for _ in 0..4 {
            self.pause(Duration::from_millis(180))?;
            let end = Instant::now() + LOADS_WITHIN;
            let loading = || {
                let all = pages();
                all.get(&self.who.thread).is_some_and(|p| p.shown.loading)
            };
            while loading() && Instant::now() < end {
                self.pause(Duration::from_millis(80))?;
            }
            let to = {
                let mut all = pages();
                all.get_mut(&self.who.thread)
                    .and_then(|p| p.turned_away.take().or(p.aside.take()))
            };
            let Some(to) = to else { break };
            let Ok(url) = web_url(&to) else {
                notes.push("The page wanted to open an address that Nagi does not open.".into());
                break;
            };
            if !known(self.app, self.who, &url) {
                notes.push(format!(
                    "The page wants to go on to {url} which is another site. It stayed where it was. browser_open asks the person about it."
                ));
                break;
            }
            self.w.navigate(url).map_err(|e| silent(e.into()))?;
        }
        let mut all = pages();
        let refused = all
            .get_mut(&self.who.thread)
            .map(|p| std::mem::take(&mut p.refused));
        notes.extend(refused.into_iter().flatten().take(5));
        Ok(notes)
    }

    fn whereabouts(&self, notes: Vec<String>) -> Did {
        let all = pages();
        let shown = all.get(&self.who.thread).map(|p| &p.shown);
        Did {
            address: shown.map(|s| s.url.clone()).unwrap_or_default(),
            title: shown.map(|s| s.title.clone()).unwrap_or_default(),
            notes,
            ..Did::default()
        }
    }

    /// Runs one of the functions of `driven.js` in Nagi's own world of the page.
    fn script(&self, what: &str, given: Value) -> Said<Value> {
        let source = SCRIPT.trim_end().trim_end_matches(';');
        // Comments stand before the function.
        let source = &source[source.find("(what, given)").unwrap_or(0)..];
        let call = format!("({source})({}, {given})", json!(what));
        let world = || pages().get(&self.who.thread).and_then(|p| p.world);
        for again in [false, true] {
            self.check()?;
            let id = match world().filter(|_| !again) {
                Some(id) => id,
                None => {
                    let id = native::isolated_world(&self.w, WORLD, Instant::now() + WAIT)
                        .map_err(silent)?;
                    change(self.app, &self.who.thread, |p| p.world = Some(id));
                    id
                }
            };
            let params = json!({
                "expression": call, "contextId": id, "returnByValue": true, "timeout": 5000,
            });
            let Ok(reply) = cdp(&self.w, "Runtime.evaluate", params) else {
                continue;
            };
            if reply.get("exceptionDetails").is_none() {
                return Ok(reply["result"]["value"].clone());
            }
        }
        Err(silent(failed()))
    }

    fn act(&self, step: &Step, to: Option<Url>) -> Said<Did> {
        match step {
            Step::Open(_) => self.open(to.ok_or("Give an address.")?),
            Step::Read(from) => self.read(*from, MOST_READ, "Here is the page.", vec![]),
            Step::Click(part) => self.click(part),
            Step::Type { part, text, enter } => self.write(part, text, *enter),
            Step::Press(keys) => {
                self.press(keys)?;
                let notes = self.settle()?;
                Ok(self.whereabouts(notes).saying(format!("Pressed {keys}.")))
            }
            Step::Scroll { to, part } => self.scroll(*to, part.as_deref()),
            Step::Wait {
                text,
                gone,
                seconds,
            } => self.wait(text.as_deref(), *gone, *seconds),
            Step::Picture => self.picture(),
        }
    }
}

impl Did {
    fn saying(self, words: String) -> Self {
        Self { words, ..self }
    }
}

fn strip(text: &str) -> String {
    super::super::read::strip_invisible(text, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_may_leave_out_how_it_begins() {
        assert_eq!(
            address("localhost:5173/a").unwrap().as_str(),
            "http://localhost:5173/a"
        );
        assert_eq!(address("127.0.0.1:80").unwrap().scheme(), "http");
        assert_eq!(
            address("example.org").unwrap().as_str(),
            "https://example.org/"
        );
        for bad in [
            "file:///C:/secret.txt",
            "javascript:alert(1)",
            "",
            "http://tauri.localhost/",
        ] {
            assert!(address(bad).is_err(), "{bad}");
        }
    }
}
