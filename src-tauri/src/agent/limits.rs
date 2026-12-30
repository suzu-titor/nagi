//! How much of a subscription is used up, as the provider's own program reports it. Nagi reads
//! no sign-in and asks no server itself, and no model is called for it.
use super::{installed, protocol::Provider, quiet, session::Pipe};
use crate::{
    error::Result,
    store::{new_id, now_ms, Store},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::State;

const PATIENCE: Duration = Duration::from_secs(20);
/// Read again after this long, and before a scheduled build.
const FRESH: i64 = 2 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    /// "session", "week", "month" or "other".
    pub kind: &'static str,
    pub minutes: Option<i64>,
    /// The models it counts for, when it is not all of them.
    pub models: Option<String>,
    pub used: f64,
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub provider: &'static str,
    pub plan: Option<String>,
    pub windows: Vec<Window>,
    /// Why there are none.
    pub reason: Option<String>,
    pub read_at: i64,
}

impl Limits {
    fn none(provider: Provider, reason: String) -> Self {
        Self {
            provider: provider.id(),
            plan: None,
            windows: Vec::new(),
            reason: Some(reason),
            read_at: now_ms(),
        }
    }

    /// When a build can start again, if one can't now. A limit for some models only stops
    /// those, and which ones they are is not always said, so it holds nothing back here.
    pub fn full_until(&self, now: i64) -> Option<i64> {
        let full = self
            .windows
            .iter()
            .filter(|w| w.models.is_none() && w.used >= 100.0);
        full.filter_map(|w| w.resets_at)
            .filter(|at| *at > now)
            .max()
    }
}

static KNOWN: Mutex<Vec<Limits>> = Mutex::new(Vec::new());

fn known(provider: Provider) -> Option<Limits> {
    let all = KNOWN.lock().unwrap();
    all.iter().find(|l| l.provider == provider.id()).cloned()
}

fn keep(limits: &Limits) {
    let mut all = KNOWN.lock().unwrap();
    all.retain(|l| l.provider != limits.provider);
    all.push(limits.clone());
}

fn time(said: &Value) -> Option<i64> {
    let at = chrono::DateTime::parse_from_rfc3339(said.as_str()?).ok()?;
    Some(at.timestamp_millis())
}

/* What each of them says --------------------------------------------------- */

pub fn claude(said: &Value) -> Vec<Window> {
    let rates = &said["rate_limits"];
    let kind = |group: &str| match group {
        "session" => ("session", Some(300)),
        "weekly" => ("week", Some(10_080)),
        "monthly" => ("month", None),
        _ => ("other", None),
    };
    let listed = rates["limits"].as_array().into_iter().flatten();
    let found: Vec<Window> = listed
        .filter_map(|l| {
            let (kind, minutes) = kind(l["group"].as_str().unwrap_or_default());
            let model = &l["scope"]["model"];
            let models = model["display_name"].as_str().or(model.as_str());
            let some = !l["scope"].is_null();
            Some(Window {
                kind,
                minutes,
                models: some.then(|| models.unwrap_or("Some models").to_string()),
                used: l["percent_precise"].as_f64().or(l["percent"].as_f64())?,
                resets_at: time(&l["resets_at"]),
            })
        })
        .collect();
    if !found.is_empty() {
        return found;
    }
    // Older versions name the two windows alone.
    let two = [("five_hour", "session"), ("seven_day", "weekly")];
    two.into_iter()
        .filter_map(|(name, group)| {
            let (kind, minutes) = kind(group);
            Some(Window {
                kind,
                minutes,
                models: None,
                used: rates[name]["utilization"].as_f64()?,
                resets_at: time(&rates[name]["resets_at"]),
            })
        })
        .collect()
}

pub fn codex(said: &Value) -> Vec<Window> {
    let window = |w: &Value, models: Option<&str>| {
        let minutes = w["windowDurationMins"].as_i64();
        Some(Window {
            kind: match minutes {
                Some(m) if m <= 24 * 60 => "session",
                Some(m) if m <= 7 * 24 * 60 => "week",
                Some(_) => "month",
                None => "other",
            },
            minutes,
            models: models.map(Into::into),
            used: w["usedPercent"].as_f64()?,
            resets_at: w["resetsAt"].as_i64().map(|s| s * 1000),
        })
    };
    let main = &said["rateLimits"];
    let mut found: Vec<Window> = [&main["primary"], &main["secondary"]]
        .into_iter()
        .filter_map(|w| window(w, None))
        .collect();
    for (id, more) in said["rateLimitsByLimitId"]
        .as_object()
        .into_iter()
        .flatten()
    {
        if main["limitId"] == **id {
            continue;
        }
        let name = more["limitName"].as_str().unwrap_or(id);
        let two = [&more["primary"], &more["secondary"]].into_iter();
        found.extend(two.filter_map(|w| window(w, Some(name))));
    }
    found
}

