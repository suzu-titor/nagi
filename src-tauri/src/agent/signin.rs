//! Signing in to an assistant in a window of Nagi. The assistant's own program makes the link and
//! waits for the answer, as it would with any browser. Nagi only catches that link before a
//! browser opens, shows it, and closes the window when the program says that it is done. It never
//! looks into that page.
use super::{
    codex,
    protocol::{clip, Provider},
    quiet,
    session::Pipe,
    setup::{extract_sign_in_url, valid_sign_in_url, ProviderSetups, SetupSession},
};
use crate::{
    apps,
    error::{AppError, Result},
    files::plain,
    windowing::tell,
};
use portable_pty::CommandBuilder;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Window};

/// Where the copy of Nagi that Claude Code takes for the browser leaves the link.
const LINK_FILE: &str = "NAGI_LINK_FILE";
/// After the last page some programs need a moment to finish, and the person closes it at once.
const CLOSING: Duration = Duration::from_secs(4);
/// How long Claude Code may take to hand its link over. The one that it prints needs a code.
const HANDS_OVER: Duration = Duration::from_secs(8);

/// Everything that waits for one sign-in.
#[derive(Clone)]
pub(super) struct Waits {
    pub app: AppHandle,
    /// The window it was started in.
    pub window: Window,
    pub setups: ProviderSetups,
    pub provider: Provider,
    pub id: String,
}

/// Nagi was started as "the browser" by a sign-in: it notes the link and is done.
pub fn hand_over() -> bool {
    let (Some(file), Some(link)) = (std::env::var_os(LINK_FILE), std::env::args().nth(1)) else {
        return false;
    };
    // In one step, so that nobody reads half of it.
    let half = PathBuf::from(&file).with_extension("part");
    let _ = std::fs::write(&half, link).and_then(|()| std::fs::rename(&half, &file));
    true
}

/// Keeps the program from opening a browser of its own. Each has its own way.
pub(super) fn keep_quiet(provider: Provider, cmd: &mut CommandBuilder, file: &Path) {
    match provider {
        Provider::Claude => {
            if let Ok(nagi) = std::env::current_exe() {
                cmd.env("BROWSER", plain(&nagi));
                cmd.env(LINK_FILE, plain(file));
            }
        }
        Provider::Grok => cmd.env("NO_OPEN_BROWSER", "1"),
        // It is spoken to in messages and opens nothing.
        Provider::Codex => {}
        // They have no switch for it. Without the programs that open links they print it alone.
        Provider::Gemini | Provider::Kimi => {
            if let Some(path) = std::env::var_os("PATH") {
                let opens = ["rundll32.exe", "powershell.exe", "pwsh.exe", "cmd.exe"];
                let left = std::env::split_paths(&path)
                    .filter(|dir| !opens.iter().any(|name| dir.join(name).is_file()));
                if let Ok(left) = std::env::join_paths(left) {
                    cmd.env("PATH", left);
                }
            }
        }
    }
}

/// Claude Code gives its link to "the browser", which leaves it in this file.
pub(super) fn watch_for_link(waits: Waits, file: PathBuf) {
    if waits.provider != Provider::Claude {
        return;
    }
    std::thread::spawn(move || {
        while waits.setups.lock().contains_key(&waits.id) {
            if let Ok(link) = std::fs::read_to_string(&file) {
                let _ = std::fs::remove_file(&file);
                if let Some(link) = valid_sign_in_url(waits.provider, &link) {
                    return open(&waits, link, false);
                }
            }
            std::thread::sleep(Duration::from_millis(150));
        }
    });
}

/// More of what the program said has come.
pub(super) fn heard(waits: &Waits, said: &str) {
    if waits
        .setups
        .lock()
        .get(&waits.id)
        .is_none_or(|s| s.link.is_some())
    {
        return;
    }
    let Some(link) = extract_sign_in_url(waits.provider, said) else {
        return;
    };
    if waits.provider != Provider::Claude {
        return open(waits, link, false);
    }
    // The page behind this one shows a code to be typed in, so it is only for the case that the
    // other link does not come.
    let waits = waits.clone();
    std::thread::spawn(move || {
        std::thread::sleep(HANDS_OVER);
        open(&waits, link, true);
    });
}

/// Shows the page. The first link counts.
fn open(waits: &Waits, link: String, code: bool) {
    let Waits {
        app,
        window,
        setups,
        provider,
        id,
    } = waits;
    match setups.lock().get_mut(id) {
        Some(session) if session.link.is_none() => session.link = Some(link.clone()),
        _ => return,
    }
    let Ok(url) = link.parse() else { return };
    let closed = {
        let waits = waits.clone();
        move || gone(&waits)
    };
    let label = apps::sign_in_page(app, window, url, provider.name(), closed);
    let shown = label.is_some();
    if let Some(label) = label {
        let mut sessions = setups.lock();
        match sessions.get_mut(id) {
            Some(session) => session.window = Some(label),
            // It ended while the window was made.
            None => {
                drop(sessions);
                close(app, &label);
            }
        }
    }
    let news = json!({ "sessionId": id, "shown": shown, "code": code });
    tell(app, "provider-setup:page", news);
}

fn close(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
}

