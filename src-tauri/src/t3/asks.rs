//! What waits in Build for a yes from the person. An agent's own requests come from the service and
//! go back to it. A search on the web by Nagi's Research waits here: where a conversation asks
//! before it does things, words from a page must not start one by themselves, and whether an agent
//! asks for a tool differs from agent to agent.
use super::{server, Thread, ThreadState};
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms},
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::AppHandle;

/// Many agents end a tool that has been silent for a minute.
const PATIENCE: Duration = Duration::from_secs(45);
/// How long the service may take to tell of a new conversation.
const HEARD_WITHIN: Duration = Duration::from_secs(30);
const OWN: &str = "nagi-";

#[derive(Debug, Clone, PartialEq)]
struct Own {
    id: String,
    thread: String,
    question: String,
    asked_at: i64,
    /// What the person said. An inner Some is what they said along with a no.
    answer: Option<std::result::Result<(), Option<String>>>,
}

/// Searches that agents in Build want to start.
#[derive(Default)]
pub struct Searches(Mutex<Vec<Own>>);

#[derive(Debug, PartialEq)]
pub enum May {
    Yes,
    No(Option<String>),
    /// Nobody has answered yet. The question stays, and the same one asked again waits on.
    NotYet,
}

impl Searches {
    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<Own>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// True when it is new.
    fn ask(&self, thread: &str, question: &str) -> bool {
        let mut all = self.lock();
        let known = all
            .iter()
            .any(|one| one.thread == thread && one.question == question);
        if !known {
            all.push(Own {
                id: format!("{OWN}{}", new_id()),
                thread: thread.into(),
                question: question.into(),
                asked_at: now_ms(),
                answer: None,
            });
        }
        !known
    }
    /// An answer counts for one search, so it is gone with this.
    fn take(&self, thread: &str, question: &str) -> May {
        let mut all = self.lock();
        let found = all
            .iter()
            .position(|one| one.thread == thread && one.question == question);
        match found.map(|at| (at, all[at].answer.clone())) {
            Some((_, None)) => May::NotYet,
            Some((at, Some(answer))) => {
                all.remove(at);
                match answer {
                    Ok(()) => May::Yes,
                    Err(said) => May::No(said),
                }
            }
            // Its turn is over.
            None => May::No(None),
        }
    }
    fn answer(&self, id: &str, allow: bool, said: Option<String>) -> bool {
        let mut all = self.lock();
        let one = all
            .iter_mut()
            .find(|one| one.id == id && one.answer.is_none());
        one.map(|one| one.answer = Some(if allow { Ok(()) } else { Err(said) }))
            .is_some()
    }
    /// Of conversations whose turn has ended, nobody waits any more. True when some went.
    pub fn keep(&self, works: impl Fn(&str) -> bool) -> bool {
        let mut all = self.lock();
        let before = all.len();
        all.retain(|one| works(&one.thread));
        all.len() != before
    }
    /// By conversation, as the service tells of its own.
    pub fn told(&self) -> BTreeMap<String, Vec<Value>> {
        let mut by = BTreeMap::<String, Vec<Value>>::new();
        for one in self.lock().iter().filter(|one| one.answer.is_none()) {
            by.entry(one.thread.clone()).or_default().push(json!({
                "requestId": one.id, "askedAt": one.asked_at, "name": "web research",
                "detail": one.question, "questions": null, "there": false,
            }));
        }
        by
    }
}

/// The conversation an agent asks from.
fn asking(app: &AppHandle, thread: &str) -> Result<Thread> {
    // The agent of a new conversation can be quicker than the news of it.
    let soon = Instant::now() + HEARD_WITHIN;
    loop {
        match server::thread(app, thread) {
            Some(known) => return Ok(known),
            None if thread.is_empty() || Instant::now() >= soon => {
                let unknown = "Nagi doesn't know which conversation asks. Try again.";
                return Err(AppError::Invalid(unknown.into()));
            }
            None => std::thread::sleep(Duration::from_millis(150)),
        }
    }
}

/// The project of the conversation an agent asks from, where Nagi has it.
pub fn project_asking(app: &AppHandle, thread: &str) -> Result<Option<String>> {
    Ok(asking(app, thread)?.workspace_id)
}

/// Whether an agent of this conversation may search the web now. Waits for the person where the
/// conversation is one that asks. Never says yes by itself there.
pub fn may_search(app: &AppHandle, thread: &str, question: &str) -> Result<May> {
    if asking(app, thread)?.full {
        return Ok(May::Yes);
    }
    let searches = server::searches(app);
    if searches.ask(thread, question) {
        server::tell_threads(app);
    }
    let end = Instant::now() + PATIENCE;
    loop {
        match searches.take(thread, question) {
            May::NotYet if Instant::now() < end => {}
            said => return Ok(said),
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// The person's answer, to an agent or to Nagi's Research.
pub fn answer(app: &AppHandle, body: &Value) -> Result<()> {
    let id = body["requestId"].as_str().unwrap_or_default();
    if !id.starts_with(OWN) {
        let live = server::reach(app)?;
        server::post(&live, "/api/nagi/answer", body)?;
        return Ok(());
    }
    let said = body["said"].as_str().map(str::trim);
    let said = said.filter(|said| !said.is_empty()).map(str::to_owned);
    let allow = body["allow"].as_bool();
    let allow = allow.ok_or_else(|| AppError::Invalid("Say yes or no.".into()))?;
    if !server::searches(app).answer(id, allow, said) {
        let over = "It does not wait for that any more.";
        return Err(AppError::NotFound(over.into()));
    }
    server::tell_threads(app);
    Ok(())
}

/// While a search waits, so does the conversation, although its agent only sees a slow tool.
pub fn state_with(state: ThreadState, own: bool) -> ThreadState {
    match state {
        ThreadState::Working if own => ThreadState::Permission,
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_yes_is_for_one_search_and_nothing_answers_by_itself() {
        let all = Searches::default();
        assert!(all.ask("a", "What grows here?"));
        assert!(
            !all.ask("a", "What grows here?"),
            "asked again it is the same"
        );
        assert_eq!(all.take("a", "What grows here?"), May::NotYet);
        let id = all.told()["a"][0]["requestId"].as_str().unwrap().to_owned();
        assert!(all.answer(&id, true, None));
        assert!(!all.answer(&id, false, None), "answered once");
        assert!(all.told().is_empty());
        assert_eq!(all.take("a", "What grows here?"), May::Yes);
        assert_eq!(all.take("a", "What grows here?"), May::No(None));
    }

    #[test]
    fn a_no_takes_words_along_and_a_turn_that_ended_waits_for_nothing() {
        let all = Searches::default();
        all.ask("a", "x");
        all.ask("b", "x");
        let id = all.told()["a"][0]["requestId"].as_str().unwrap().to_owned();
        all.answer(&id, false, Some("Use the notes.".into()));
        assert_eq!(all.take("a", "x"), May::No(Some("Use the notes.".into())));
        assert_eq!(all.take("b", "x"), May::NotYet);
        assert!(all.keep(|thread| thread == "a"));
        assert_eq!(all.take("b", "x"), May::No(None));
    }
}
