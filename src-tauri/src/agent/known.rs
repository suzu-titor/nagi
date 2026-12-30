//! What Grok, Gemini and Kimi said last when they were asked for their models. They have no other way to
//! say whether they are signed in, and take seconds for it, which nobody who uses another one
//! should wait for. A yes from before counts at once and is looked at again behind it. Without
//! one Nagi waits for a moment, goes on, and says when the answer has come.
use super::{
    ask,
    protocol::Provider,
    quiet,
    session::Pipe,
    setup::{self, AuthCheck},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

const PATIENCE: Duration = Duration::from_secs(20);
/// How long everybody else waits for it.
const MOMENT: Duration = Duration::from_millis(2500);
const AGAIN_AFTER: Duration = Duration::from_secs(60);

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Said {
    version: String,
    words: String,
}

#[derive(Default)]
struct Inner {
    said: BTreeMap<String, Said>,
    looking: BTreeSet<&'static str>,
    looked: BTreeMap<&'static str, (Instant, AuthCheck)>,
    /// Somebody was told that the answer is still to come.
    promised: BTreeSet<&'static str>,
}

#[derive(Clone)]
pub struct Known {
    path: PathBuf,
    inner: Arc<Mutex<Inner>>,
}

impl Known {
    pub fn new(data: &Path) -> Self {
        let path = data.join("assistants.json");
        let said = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let inner = Inner {
            said,
            ..Inner::default()
        };
        Self {
            path,
            inner: Arc::new(Mutex::new(inner)),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn recall(&self, provider: Provider, version: &str) -> Option<String> {
        let inner = self.lock();
        let said = inner.said.get(provider.id())?;
        (said.version == version).then(|| said.words.clone())
    }

    /// Keeps a yes and forgets with a no. True when somebody should hear of it. No answer changes
    /// nothing: the PC may just be offline.
    fn learn(&self, provider: Provider, version: &str, auth: &AuthCheck, words: String) -> bool {
        let mut inner = self.lock();
        let id = provider.id();
        inner.looking.remove(id);
        inner.looked.insert(id, (Instant::now(), auth.clone()));
        let promised = inner.promised.remove(id);
        let news = match auth {
            AuthCheck::Connected(_) => {
                let version = version.to_owned();
                let now = Said { version, words };
                inner.said.insert(id.to_owned(), now.clone()) != Some(now)
            }
            AuthCheck::SignedOut => inner.said.remove(id).is_some(),
            AuthCheck::Unknown | AuthCheck::TimedOut => false,
        };
        if news {
            self.write(&inner);
        }
        news || promised
    }

    fn keep(&self, id: &str, said: Said) {
        let mut inner = self.lock();
        inner.said.insert(id.to_owned(), said);
        self.write(&inner);
    }

    fn write(&self, inner: &Inner) {
        if let Ok(text) = serde_json::to_vec(&inner.said) {
            let _ = fs::write(&self.path, text);
        }
    }

    /// For somebody who asks again on purpose, such as after signing in or out.
    fn forget(&self) {
        let mut inner = self.lock();
        inner.said.retain(|id, _| id == CLAUDE);
        inner.looking.remove(CLAUDE);
        inner.looked.clear();
    }

    /// The answer that came lately, for those who were told to wait for it.
    fn lately(&self, provider: Provider) -> Option<AuthCheck> {
        let inner = self.lock();
        let (at, auth) = inner.looked.get(provider.id())?;
        (at.elapsed() < AGAIN_AFTER).then(|| auth.clone())
    }

    /// True for the one that is to look now.
    fn may_look(&self, provider: Provider) -> bool {
        let mut inner = self.lock();
        let lately = inner
            .looked
            .get(provider.id())
            .is_some_and(|(at, _)| at.elapsed() < AGAIN_AFTER);
        !lately && inner.looking.insert(provider.id())
    }
}

/// Where the list of Claude Code's models is kept. It is no answer about the sign-in.
const CLAUDE: &str = "claude-models";

/// Which models Claude Code has, with their versions, as it said it last. Only its own greeting
/// tells them, which takes a few seconds, so this is looked at behind it once in a while.
pub fn claude(app: &AppHandle, program: &Path, version: &str) -> Option<String> {
    let known = app.state::<Known>().inner().clone();
    let kept = {
        let mut inner = known.lock();
        let kept = inner.said.get(CLAUDE).cloned();
        let kept = kept.filter(|said| said.version == version);
        if !inner.looking.insert(CLAUDE) {
            return kept.map(|said| said.words);
        }
        kept
    };
    let before = kept.as_ref().map(|said| said.words.clone());
    let (app, program, version) = (app.clone(), program.to_owned(), version.to_owned());
    std::thread::spawn(move || {
        // It stays marked as looked for, so that this happens once for each start of Nagi.
        let Some(words) = greeting(&program).as_ref().and_then(ask::claude_said) else {
            return;
        };
        let now = Said { version, words };
        if kept.as_ref() == Some(&now) {
            return;
        }
        known.keep(CLAUDE, now);
        let _ = app.emit("agent:providers", ());
    });
    before
}

/// What Claude Code answers when it is greeted. No question is asked, so it costs nothing.
fn greeting(program: &Path) -> Option<Value> {
    let mut command = quiet(program);
    command.args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--restricted",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--tools",
        "",
    ]);
    let pipe = Pipe::start(command, &std::env::temp_dir()).ok()?;
    let hello = json!({"subtype":"initialize"});
    let hello = json!({"type":"control_request","request_id":"models","request":hello});
    pipe.send(hello).ok()?;
    let end = Instant::now() + PATIENCE;
    loop {
        let wait = end.saturating_duration_since(Instant::now());
        let line = pipe.next_within(wait)?.ok()?;
        let frame: Value = serde_json::from_str(&line).unwrap_or_default();
        if frame["type"] == "control_response" {
            pipe.tree.kill();
            return Some(frame["response"]["response"].clone());
        }
    }
}

/// Has the next look ask each of them anew.
pub fn forget(app: &AppHandle) {
    app.state::<Known>().forget();
}

/// Asks it, and tells the interface when the answer is news. The answer goes to `tell` as well.
fn look(
    app: &AppHandle,
    provider: Provider,
    program: &Path,
    version: &str,
    tell: Option<mpsc::Sender<(AuthCheck, String)>>,
) {
    let known = app.state::<Known>().inner().clone();
    let (app, program, version) = (app.clone(), program.to_owned(), version.to_owned());
    std::thread::spawn(move || {
        let (auth, words) = setup::look(provider, &program, PATIENCE);
        let news = known.learn(provider, &version, &auth, words.clone());
        let waited = tell.is_some_and(|tell| tell.send((auth, words)).is_ok());
        if news && !waited {
            let _ = app.emit("agent:providers", ());
        }
    });
}

/// Whether it is signed in, and the words that list its models. None while it has not answered.
pub fn ask(
    app: &AppHandle,
    provider: Provider,
    program: &Path,
    version: &str,
) -> Option<(AuthCheck, String)> {
    let known = app.state::<Known>().inner().clone();
    if let Some(words) = known.recall(provider, version) {
        if known.may_look(provider) {
            look(app, provider, program, version, None);
        }
        return Some((setup::read_auth(provider, true, &words), words));
    }
    if let Some(auth) = known.lately(provider) {
        return Some((auth, String::new()));
    }
    if known.lock().looking.insert(provider.id()) {
        let (tell, hear) = mpsc::channel();
        look(app, provider, program, version, Some(tell));
        if let Ok(answer) = hear.recv_timeout(MOMENT) {
            return Some(answer);
        }
    }
    {
        let mut inner = known.lock();
        if inner.looking.contains(provider.id()) {
            inner.promised.insert(provider.id());
            return None;
        }
    }
    // It has come in this very moment.
    let words = known.recall(provider, version).unwrap_or_default();
    let auth = known.lately(provider);
    auth.map(|auth| (auth, words))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_yes_for_its_version_until_there_is_a_no() {
        let dir = tempfile::tempdir().unwrap();
        let known = Known::new(dir.path());
        let yes = AuthCheck::Connected(None);
        assert!(known.recall(Provider::Grok, "1").is_none());
        assert!(known.learn(Provider::Grok, "1", &yes, "models".into()));
        assert!(!known.learn(Provider::Grok, "1", &yes, "models".into()));
        // Offline is no reason to say that somebody is signed out.
        assert!(!known.learn(Provider::Grok, "1", &AuthCheck::TimedOut, String::new()));
        let later = Known::new(dir.path());
        assert_eq!(later.recall(Provider::Grok, "1").as_deref(), Some("models"));
        assert!(later.recall(Provider::Grok, "2").is_none());
        assert!(later.learn(Provider::Grok, "1", &AuthCheck::SignedOut, String::new()));
        assert!(Known::new(dir.path()).recall(Provider::Grok, "1").is_none());
    }

    #[test]
    fn one_looks_at_a_time_and_not_right_again() {
        let dir = tempfile::tempdir().unwrap();
        let known = Known::new(dir.path());
        assert!(known.may_look(Provider::Gemini));
        assert!(!known.may_look(Provider::Gemini));
        assert!(known.may_look(Provider::Grok));
        known.learn(Provider::Gemini, "1", &AuthCheck::TimedOut, String::new());
        assert!(!known.may_look(Provider::Gemini));
        assert!(known.lately(Provider::Gemini) == Some(AuthCheck::TimedOut));
        let (version, words) = ("1".into(), "\tOpus 5.6\t".into());
        known.keep(CLAUDE, Said { version, words });
        known.forget();
        assert!(known.lately(Provider::Gemini).is_none());
        assert!(known.lock().said.contains_key(CLAUDE));
    }

    #[test]
    fn says_it_to_those_who_were_told_to_wait() {
        let dir = tempfile::tempdir().unwrap();
        let known = Known::new(dir.path());
        known.lock().promised.insert(Provider::Gemini.id());
        assert!(known.learn(Provider::Gemini, "1", &AuthCheck::SignedOut, String::new()));
        assert!(!known.learn(Provider::Gemini, "1", &AuthCheck::SignedOut, String::new()));
    }
}