pub fn gemini(said: &Value) -> Vec<Window> {
    let groups = said["command"]["data"]["groups"].as_array();
    let mut found = Vec::new();
    for group in groups.into_iter().flatten() {
        let buckets = group["buckets"].as_array().into_iter().flatten();
        found.extend(buckets.filter_map(|b| {
            let (kind, minutes) = match b["window"].as_str().unwrap_or_default() {
                "5h" => ("session", Some(300)),
                "weekly" => ("week", Some(10_080)),
                _ => ("other", None),
            };
            Some(Window {
                kind,
                minutes,
                models: group["name"].as_str().map(Into::into),
                used: (1.0 - b["remaining_fraction"].as_f64()?).clamp(0.0, 1.0) * 100.0,
                resets_at: time(&b["reset_time"]),
            })
        }));
    }
    found
}

/* Asking ------------------------------------------------------------------- */

/// Sends lines and waits for the answer to one of them. None if it never comes. `more` are
/// arguments that keep the person's own hooks from running for it.
pub(super) fn ask_program(
    provider: Provider,
    program: &Path,
    folder: &Path,
    more: &[&str],
    lines: &[Value],
    answer: impl Fn(&Value) -> Option<Value>,
) -> Option<Value> {
    let mut command = quiet(program);
    match provider {
        Provider::Claude => command.args([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--input-format",
            "stream-json",
            "--no-session-persistence",
            "--strict-mcp-config",
        ]),
        _ => command
            .args(["app-server", "--stdio", "--forced-login-method", "chatgpt"])
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY"),
    };
    command.args(more);
    let pipe = Pipe::start(command, folder).ok()?;
    for line in lines {
        pipe.send(line.clone()).ok()?;
    }
    let end = Instant::now() + PATIENCE;
    loop {
        let left = end.checked_duration_since(Instant::now())?;
        let line = pipe.next_within(left)?.ok()?;
        let frame: Value = serde_json::from_str(&line).unwrap_or_default();
        if let Some(found) = answer(&frame) {
            return Some(found);
        }
    }
}

pub(super) fn codex_hello() -> [Value; 2] {
    let client = json!({"name":"nagi","title":"Nagi","version":env!("CARGO_PKG_VERSION")});
    let able = json!({"experimentalApi":true,"requestAttestation":false});
    [
        json!({"id":1,"method":"initialize","params":{"clientInfo":client,"capabilities":able}}),
        json!({"method":"initialized"}),
    ]
}

/// The answer to a request to Claude Code, by the name it was given.
pub(super) fn claude_answer(frame: &Value, id: &str) -> Option<Value> {
    let said = &frame["response"];
    (frame["type"] == "control_response" && said["request_id"] == id)
        .then(|| said["response"].clone())
}

/// An empty folder of Nagi's own, so that no project is looked at.
pub(super) fn in_empty_folder<T>(store: &Store, ask: impl FnOnce(&Path) -> T) -> Result<T> {
    let folder = store.1.join("ask").join(new_id());
    std::fs::create_dir_all(&folder)?;
    let said = ask(&folder);
    let _ = std::fs::remove_dir_all(&folder);
    Ok(said)
}

type Finder = fn(&Value) -> Vec<Window>;

fn read(store: &Store, provider: Provider, program: &Path) -> Result<Limits> {
    let name = provider.name();
    let (said, find): (Option<Value>, Finder) = match provider {
        Provider::Claude => {
            let request = json!({"type":"control_request","request_id":"usage","request":{"subtype":"get_usage"}});
            let said = in_empty_folder(store, |at| {
                ask_program(provider, program, at, &["--restricted"], &[request], |f| {
                    claude_answer(f, "usage")
                })
            })?;
            (said, claude)
        }
        Provider::Codex => {
            let [hello, ready] = codex_hello();
            let request = json!({"id":2,"method":"account/rateLimits/read"});
            let said = in_empty_folder(store, |at| {
                ask_program(provider, program, at, &[], &[hello, ready, request], |f| {
                    (f["id"] == 2 && f["method"].is_null()).then(|| f["result"].clone())
                })
            })?;
            (said, codex)
        }
        Provider::Gemini => {
            let said = super::probe(program, &["usage", "--json"], PATIENCE).ok();
            (said.and_then(|s| serde_json::from_str(&s).ok()), gemini)
        }
        Provider::Grok | Provider::Kimi => {
            return Ok(Limits::none(
                provider,
                format!("{name} doesn't tell other programs how much of its plan is used."),
            ))
        }
    };
    let Some(said) = said else {
        let why = format!("{name} did not answer. Check that it is signed in, then try again.");
        return Ok(Limits::none(provider, why));
    };
    let windows = find(&said);
    let plan = said["subscription_type"]
        .as_str()
        .or(said["rateLimits"]["planType"].as_str());
    Ok(Limits {
        provider: provider.id(),
        plan: plan.map(Into::into),
        reason: windows
            .is_empty()
            .then(|| format!("{name} reports no limits for this sign-in.")),
        windows,
        read_at: now_ms(),
    })
}