/// The person closed the window. If the sign-in was not done, it is not going to be.
fn gone(waits: &Waits) {
    let mine = |s: &mut SetupSession| s.window.take().is_some();
    if !waits.setups.lock().get_mut(&waits.id).is_some_and(mine) {
        return;
    }
    let waits = waits.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSING);
        if let Some(session) = waits.setups.lock().get_mut(&waits.id) {
            session.closed = true;
        }
        waits.setups.cancel(&waits.id);
    });
}

/// The program has ended: its window goes, and the interface hears of it.
pub(super) fn over(waits: &Waits, ok: bool, code: Option<u32>, said: &str) {
    let session = waits.setups.lock().remove(&waits.id);
    let closed = session.as_ref().is_some_and(|s| s.closed);
    if let Some(label) = session.and_then(|s| s.window) {
        close(&waits.app, &label);
    }
    let news = json!({
        "sessionId": waits.id, "code": code, "ok": ok, "closed": closed, "said": words(said),
    });
    tell(&waits.app, "provider-setup:exit", news);
    if ok {
        crate::t3::assistants_changed(&waits.app);
    }
}

/// The last lines, without the links, which are of no use any more.
fn words(said: &str) -> String {
    let lines: Vec<_> = said
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.contains("://"))
        .collect();
    clip(&lines[lines.len().saturating_sub(8)..].join("\n"))
}

/// Brings the window to the front, or gives its page to the person's usual browser.
pub(super) fn show(
    app: &AppHandle,
    setups: &ProviderSetups,
    id: &str,
    outside: bool,
) -> Result<()> {
    let ended = || AppError::NotFound("That sign-in has ended.".into());
    let (label, link) = {
        let mut sessions = setups.lock();
        let session = sessions.get_mut(id).ok_or_else(ended)?;
        let label = if outside {
            session.window.take()
        } else {
            session.window.clone()
        };
        (label, session.link.clone().ok_or_else(ended)?)
    };
    if outside {
        open_outside(link);
        if let Some(label) = label {
            close(app, &label);
        }
    } else if let Some(window) = label.and_then(|l| app.get_webview_window(&l)) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    Ok(())
}

#[cfg(windows)]
fn open_outside(link: String) {
    use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    use windows_core::{w, HSTRING};
    std::thread::spawn(move || unsafe {
        let link = HSTRING::from(link);
        ShellExecuteW(None, w!("open"), &link, None, None, SW_SHOWNORMAL);
    });
}
#[cfg(not(windows))]
fn open_outside(_: String) {}

/* Codex --------------------------------------------------------------------- */

const LOGIN: u64 = 2;
const LONGEST: Duration = Duration::from_secs(20 * 60);

/// Codex signs in for other programs: it answers with the link, and says when it is done.
pub(super) fn with_codex(waits: Waits, folder: &Path) -> Result<()> {
    let program = super::locate(Provider::Codex).ok_or_else(|| {
        AppError::Unavailable("Codex is not installed yet. Install it first.".into())
    })?;
    let mut command = quiet(&program);
    command.args(["app-server", "--stdio"]);
    let pipe = Pipe::start(command, folder)?;
    let session = SetupSession::server(pipe.tree.clone());
    waits.setups.lock().insert(waits.id.clone(), session);
    std::thread::spawn(move || {
        let done = codex_login(&waits, &pipe);
        drop(pipe);
        let said = done.as_ref().err().map(ToString::to_string);
        over(&waits, done.is_ok(), None, &said.unwrap_or_default());
    });
    Ok(())
}

fn codex_login(waits: &Waits, pipe: &Pipe) -> Result<()> {
    codex::initialize(pipe)?;
    let ask = json!({"id":LOGIN,"method":"account/login/start","params":{"type":"chatgpt"}});
    pipe.send(ask)?;
    let result = codex::reply(pipe, LOGIN)?;
    let link = result["authUrl"].as_str().unwrap_or_default();
    let link = valid_sign_in_url(Provider::Codex, link)
        .ok_or_else(|| AppError::Unavailable("Codex gave no sign-in page.".into()))?;
    open(waits, link, false);
    let end = Instant::now() + LONGEST;
    loop {
        let wait = end.saturating_duration_since(Instant::now());
        let line = pipe
            .next_within(wait)
            .ok_or_else(|| AppError::Unavailable("The sign-in took too long.".into()))?
            .map_err(|e| AppError::Unavailable(clip(&e)))?;
        let frame: Value = serde_json::from_str(&line).unwrap_or_default();
        if frame["method"] != "account/login/completed" {
            continue;
        }
        if frame["params"]["success"] == true {
            return Ok(());
        }
        let why = frame["params"]["error"].as_str().unwrap_or_default();
        return Err(AppError::Unavailable(clip(why)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_went_wrong_is_told_without_the_link() {
        let said = "Opening…\n\nhttps://x.ai/oauth?state=secret\n  Sign-in failed: denied \n";
        assert_eq!(words(said), "Opening…\nSign-in failed: denied");
    }

    #[cfg(windows)]
    #[test]
    fn nothing_that_opens_links_is_left_in_the_path() {
        let mut cmd = CommandBuilder::new("agy.exe");
        keep_quiet(Provider::Gemini, &mut cmd, Path::new("link"));
        let path = cmd.get_env("PATH").unwrap().to_owned();
        assert!(std::env::split_paths(&path).all(|d| !d.join("rundll32.exe").is_file()));
        assert!(!path.is_empty());
    }
}
