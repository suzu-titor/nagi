//! What becomes of a page's wishes, and where it is scrolled to: the same for either engine.
use super::*;

pub(super) fn is_warning(app: &AppHandle, id: &str) -> bool {
    app.state::<Browser>()
        .pages()
        .get(id)
        .is_some_and(|p| p.warning)
}

fn is_pdf(app: &AppHandle, id: &str) -> bool {
    app.state::<Browser>()
        .pages()
        .get(id)
        .is_some_and(|p| p.pdf)
}

/// A page asks for a window. The person's rule for the site decides, and else whether they did
/// something there. `page` is the address of the one that asks, if it has one.
pub(super) fn asks_for_window(
    app: &AppHandle,
    tab: &str,
    url: Url,
    page: Option<String>,
    user: bool,
    behind: bool,
) {
    use crate::site::PermissionState::{Allow, Default, Deny};
    if let Some(page) = &page {
        let shield = app.state::<crate::shield::Shield>();
        if shield.stops_window(url.as_str(), page) {
            return;
        }
    }
    let origin = page.and_then(|s| crate::site::normalize_origin(&s).ok());
    let rule = origin
        .as_deref()
        .and_then(|origin| crate::site::get_popup_permission(&app.state::<Store>(), origin).ok())
        .unwrap_or(Default);
    match (rule, user) {
        (Deny, _) => {}
        (Allow, _) | (Default, true) => {
            let popup = json!({"tabId":tab,"url":url.as_str(),"behind":behind});
            tell_about(app, tab, "browser:popup", popup);
        }
        (Default, false) => {
            if let Some(origin) = origin {
                crate::site::ask_popup_permission(app, tab, origin, url.into());
            }
        }
    }
}

/// Whether a key that was pressed in a page belongs to Nagi, which is told of it.
pub(super) fn key_taken(app: &AppHandle, tab: &str, key: u32) -> bool {
    let Some(combo) = crate::keys::pressed(key).filter(|combo| {
        let keys = app.state::<crate::keys::Forwarded>();
        // A PDF comes with a search and sizes of its own.
        let own = keys.is_tool(combo) && is_pdf(app, tab);
        keys.has(combo) && !own
    }) else {
        return false;
    };
    let shortcut = json!({"tabId":tab,"combo":combo});
    tell_about(app, tab, "browser:shortcut", shortcut);
    true
}

/// What the script in a page says of its place, if it says so in a way that can be believed.
pub(super) fn heard_scroll(app: &AppHandle, tab: &str, instance: u64, event: &Value) {
    if event["name"] != SCROLL_BINDING {
        return;
    }
    let payload = event["payload"].as_str().filter(|p| p.len() <= 4096);
    let said = payload.and_then(|p| serde_json::from_str::<(String, f64)>(p).ok());
    let Some((href, y)) = said.filter(|(_, y)| y.is_finite()) else {
        return;
    };
    if let Ok(url) = web_url(&href) {
        record_scroll_push(app, tab, instance, url.into(), y);
    }
}

pub(super) const SCROLL_BINDING: &str = "__nagiScroll";
pub(super) const SCROLL_WORLD: &str = "nagi_scroll";
/// Runs inside a dedicated isolated world (`nagi_scroll`) so page scripts cannot
/// see or invoke `__nagiScroll`, and pushes scroll position continuously and cheaply.
pub(super) const SCROLL_TRACKER: &str = r#"(() => {
  if (window !== window.top) return;
  const getY = Object.getOwnPropertyDescriptor(Window.prototype, 'scrollY')?.get;
  let lastY = -1;
  let lastHref = '';
  let timer = 0;
  const send = () => {
    if (timer) { clearTimeout(timer); timer = 0; }
    try {
      const href = String(document.location?.href || '');
      const raw = getY ? getY.call(window) : window.scrollY;
      const y = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
      if (y === lastY && href === lastHref) return;
      lastY = y;
      lastHref = href;
      if (typeof __nagiScroll === 'function') {
        __nagiScroll(JSON.stringify([href, y]));
      }
    } catch {}
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(send, 120);
  };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('pagehide', send, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') send();
  }, { passive: true });
})()"#;

/// How long a page that is still growing is tried again.
pub(super) const RETURNING: Duration = Duration::from_secs(5);
/// Returns a page to where it was left. A page that is still growing is tried
/// again for a few seconds; a reader who has already moved is left alone.
pub(super) fn return_to(scroll: f64) -> String {
    format!(
        r#"(() => {{
  if (scrollY > 0 && !location.hash) return;
  const until = Date.now() + {};
  let moved = false;
  const heard = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const stop = () => {{ moved = true; for (const e of heard) removeEventListener(e, stop, true); }};
  for (const e of heard) addEventListener(e, stop, {{ capture: true, passive: true }});
  const go = () => {{
    if (moved) return;
    scrollTo({{ top: {scroll}, behavior: 'instant' }});
    if (Math.abs(scrollY - {scroll}) > 1 && Date.now() < until) setTimeout(go, 100);
    else stop();
  }};
  go();
}})()"#,
        RETURNING.as_millis()
    )
}
