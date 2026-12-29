//! Official assistant status checks and interactive sign-in / install flows.
//!
//! Nagi never reads another company's secret files or cookies and never asks for
//! third-party passwords. Status comes only from each official CLI's own status
//! command, and Connect / Install run only hardcoded official user-level commands
//! (no administrator rights) inside a scoped PTY.
use super::{locate, probe_both, protocol::Provider, ProbeError};
use crate::{
    error::{AppError, Result},
    files::plain,
    store::{new_id, Store},
    terminal::{kill_tree, take_text},
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, State};

const MAX_WRITE: usize = 64 * 1024;
const MAX_URL_LEN: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthCheck {
    Connected(Option<String>),
    SignedOut,
    /// Older or custom CLIs that do not understand the status subcommand.
    Unknown,
    TimedOut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SetupAction {
    Install,
    Login,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStarted {
    pub session_id: String,
    pub command: String,
}

/// Official user-level installer command (no admin rights), shown to the person before running.
pub fn install_command(provider: Provider) -> Option<&'static str> {
    match provider {
        Provider::Claude => Some("irm https://claude.ai/install.ps1 | iex"),
        Provider::Codex => Some("npm install -g @openai/codex"),
        Provider::Grok => Some("npm install -g @xai-org/grok-cli"),
        Provider::Gemini => Some("npm install -g @google/gemini-cli"),
    }
}

/// Official sign-in command shown to the person and run inside Nagi's setup terminal.
pub fn login_command(provider: Provider) -> Option<&'static str> {
    match provider {
        Provider::Claude => Some("claude auth login"),
        Provider::Codex => Some("codex login"),
        Provider::Grok => Some("grok login"),
        Provider::Gemini => Some("agy login"),
    }
}

/// Honest note on subscription vs separate API key billing.
pub fn billing_note(provider: Provider) -> &'static str {
    match provider {
        Provider::Claude => {
            "Uses your Claude subscription. If you configure an Anthropic API key in Claude Code, API usage is billed separately."
        }
        Provider::Codex => {
            "Uses your ChatGPT subscription. If you configure an OpenAI API key in Codex, API usage is billed separately."
        }
        Provider::Grok => {
            "Uses your SuperGrok subscription. If you configure an xAI API key in Grok, API usage is billed separately."
        }
        Provider::Gemini => {
            "Uses your Google account sign-in. If you configure a Gemini API key, API usage is billed separately."
        }
    }
}

fn sign_in_hosts(provider: Provider) -> &'static [&'static str] {
    match provider {
        Provider::Claude => &["claude.ai", "claude.com", "anthropic.com"],
        Provider::Codex => &["openai.com", "chatgpt.com"],
        Provider::Grok => &["x.ai", "grok.com"],
        Provider::Gemini => &["accounts.google.com", "google.com"],
    }
}

/// Validates an official HTTPS sign-in URL for a provider. Rejects credentials and unknown hosts.
pub fn valid_sign_in_url(provider: Provider, raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.len() > MAX_URL_LEN || text.chars().any(char::is_whitespace) {
        return None;
    }
    let parsed = url::Url::parse(text).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let allowed = sign_in_hosts(provider)
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")));
    allowed.then(|| text.to_owned())
}

