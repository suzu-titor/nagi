//! Whether a link opens its tab behind the page it is on. WebView2 asks for the new tab without
//! saying how the link was clicked, so the page's presses are watched, from a world of their own
//! that the site cannot reach, and the last one is remembered here.

use serde_json::{json, Value};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_SHIFT};
use windows_core::{w, HSTRING, PWSTR};

type Com = windows_core::Result<()>;

const WORLD: &str = "nagi-links";
const BINDING: &str = "__nagiBehind";
/// From a press to the tab it opens, also where the page is slow.
const RECENT: Duration = Duration::from_secs(5);
/// Says when a press asks for a tab behind, and when a later one no longer does.
const WATCH: &str = r#"(() => {
  let said = false;
  const heard = (e) => {
    if (!e.isTrusted || (e.type === 'keydown' && e.key !== 'Enter')) return;
    const held = e.ctrlKey || e.metaKey;
    const behind = !e.shiftKey && !e.altKey && (e.button === 1 || (!e.button && held));
    if (!behind && !said) return;
    said = behind;
    try { __nagiBehind(behind ? 'behind' : ''); } catch {}
  };
  addEventListener('pointerdown', heard, { capture: true, passive: true });
  addEventListener('keydown', heard, { capture: true, passive: true });
})()"#;

/// The page that was last asked for a tab behind it, and when.
static ASKED: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// The next tab this page opens goes behind it, or no longer does.
pub(crate) fn note(page: &str, behind: bool) {
    let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    if behind {
        *asked = Some((page.to_owned(), Instant::now()));
    } else if asked.as_ref().is_some_and(|(id, _)| id == page) {
        *asked = None;
    }
}

fn noted(page: &str) -> bool {
    let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    let last = asked.take_if(|(id, _)| id == page);
    last.is_some_and(|(_, at)| at.elapsed() < RECENT)
}

/// Answers for the tab this page is opening now.
pub(super) fn behind(page: &str) -> bool {
    let down = |key: i32| unsafe { GetAsyncKeyState(key) } < 0;
    // A frame from another site keeps its presses to itself. There the key still says it.
    noted(page) || (down(VK_CONTROL.0.into()) && !down(VK_SHIFT.0.into()))
}

pub(super) unsafe fn watch(core: &ICoreWebView2, page: String) -> Com {
    core.GetDevToolsProtocolEventReceiver(w!("Runtime.bindingCalled"))?
        .add_DevToolsProtocolEventReceived(
            &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut raw = PWSTR::null();
                args.ParameterObjectAsJson(&mut raw)?;
                let said: Value = serde_json::from_str(&take_pwstr(raw)).unwrap_or_default();
                if said["name"] == BINDING {
                    note(&page, said["payload"] == "behind");
                }
                Ok(())
            })),
            &mut 0,
        )?;
    let binding = json!({ "name": BINDING, "executionContextName": WORLD });
    let script = json!({ "source": WATCH, "worldName": WORLD });
    for (method, params) in [
        (w!("Runtime.addBinding"), binding),
        (w!("Page.addScriptToEvaluateOnNewDocument"), script),
    ] {
        core.CallDevToolsProtocolMethod(method, &HSTRING::from(params.to_string()), None)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_press_sends_one_tab_behind_its_own_page() {
        note("a", true);
        assert!(!noted("b"));
        assert!(noted("a"));
        assert!(!noted("a"));
        note("a", true);
        note("b", false);
        note("a", false);
        assert!(!noted("a"));
    }
}
