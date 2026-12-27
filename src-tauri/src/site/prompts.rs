//! What pages have asked for and nobody has answered yet. The interface asks the person. The
//! answers belong to the engine and stay on its thread, which is also the window's.
use super::*;
use crate::error::Result;
use std::{cell::RefCell, collections::HashMap};

/// Hears whether it is allowed, and whether that is to be remembered.
type Answer = Box<dyn FnOnce(bool, bool)>;

struct Pending {
    tab_id: String,
    answer: Answer,
}

thread_local! {
    static PENDING: RefCell<HashMap<String, Pending>> = RefCell::new(HashMap::new());
}

fn resolve(app: &AppHandle, request_id: &str, allow: bool, remember: bool) -> Result<()> {
    let Some(pending) = PENDING.with(|m| m.borrow_mut().remove(request_id)) else {
        return Err(AppError::NotFound(
            "That permission request is no longer waiting.".into(),
        ));
    };
    (pending.answer)(allow, remember);
    crate::windowing::tell(
        app,
        "site:permission_closed",
        serde_json::json!({ "requestId": request_id }),
    );
    Ok(())
}

/// Asks the person. Only on the window's own thread.
pub(super) fn ask(
    app: &AppHandle,
    tab_id: &str,
    origin: String,
    kind: PermissionKind,
    user_initiated: bool,
    answer: impl FnOnce(bool, bool) + 'static,
) {
    let request_id = new_id();
    let pending = Pending {
        tab_id: tab_id.to_owned(),
        answer: Box::new(answer),
    };
    PENDING.with(|m| m.borrow_mut().insert(request_id.clone(), pending));
    crate::windowing::tell_about(
        app,
        tab_id,
        "site:permission",
        PermissionRequest {
            request_id: request_id.clone(),
            tab_id: tab_id.to_owned(),
            origin,
            kind,
            user_initiated,
        },
    );
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PERMISSION_TIMEOUT);
        let app_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            // No answer means deny, never remembered.
            let _ = resolve(&app_main, &request_id, false, false);
        });
    });
}

/// A page wants a window that nobody asked it for.
pub(super) fn ask_popup(app: &AppHandle, tab_id: &str, origin: String, target_url: String) {
    let (handle, tab, from) = (app.clone(), tab_id.to_owned(), origin.clone());
    let kind = PermissionKind::Popups;
    ask(app, tab_id, origin, kind, false, move |allow, remember| {
        if remember {
            let state = if allow {
                PermissionState::Allow
            } else {
                PermissionState::Deny
            };
            let _ = set_popup_permission(&handle.state::<Store>(), &from, state);
        }
        if allow {
            crate::windowing::tell_about(
                &handle,
                &tab,
                "browser:popup",
                serde_json::json!({ "tabId": tab, "url": target_url }),
            );
        }
    });
}

pub(super) fn respond(
    app: &AppHandle,
    request_id: String,
    allow: bool,
    remember: bool,
) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let app_main = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(resolve(&app_main, &request_id, allow, remember));
    })?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| AppError::Unavailable("Responding to permission timed out.".into()))?
}

/// Refuses what waits, of one tab or of all.
pub(super) fn cancel(app: &AppHandle, tab_id: Option<String>) {
    let app_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        let ids: Vec<String> = PENDING.with(|m| {
            m.borrow()
                .iter()
                .filter(|(_, p)| tab_id.as_ref().is_none_or(|id| *id == p.tab_id))
                .map(|(id, _)| id.clone())
                .collect()
        });
        for id in ids {
            let _ = resolve(&app_main, &id, false, false);
        }
    });
}