/// What is known, read again if it is old or was asked for.
fn current(store: &Store, provider: Provider, program: &Path, again: bool) -> Result<Limits> {
    if let Some(limits) = known(provider).filter(|l| !again && now_ms() - l.read_at < FRESH) {
        return Ok(limits);
    }
    let limits = read(store, provider, program)?;
    // What a failed look finds is no news about the limits.
    if !limits.windows.is_empty() {
        keep(&limits);
    }
    Ok(limits)
}

/// Until when nothing can start with this provider, if its limit is used up. Not knowing
/// holds nothing back: the provider says so itself when the build starts.
pub(super) fn full_until(store: &Store, provider: Provider, program: &Path) -> Option<i64> {
    let limits = current(store, provider, program, false).ok()?;
    limits.full_until(now_ms())
}

/// The limits of every assistant that is installed.
#[tauri::command(async)]
pub fn usage_limits(store: State<'_, Store>, again: bool) -> Vec<Limits> {
    let store = store.inner();
    std::thread::scope(|s| {
        let asked = Provider::ALL.map(|p| {
            s.spawn(move || {
                let (provider, program) = installed(p.id()).ok()?;
                current(store, provider, &program, again).ok()
            })
        });
        asked
            .into_iter()
            .filter_map(|t| t.join().ok().flatten())
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_provider_is_understood_in_its_own_words() {
        let said = json!({"rate_limits":{"limits":[
            {"group":"session","percent":74,"percent_precise":73.3,"resets_at":"2026-12-27T20:30:00+00:00","scope":null},
            {"group":"weekly","percent":100,"resets_at":"2027-01-03T06:00:00+00:00","scope":{"model":{"display_name":"Fable"}}}
        ]}});
        let found = claude(&said);
        assert_eq!((found[0].kind, found[0].used), ("session", 73.3));
        assert_eq!(found[0].resets_at, Some(1_798_403_400_000));
        assert_eq!(found[1].models.as_deref(), Some("Fable"));

        let old = json!({"rate_limits":{"five_hour":{"utilization":5,"resets_at":null},"seven_day":null}});
        assert_eq!(claude(&old).len(), 1);

        let said = json!({"rateLimits":{"limitId":"codex",
            "primary":{"usedPercent":100,"windowDurationMins":300,"resetsAt":1_798_404_129},
            "secondary":{"usedPercent":36,"windowDurationMins":10080,"resetsAt":1_798_940_709}},
            "rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":100}},
              "small":{"limitName":"Small","primary":{"usedPercent":1,"windowDurationMins":300}}}});
        let found = codex(&said);
        assert_eq!(found.len(), 3);
        assert_eq!((found[1].kind, found[1].used), ("week", 36.0));
        assert_eq!(found[2].models.as_deref(), Some("Small"));

        let said = json!({"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[
            {"window":"5h","remaining_fraction":0.25,"reset_time":"2026-12-27T20:40:18Z"},{"window":"weekly"}]}]}}});
        let found = gemini(&said);
        assert_eq!((found.len(), found[0].used), (1, 75.0));
        for read in [claude, codex, gemini] {
            assert!(read(&json!({"nothing":true})).is_empty());
        }
    }

    /// Asks the assistants that are really installed here. It calls no model.
    #[test]
    #[ignore = "needs signed-in assistants"]
    fn the_installed_programs_answer() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("nagi.db")).unwrap();
        for provider in Provider::ALL {
            let Ok((_, program)) = installed(provider.id()) else {
                continue;
            };
            let found = read(&store, provider, &program).unwrap();
            let kinds: Vec<_> = found.windows.iter().map(|w| w.kind).collect();
            println!("{}: {kinds:?} {:?}", provider.id(), found.reason);
            assert!(found
                .windows
                .iter()
                .all(|w| (0.0..=100.0).contains(&w.used)));
        }
    }

    #[test]
    fn only_a_full_limit_for_everything_holds_back() {
        let window = |used, models: Option<&str>, resets_at| Window {
            kind: "session",
            minutes: None,
            models: models.map(Into::into),
            used,
            resets_at,
        };
        let with = |windows| Limits {
            windows,
            ..Limits::none(Provider::Claude, String::new())
        };
        assert_eq!(
            with(vec![window(99.0, None, Some(50))]).full_until(10),
            None
        );
        assert_eq!(
            with(vec![window(100.0, Some("Fable"), Some(50))]).full_until(10),
            None
        );
        let two = with(vec![
            window(100.0, None, Some(50)),
            window(100.0, None, Some(90)),
        ]);
        assert_eq!(two.full_until(10), Some(90));
        assert_eq!(two.full_until(95), None, "it has started again");
    }
}
