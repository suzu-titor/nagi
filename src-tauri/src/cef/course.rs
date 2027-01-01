//! What becomes of the addresses a page goes to. Chromium reports it in pieces: that a page is
//! about to go somewhere, that it is there, that something failed and that it is quiet again.
//! The last also comes when only a frame was loading, which is nobody's news.
use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard};

#[derive(Debug, PartialEq)]
pub(crate) enum End {
    Loaded,
    /// It became a download, had no content or was stopped. The page before it stays.
    Stayed,
    Failed(Value),
}

#[derive(Default)]
struct State {
    under_way: bool,
    there: bool,
    failed: Option<i32>,
    /// Something has been there. Until then the view's own empty page is all there is.
    begun: bool,
    /// The tab has left the page it opened with. A later `window.close()` must not take it.
    moved: bool,
    /// The page that is there has the size of its site, and the one before it had.
    sized: bool,
    was_sized: bool,
}

#[derive(Default)]
pub(crate) struct Course(Mutex<State>);

impl Course {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn begins(&self) {
        let mut state = self.state();
        if state.begun {
            state.moved = true;
        }
        if !state.under_way {
            state.was_sized = state.sized;
        }
        state.sized = false;
        state.under_way = true;
        state.there = false;
        state.failed = None;
    }
    pub fn arrives(&self) {
        let mut state = self.state();
        state.there = true;
        state.sized = true;
    }
    /// Whether a change of the page's size can be the person's. A page that is on its way in still
    /// has another size than its site's, and so does the engine's own page about an error.
    pub fn is_sized(&self) -> bool {
        self.state().sized
    }
    /// Whether the page is now at the address that failed.
    pub fn fails(&self, code: i32) -> bool {
        // -3 is a load that something else replaced or stopped, and -338 is the empty page
        // behind a server's password prompt. -379 is a server that answered with an error
        // and no body: Chromium calls that a failure, and the page is still that answer.
        let failed = !matches!(code, -3 | -338 | -379);
        if failed {
            self.state().failed = Some(code);
        }
        failed
    }
    /// Nothing when no address was under way.
    pub fn ends(&self) -> Option<End> {
        let mut state = self.state();
        if !std::mem::take(&mut state.under_way) {
            return None;
        }
        Some(match state.failed.take() {
            Some(code) => End::Failed(trouble(code)),
            None if state.there => End::Loaded,
            None => {
                state.sized = state.was_sized;
                End::Stayed
            }
        })
    }
    /// True once, when the first page is there. The empty one before it must then be dropped
    /// from the history, or "back" would lead to it.
    pub fn is_first(&self) -> bool {
        !std::mem::replace(&mut self.state().begun, true)
    }
    /// A page may close its tab only while that tab is still on the page it opened with.
    pub fn may_close(&self) -> bool {
        !self.state().moved
    }
}

/// Chromium's network error numbers, `net/base/net_error_list.h`.
fn trouble(code: i32) -> Value {
    let (code, message) = match code {
        -105 | -137 => ("dns", "Check the address and your internet connection."),
        -106 | -104..=-100 | -109 | -118 => (
            "offline",
            "Could not connect to this site. Check your internet connection.",
        ),
        -200 => ("tls", "Its certificate was made for another address."),
        -201 => (
            "tls",
            "Its certificate has expired, or this computer's clock is wrong.",
        ),
        // Taken back by whoever gave it out, so there is no going on.
        -206 => ("revoked", "Its certificate was withdrawn."),
        -299..=-200 => (
            "tls",
            "Nobody that this computer trusts has signed its certificate.",
        ),
        _ => ("navigation", "This page could not load."),
    };
    json!({ "code": code, "message": message })
}

pub(crate) fn crashed() -> Value {
    json!({ "code": "crash", "message": "The page stopped working." })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_address_that_was_under_way_ends() {
        let course = Course::default();
        assert_eq!(course.ends(), None, "a frame that loaded by itself");
        course.begins();
        assert_eq!(course.ends(), Some(End::Stayed), "a download");
        course.begins();
        course.fails(-3);
        assert_eq!(course.ends(), Some(End::Stayed), "stopped");
        course.begins();
        course.fails(-379);
        assert_eq!(
            course.ends(),
            Some(End::Stayed),
            "an empty error answer is the page"
        );
        course.begins();
        course.arrives();
        assert_eq!(course.ends(), Some(End::Loaded));
        assert_eq!(course.ends(), None);
        course.begins();
        course.fails(-105);
        let Some(End::Failed(why)) = course.ends() else {
            panic!("a name nobody knows must fail");
        };
        assert_eq!(why["code"], "dns");
        course.begins();
        course.arrives();
        assert_eq!(course.ends(), Some(End::Loaded), "old trouble is forgotten");
    }

    #[test]
    fn a_size_is_the_persons_only_on_a_page_that_is_there() {
        let course = Course::default();
        assert!(!course.is_sized(), "the empty page of a new view");
        course.begins();
        assert!(
            !course.is_sized(),
            "on its way, with the size of the last one"
        );
        course.arrives();
        assert!(course.is_sized());
        course.ends();
        course.begins();
        course.begins();
        course.ends();
        assert!(course.is_sized(), "a download leaves the page as it was");
        course.begins();
        course.fails(-105);
        course.ends();
        assert!(!course.is_sized(), "the engine's page about an error");
        course.begins();
        course.ends();
        assert!(!course.is_sized(), "a download from there");
    }

    #[test]
    fn only_the_first_page_is_first() {
        let course = Course::default();
        assert!(course.is_first());
        assert!(!course.is_first());
    }

    #[test]
    fn a_tab_closes_itself_only_on_the_page_it_opened_with() {
        let course = Course::default();
        course.begins();
        course.arrives();
        course.ends();
        assert!(course.is_first());
        assert!(course.may_close(), "the page the tab opened with");
        course.begins();
        course.arrives();
        course.ends();
        assert!(!course.may_close(), "a page the person went to");
    }
}