/// Strips ANSI CSI/OSC escape sequences so URLs printed in a PTY can be detected cleanly.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for ch in chars.by_ref() {
                        if ('@'..='~').contains(&ch) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' || (ch == '\x1b' && chars.peek() == Some(&'\\')) {
                            if ch == '\x1b' {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub fn extract_sign_in_url(provider: Provider, text: &str) -> Option<String> {
    let clean = strip_ansi(text);
    for token in clean.split_whitespace() {
        let Some(pos) = token.find("https://") else {
            continue;
        };
        let trimmed = token[pos..].trim_end_matches(|c: char| ".,;:!?)>]\"'".contains(c));
        if let Some(valid) = valid_sign_in_url(provider, trimmed) {
            return Some(valid);
        }
    }
    None
}

/* Official status command parsing ------------------------------------------- */

fn looks_unknown_subcommand(low: &str) -> bool {
    [
        "unknown command",
        "unrecognized subcommand",
        "unrecognized command",
        "unexpected argument",
        "no such subcommand",
        "is not a recognized",
    ]
    .iter()
    .any(|needle| low.contains(needle))
}

fn looks_signed_out(low: &str) -> bool {
    [
        "not logged in",
        "not signed in",
        "not authenticated",
        "unauthenticated",
        "please log in",
        "please sign in",
        "login required",
        "logged in: false",
        "authenticated: false",
    ]
    .iter()
    .any(|needle| low.contains(needle))
}

fn clean_account(raw: &str) -> Option<String> {
    let text: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(120)
        .collect();
    (!text.is_empty()).then_some(text)
}

fn extract_email(text: &str) -> Option<String> {
    text.split_whitespace().find_map(|w| {
        let trimmed = w.trim_matches(|c: char| "()<>[]\"',;:".contains(c));
        let (local, domain) = trimmed.split_once('@')?;
        (!local.is_empty()
            && !domain.is_empty()
            && domain.contains('.')
            && !trimmed.contains("://"))
        .then(|| trimmed.to_owned())
    })
}

fn format_plan(raw: &str) -> Option<String> {
    let low = raw.to_ascii_lowercase().replace(['_', '-', ' '], "");
    if low.is_empty() {
        return None;
    }
    let known = match low.as_str() {
        "max" | "claudemax" | "claudemaxsubscription" | "claudemax5xsubscription" => "Claude Max",
        "pro" | "claudepro" | "claudeprosubscription" => "Claude Pro",
        "team" | "claudeteam" | "claudeteamsubscription" => "Claude Team",
        "enterprise" | "claudeenterprise" | "claudeenterprisesubscription" => "Claude Enterprise",
        "free" | "claudefree" | "claudefreesubscription" => "Claude Free",
        "chatgpt" | "chatgptplus" | "plus" => "ChatGPT Plus",
        "chatgptpro" => "ChatGPT Pro",
        "simulated" => "Simulated",
        _ => return clean_account(raw),
    };
    Some(known.into())
}

pub fn parse_claude_auth(ok: bool, output: &str) -> AuthCheck {
    let trimmed = output.trim();
    if let Some(start) = trimmed.find('{') {
        if let Ok(v) = serde_json::from_str::<Value>(&trimmed[start..]) {
            if let Some(logged_in) = v["loggedIn"].as_bool() {
                if !logged_in {
                    return AuthCheck::SignedOut;
                }
                let email = v["email"].as_str().and_then(clean_account);
                let plan = v["subscriptionType"]
                    .as_str()
                    .and_then(format_plan)
                    .or_else(|| {
                        let method = v["authMethod"].as_str().unwrap_or("");
                        if method.eq_ignore_ascii_case("apikey")
                            || method.eq_ignore_ascii_case("anthropicapikey")
                        {
                            Some("API key (billed separately)".into())
                        } else {
                            None
                        }
                    });
                let account = match (email, plan) {
                    (Some(e), Some(p)) => Some(format!("{e}, {p}")),
                    (Some(e), None) => Some(e),
                    (None, Some(p)) => Some(p),
                    (None, None) => None,
                };
                return AuthCheck::Connected(account);
            }
        }
    }
    let low = trimmed.to_ascii_lowercase();
    if looks_unknown_subcommand(&low) {
        return AuthCheck::Unknown;
    }
    if looks_signed_out(&low) {
        return AuthCheck::SignedOut;
    }
    if ok {
        return AuthCheck::Connected(extract_email(trimmed));
    }
    AuthCheck::Unknown
}

pub fn parse_codex_auth(ok: bool, output: &str) -> AuthCheck {
    let trimmed = output.trim();
    let low = trimmed.to_ascii_lowercase();
    if looks_unknown_subcommand(&low) {
        return AuthCheck::Unknown;
    }
    if looks_signed_out(&low) {
        return AuthCheck::SignedOut;
    }
    if low.contains("logged in") || ok {
        let email = extract_email(trimmed);
        let method = if low.contains("api key") {
            Some("API key (billed separately)".to_owned())
        } else if low.contains("chatgpt") {
            Some("ChatGPT".to_owned())
        } else {
            None
        };
        let account = match (email, method) {
            (Some(e), Some(m)) => Some(format!("{e}, {m}")),
            (Some(e), None) => Some(e),
            (None, Some(m)) => Some(m),
            (None, None) => None,
        };
        return AuthCheck::Connected(account);
    }
    AuthCheck::SignedOut
}

pub fn parse_grok_auth(ok: bool, output: &str) -> AuthCheck {
    let trimmed = output.trim();
    if let Some(start) = trimmed.find('{') {
        if let Ok(v) = serde_json::from_str::<Value>(&trimmed[start..]) {
            if let Some(logged_in) = v["loggedIn"].as_bool().or(v["authenticated"].as_bool()) {
                return if logged_in {
                    AuthCheck::Connected(v["email"].as_str().and_then(clean_account))
                } else {
                    AuthCheck::SignedOut
                };
            }
        }
    }
    let low = trimmed.to_ascii_lowercase();
    if looks_unknown_subcommand(&low) {
        return AuthCheck::Unknown;
    }
    if looks_signed_out(&low) {
        return AuthCheck::SignedOut;
    }
    if low.contains("logged in") || low.contains("authenticated") || ok {
        let account = extract_email(trimmed)
            .or_else(|| low.contains("grok.com").then(|| "grok.com".to_owned()));
        return AuthCheck::Connected(account);
    }
    AuthCheck::SignedOut
}

pub fn parse_gemini_auth(ok: bool, output: &str) -> AuthCheck {
    let trimmed = output.trim();
    if let Some(start) = trimmed.find('{') {
        if let Ok(v) = serde_json::from_str::<Value>(&trimmed[start..]) {
            if let Some(logged_in) = v["loggedIn"].as_bool().or(v["authenticated"].as_bool()) {
                return if logged_in {
                    AuthCheck::Connected(v["email"].as_str().and_then(clean_account))
                } else {
                    AuthCheck::SignedOut
                };
            }
        }
    }
    let low = trimmed.to_ascii_lowercase();
    if looks_unknown_subcommand(&low) {
        return AuthCheck::Unknown;
    }
    if looks_signed_out(&low) {
        return AuthCheck::SignedOut;
    }
    if ok || low.contains("logged in") || low.contains("signed in") {
        return AuthCheck::Connected(extract_email(trimmed));
    }
    // Offline it says "timed out waiting for available models", which is no word about the sign-in.
    if low.contains("timed out") {
        return AuthCheck::TimedOut;
    }
    AuthCheck::SignedOut
}

/// Runs the official status command of an installed CLI without reading any secret files.
/// Its words come along.
pub fn look(provider: Provider, program: &Path, timeout: Duration) -> (AuthCheck, String) {
    let args: &[&str] = match provider {
        Provider::Claude => &["auth", "status", "--json"],
        Provider::Codex => &["login", "status"],
        // They have no command for the sign-in alone. This one says it, and starts no conversation:
        // "auth status" would open one with these words as its first message.
        Provider::Grok | Provider::Gemini => &["models"],
    };
    match probe_both(program, args, timeout) {
        Ok((ok, output)) => (read_auth(provider, ok, &output), output),
        Err(ProbeError::TimedOut) => (AuthCheck::TimedOut, String::new()),
        Err(ProbeError::Failed) => (AuthCheck::Unknown, String::new()),
    }
}

/// What those words say about the sign-in.
pub fn read_auth(provider: Provider, ok: bool, output: &str) -> AuthCheck {
    match provider {
        Provider::Claude => parse_claude_auth(ok, output),
        Provider::Codex => parse_codex_auth(ok, output),
        Provider::Grok => parse_grok_auth(ok, output),
        Provider::Gemini => parse_gemini_auth(ok, output),
    }
}

/* Interactive PTY runner for official sign-in and installation -------------- */

struct SetupSession {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

#[derive(Default, Clone)]
pub struct ProviderSetups(Arc<Mutex<HashMap<String, SetupSession>>>);

impl ProviderSetups {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, SetupSession>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn write(&self, id: &str, data: &str) -> Result<()> {
        if data.len() > MAX_WRITE {
            return Err(AppError::Invalid("That input is too large.".into()));
        }
        let writer = self.lock().get(id).map(|s| s.writer.clone());
        let writer =
            writer.ok_or_else(|| AppError::NotFound("That setup session has ended.".into()))?;
        let mut writer = writer.lock().unwrap_or_else(|e| e.into_inner());
        writer.write_all(data.as_bytes())?;
        writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        let sessions = self.lock();
        let session = sessions
            .get(id)
            .ok_or_else(|| AppError::NotFound("That setup session has ended.".into()))?;
        session
            .master
            .resize(PtySize {
                cols: cols.clamp(20, 400),
                rows: rows.clamp(4, 200),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| AppError::Unavailable(format!("Could not resize setup terminal: {e}")))
    }

    pub fn cancel(&self, id: &str) {
        if let Some(mut session) = self.lock().remove(id) {
            if let Some(pid) = session.pid {
                kill_tree(pid);
            }
            let _ = session.killer.kill();
        }
    }

    pub fn close_all(&self) {
        let ids: Vec<String> = self.lock().keys().cloned().collect();
        for id in ids {
            self.cancel(&id);
        }
    }
}

fn build_setup_command(
    provider: Provider,
    action: SetupAction,
) -> Result<(CommandBuilder, String)> {
    let mut cmd = match action {
        SetupAction::Login => {
            let program = locate(provider).ok_or_else(|| {
                AppError::Unavailable(format!(
                    "{} is not installed yet. Install it first.",
                    provider.name()
                ))
            })?;
            let shown = login_command(provider)
                .unwrap_or(provider.program())
                .to_owned();
            let mut c = CommandBuilder::new(plain(&program));
            match provider {
                Provider::Claude => {
                    c.args(["auth", "login"]);
                }
                Provider::Codex => {
                    c.arg("login");
                }
                // Words that are no command of theirs are a first message to them.
                Provider::Grok | Provider::Gemini => {
                    c.arg("login");
                }
            }
            (c, shown)
        }
        SetupAction::Install => {
            let line = install_command(provider).ok_or_else(|| {
                AppError::Unavailable(format!(
                    "Nagi does not have an automatic installer for {}.",
                    provider.name()
                ))
            })?;
            let c = if cfg!(windows) {
                let mut ps = CommandBuilder::new("powershell.exe");
                ps.args([
                    "-NoLogo",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    line,
                ]);
                ps
            } else {
                let mut sh = CommandBuilder::new("sh");
                sh.args(["-c", line]);
                sh
            };
            (c, line.to_owned())
        }
    };
    cmd.0.env("TERM", "xterm-256color");
    if std::env::var_os("CLAUDECODE").is_some() {
        for (key, _) in std::env::vars_os() {
            let name = key.to_string_lossy();
            if name.starts_with("CLAUDE") && name != "CLAUDE_CONFIG_DIR" {
                cmd.0.env_remove(&key);
            }
        }
    }
    Ok(cmd)
}

#[tauri::command(async)]
pub fn provider_setup_start(
    app: AppHandle,
    store: State<'_, Store>,
    setups: State<'_, ProviderSetups>,
    provider: String,
    action: SetupAction,
    cols: u16,
    rows: u16,
) -> Result<SetupStarted> {
    let provider = Provider::from_id(&provider)
        .ok_or_else(|| AppError::Invalid("Choose a supported assistant.".into()))?;
    let (mut cmd, shown) = build_setup_command(provider, action)?;
    let cwd = store.1.join("setup");
    std::fs::create_dir_all(&cwd)?;
    cmd.cwd(plain(&cwd));

    let pair = native_pty_system()
        .openpty(PtySize {
            cols: cols.clamp(20, 400),
            rows: rows.clamp(4, 200),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::Unavailable(format!("Could not start setup terminal: {e}")))?;
    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::Unavailable(format!("Could not run setup command: {e}")))?;
    drop(pair.slave);
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| AppError::Unavailable(format!("Could not read setup output: {e}")))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| AppError::Unavailable(format!("Could not open setup input: {e}")))?;

    let session_id = new_id();
    setups.lock().insert(
        session_id.clone(),
        SetupSession {
            master: pair.master,
            writer: Arc::new(Mutex::new(writer)),
            killer: child.clone_killer(),
            pid: child.process_id(),
        },
    );

    let data_app = app.clone();
    let data_id = session_id.clone();
    std::thread::spawn(move || {
        let mut reader = reader;
        let mut buf = [0u8; 8192];
        let mut pending = Vec::new();
        let mut line_tail = String::new();
        let mut seen_urls = HashSet::new();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            pending.extend_from_slice(&buf[..n]);
            let text = take_text(&mut pending);
            if text.is_empty() {
                continue;
            }
            crate::windowing::tell(
                &data_app,
                "provider-setup:data",
                json!({ "sessionId": data_id, "data": text }),
            );
            line_tail.push_str(&text);
            if line_tail.len() > 8192 {
                let start = line_tail.ceil_char_boundary(line_tail.len() - 4096);
                line_tail.drain(..start);
            }
            if let Some(url) = extract_sign_in_url(provider, &line_tail) {
                if seen_urls.insert(url.clone()) {
                    crate::windowing::tell(
                        &data_app,
                        "provider-setup:url",
                        json!({ "sessionId": data_id, "url": url }),
                    );
                }
            }
        }
    });

    let exit_app = app.clone();
    let exit_id = session_id.clone();
    let all = setups.inner().clone();
    std::thread::spawn(move || {
        let code = child.wait().ok().map(|s| s.exit_code());
        let ok = code == Some(0);
        let session = all.lock().remove(&exit_id);
        drop(session);
        crate::windowing::tell(
            &exit_app,
            "provider-setup:exit",
            json!({ "sessionId": exit_id, "code": code, "ok": ok }),
        );
    });

    Ok(SetupStarted {
        session_id,
        command: shown,
    })
}

