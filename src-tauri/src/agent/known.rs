//! What Grok and Gemini said last when they were asked for their models. They have no other way to
//! say whether they are signed in, and take seconds for it, which nobody who uses another one
//! should wait for. A yes from before counts at once and is looked at again behind it.
use super::{
    protocol::Provider,
    setup::{self, AuthCheck},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

const PATIENCE: Duration = Duration::from_secs(12);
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
    looked: BTreeMap<&'static str, Instant>,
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

    /// Keeps a yes and forgets with a no. True when that is news. No answer changes nothing: the
    /// PC may just be offline.
    fn learn(&self, provider: Provider, version: &str, auth: &AuthCheck, words: String) -> bool {
        let mut inner = self.lock();
        let id = provider.id();
        inner.looked.insert(id, Instant::now());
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
            if let Ok(text) = serde_json::to_vec(&inner.said) {
                let _ = fs::write(&self.path, text);
            }
        }
        news
    }

    /// True for the one that is to look now.
    fn may_look(&self, provider: Provider) -> bool {
        let mut inner = self.lock();
        let lately = inner
            .looked
            .get(provider.id())
            .is_some_and(|at| at.elapsed() < AGAIN_AFTER);
        !lately && inner.looking.insert(provider.id())
    }
}

/// Whether it is signed in, and the words that list its models.
pub fn ask(
    app: &AppHandle,
    provider: Provider,
    program: &Path,
    version: &str,
) -> (AuthCheck, String) {
    let known = app.state::<Known>().inner().clone();
    if let Some(words) = known.recall(provider, version) {
        if known.may_look(provider) {
            let (app, program, version) = (app.clone(), program.to_owned(), version.to_owned());
            std::thread::spawn(move || {
                let (auth, words) = setup::look(provider, &program, PATIENCE);
                let news = known.learn(provider, &version, &auth, words);
                known.lock().looking.remove(provider.id());
                if news {
                    let _ = app.emit("agent:providers", ());
                }
            });
        }
        return (setup::read_auth(provider, true, &words), words);
    }
    let (auth, words) = setup::look(provider, program, PATIENCE);
    known.learn(provider, version, &auth, words.clone());
    (auth, words)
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
        known.lock().looking.clear();
        known.learn(Provider::Gemini, "1", &AuthCheck::TimedOut, String::new());
        assert!(!known.may_look(Provider::Gemini));
    }
}