#[tauri::command(async)]
pub fn provider_setup_write(
    setups: State<'_, ProviderSetups>,
    session_id: String,
    data: String,
) -> Result<()> {
    setups.write(&session_id, &data)
}

#[tauri::command(async)]
pub fn provider_setup_resize(
    setups: State<'_, ProviderSetups>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    setups.resize(&session_id, cols, rows)
}

#[tauri::command(async)]
pub fn provider_setup_cancel(setups: State<'_, ProviderSetups>, session_id: String) -> Result<()> {
    setups.cancel(&session_id);
    Ok(())
}

/// Opens a verified official provider sign-in URL in the system browser.
#[tauri::command(async)]
pub fn provider_open_url(provider: String, url: String) -> Result<()> {
    let provider = Provider::from_id(&provider)
        .ok_or_else(|| AppError::Invalid("Choose a supported assistant.".into()))?;
    let verified = valid_sign_in_url(provider, &url).ok_or_else(|| {
        AppError::Forbidden("That link is not an official sign-in page for this assistant.".into())
    })?;
    #[cfg(windows)]
    {
        use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        use windows_core::{w, HSTRING};
        std::thread::spawn(move || unsafe {
            let link = HSTRING::from(verified);
            ShellExecuteW(None, w!("open"), &link, None, None, SW_SHOWNORMAL);
        });
    }
    #[cfg(not(windows))]
    {
        let _ = verified;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_status_json_and_fallbacks() {
        assert_eq!(
            parse_claude_auth(
                true,
                r#"{"loggedIn":true,"email":"alex@example.com","subscriptionType":"claude_pro_subscription"}"#
            ),
            AuthCheck::Connected(Some("alex@example.com, Claude Pro".into()))
        );
        assert_eq!(
            parse_claude_auth(true, r#"{"loggedIn":true,"authMethod":"apiKey"}"#),
            AuthCheck::Connected(Some("API key (billed separately)".into()))
        );
        assert_eq!(
            parse_claude_auth(true, r#"{"loggedIn":false}"#),
            AuthCheck::SignedOut
        );
        assert_eq!(
            parse_claude_auth(false, "error: unexpected argument 'auth'"),
            AuthCheck::Unknown
        );
    }

    #[test]
    fn parses_codex_grok_and_gemini_statuses() {
        assert_eq!(
            parse_codex_auth(true, "Logged in using ChatGPT (sam@example.com)"),
            AuthCheck::Connected(Some("sam@example.com, ChatGPT".into()))
        );
        assert_eq!(
            parse_codex_auth(false, "Not logged in"),
            AuthCheck::SignedOut
        );
        assert_eq!(
            parse_grok_auth(true, "You are logged in with grok.com."),
            AuthCheck::Connected(Some("grok.com".into()))
        );
        assert_eq!(
            parse_grok_auth(false, "You are not authenticated."),
            AuthCheck::SignedOut
        );
        assert_eq!(
            parse_gemini_auth(true, r#"{"loggedIn":true,"email":"dev@example.com"}"#),
            AuthCheck::Connected(Some("dev@example.com".into()))
        );
        assert_eq!(
            parse_gemini_auth(false, "Not signed in. Run agy auth login."),
            AuthCheck::SignedOut
        );
        // As they said it on 30 December 2026: grok 1.0.116 and agy, signed out and offline.
        let out = "You are not authenticated.\n\nDefault model: grok-4.6\n";
        assert_eq!(parse_grok_auth(true, out), AuthCheck::SignedOut);
        let models = "Fetching available models...\nError: ";
        let out = format!("{models}Please sign in to view available models.");
        assert_eq!(parse_gemini_auth(false, &out), AuthCheck::SignedOut);
        let offline = format!("{models}timed out waiting for available models");
        assert_eq!(parse_gemini_auth(false, &offline), AuthCheck::TimedOut);
    }

    #[test]
    fn allows_only_official_https_sign_in_urls() {
        assert_eq!(
            extract_sign_in_url(
                Provider::Claude,
                "\x1b[32mOpen https://claude.ai/oauth/authorize?code=123.\x1b[0m"
            ),
            Some("https://claude.ai/oauth/authorize?code=123".into())
        );
        assert_eq!(
            valid_sign_in_url(Provider::Claude, "http://claude.ai/login"),
            None
        );
        assert_eq!(
            valid_sign_in_url(Provider::Claude, "https://evil.example.com/claude.ai"),
            None
        );
        assert_eq!(
            valid_sign_in_url(Provider::Codex, "https://user:pass@auth.openai.com/login"),
            None
        );
        assert!(valid_sign_in_url(Provider::Codex, "https://auth.openai.com/authorize").is_some());
    }
}
