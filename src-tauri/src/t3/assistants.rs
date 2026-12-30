//! The assistants on this PC that Build does not look for by itself. Nagi adds them to Build's
//! settings before the service starts, once each: one that the person takes out stays out. Nothing
//! is started for it. Whether they are signed in is Build's to find out.
use crate::{
    agent::{locate, protocol::Provider},
    error::{AppError, Result},
};
use serde_json::{json, Map, Value};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

/// One that speaks the open protocol, with the sign-in that its program has. So the person signs
/// in to it once, in Nagi, and not a second time for Build.
struct Speaks {
    provider: Provider,
    /// What Build calls it, in its settings and in what is asked of it.
    id: &'static str,
    /// Its name in the list of the protocol, whose logo Build shows.
    agent: &'static str,
    args: &'static [&'static str],
}

const ADDED: [Speaks; 3] = [
    Speaks {
        provider: Provider::Gemini,
        id: "gemini",
        agent: "gemini",
        args: &["acp", "--stdio"],
    },
    Speaks {
        provider: Provider::Grok,
        id: "grok",
        agent: "grok-build",
        args: &["agent", "stdio"],
    },
    Speaks {
        provider: Provider::Kimi,
        id: "kimi",
        agent: "kimi-code",
        args: &["acp"],
    },
];

fn speaks(provider: Provider) -> Option<&'static Speaks> {
    ADDED.iter().find(|s| s.provider == provider)
}

/// The entry of an earlier version of Nagi, for which Gemini needed a second sign-in.
const EARLIER: &str = "antigravity";
fn earlier() -> Value {
    json!({ "driver": EARLIER, "displayName": "Gemini", "enabled": true, "config": {} })
}

/// How Build starts it. It takes no batch file, which is what an install with npm leaves.
fn start(speaks: &Speaks, program: &Path) -> (String, Vec<String>) {
    let path = program.to_string_lossy().into_owned();
    let own = speaks.args.iter().map(ToString::to_string);
    let batch = program
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    if !batch {
        return (path, own.collect());
    }
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let args = ["/d".into(), "/c".into(), path].into_iter().chain(own);
    (format!(r"{system}\System32\cmd.exe"), args.collect())
}

/// The program that such settings start, if they are as Nagi writes them.
fn program_in<'a>(speaks: &Speaks, entry: &'a Value) -> Option<&'a str> {
    let config = &entry["config"];
    if entry["driver"] != "acpRegistry" || config["agentId"] != speaks.id {
        return None;
    }
    let args = config["commandArgs"].as_array()?;
    let front = args.len().checked_sub(speaks.args.len())?;
    if args[front..].iter().ne(speaks.args.iter()) {
        return None;
    }
    match front {
        0 => config["commandPath"].as_str(),
        3 if args[0] == "/d" && args[1] == "/c" => args[2].as_str(),
        _ => None,
    }
}

/// What Build's settings say about it.
fn entry(speaks: &Speaks, program: &Path) -> Value {
    let (command, args) = start(speaks, program);
    let icon = format!(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/{}.svg",
        speaks.agent
    );
    json!({
        "driver": "acpRegistry", "displayName": speaks.provider.name(), "enabled": true,
        "config": {
            "source": "local", "agentId": speaks.id, "registryIconUrl": icon,
            "commandPath": command, "commandArgs": args,
        },
    })
}

/// True when the settings changed. `known` are those that were added at some time.
fn add_to(
    settings: &mut Map<String, Value>,
    known: &mut BTreeSet<String>,
    found: &[(Provider, PathBuf)],
) -> bool {
    let all = settings
        .entry("providerInstances")
        .or_insert_with(|| json!({}));
    let Some(all) = all.as_object_mut() else {
        return false;
    };
    let mut changed = false;
    let has = found.iter().any(|(p, _)| *p == Provider::Gemini);
    if has && known.contains(EARLIER) && !known.contains("gemini") {
        if all.get(EARLIER) == Some(&earlier()) {
            all.remove(EARLIER);
            changed = true;
        } else {
            // Taken out or changed by the person, who wants no other one in its place.
            known.insert("gemini".into());
        }
    }
    for (speaks, program) in found.iter().filter_map(|(p, at)| Some((speaks(*p)?, at))) {
        let name = speaks.id;
        match all.get_mut(name) {
            None if known.insert(name.into()) => {
                all.insert(name.into(), entry(speaks, program));
                changed = true;
            }
            // The person's own, from before Nagi looked.
            Some(_) if !known.contains(name) => {}
            // It has moved, as with an update.
            Some(there) => {
                let gone = program_in(speaks, there).is_some_and(|at| !Path::new(at).exists());
                if gone {
                    let (command, args) = start(speaks, program);
                    there["config"]["commandPath"] = json!(command);
                    there["config"]["commandArgs"] = json!(args);
                    changed = true;
                }
            }
            None => {}
        }
    }
    changed
}

/// While no service runs, which writes the same file. Settings that can't be read stay as they are.
pub fn add(home: &Path, known: &mut BTreeSet<String>) {
    let found: Vec<_> = ADDED
        .into_iter()
        .filter_map(|speaks| Some((speaks.provider, locate(speaks.provider)?)))
        .collect();
    let folder = home.join("userdata");
    let path = folder.join("settings.json");
    let mut settings = match fs::read(&path).map(|bytes| serde_json::from_slice(&bytes)) {
        Ok(Ok(Value::Object(settings))) => settings,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
        _ => return,
    };
    let mut now = known.clone();
    if add_to(&mut settings, &mut now, &found) {
        let new = folder.join("settings.json.nagi");
        let written = fs::create_dir_all(&folder)
            .and_then(|()| fs::write(&new, Value::Object(settings).to_string()))
            .and_then(|()| fs::rename(&new, &path));
        if written.is_err() {
            return;
        }
    }
    *known = now;
}

/// What Build calls an assistant of Nagi's. The same list is in `src/features/handoff/service.ts`.
pub fn agent_named(provider: &str) -> &str {
    match provider {
        "claude" => "claudeAgent",
        other => other,
    }
}

fn name_of(agent: &str) -> &str {
    match agent {
        "claudeAgent" => "Claude Code",
        "codex" => "Codex",
        "antigravity" | "gemini" => "Gemini",
        "grok" => "Grok",
        "kimi" => "Kimi Code",
        other => other,
    }
}

/// Why the one that was asked for did not take the message. Never another one in its place.
pub fn not_ready(answer: &Value) -> Option<AppError> {
    if answer["problem"] != "not-ready" {
        return None;
    }
    let name = name_of(answer["asked"].as_str().unwrap_or("That assistant"));
    Some(AppError::AssistantNotReady(match answer["why"].as_str() {
        Some("sign-in") => format!("{name} has to sign in once for Build."),
        Some("off") => format!("{name} is turned off in Build."),
        Some("missing") => {
            format!("{name} isn't set up in Build. Set it up there, or choose another assistant.")
        }
        _ => format!("{name} doesn't answer in Build. Try again, or choose another assistant."),
    }))
}

/// The page of Build's settings where an assistant is set up and signed in to.
pub fn settings_of(provider: &str) -> Result<String> {
    let name = agent_named(provider);
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::Invalid("There is no such assistant.".into()));
    }
    Ok(format!("/settings/providers?instanceId={name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_what_is_here_once_and_never_again_after_it_was_removed() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("grok.exe");
        fs::write(&program, "").unwrap();
        for name in ["agy.exe", "kimi.exe"] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        let found = [
            (Provider::Gemini, dir.path().join("agy.exe")),
            (Provider::Kimi, dir.path().join("kimi.exe")),
            (Provider::Grok, program.clone()),
        ];
        let (mut settings, mut known) = (Map::new(), BTreeSet::new());
        settings.insert("kept".into(), json!(1));
        assert!(add_to(&mut settings, &mut known, &found));
        assert_eq!(settings["kept"], 1);
        let all = &settings["providerInstances"];
        assert_eq!(
            all["gemini"]["config"]["commandArgs"],
            json!(["acp", "--stdio"])
        );
        assert_eq!(all["kimi"]["displayName"], "Kimi Code");
        assert_eq!(all["grok"]["config"]["commandPath"], json!(program));
        assert!(!add_to(&mut settings, &mut known, &found));
        settings["providerInstances"] = json!({});
        assert!(!add_to(&mut settings, &mut known, &found), "stays removed");
        assert_eq!(settings["providerInstances"], json!({}));
    }

    #[test]
    fn gemini_needs_no_second_sign_in_any_more() {
        let found = [(Provider::Gemini, PathBuf::from("agy.exe"))];
        let with = |there: Value| {
            let mut settings = Map::new();
            settings.insert("providerInstances".into(), there);
            let mut known = BTreeSet::from([EARLIER.to_owned()]);
            let changed = add_to(&mut settings, &mut known, &found);
            (changed, settings["providerInstances"].clone())
        };
        let (changed, now) = with(json!({ "antigravity": earlier() }));
        assert!(changed && now.get(EARLIER).is_none() && now["gemini"].is_object());
        assert_eq!(with(json!({})), (false, json!({})), "stays removed");
        let mut own = earlier();
        own["enabled"] = json!(false);
        let own = json!({ "antigravity": own });
        assert_eq!(with(own.clone()), (false, own), "the person's own");
    }

    #[test]
    fn follows_a_program_that_moved_and_leaves_the_persons_own_alone() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("grok.exe");
        fs::write(&program, "").unwrap();
        let found = [(Provider::Grok, program.clone())];
        let mut known = BTreeSet::from(["grok".to_owned()]);
        let gone = json!({ "providerInstances": { "grok": { "driver": "acpRegistry", "config": { "agentId": "grok", "commandPath": "C:/gone/grok.exe", "commandArgs": ["agent", "stdio"] } } } });
        let mut settings = gone.as_object().unwrap().clone();
        assert!(add_to(&mut settings, &mut known, &found));
        assert_eq!(
            settings["providerInstances"]["grok"]["config"]["commandPath"],
            json!(program)
        );
        let mut nobody = BTreeSet::new();
        let mut settings = gone.as_object().unwrap().clone();
        assert!(!add_to(&mut settings, &mut nobody, &found), "not Nagi's");
        let own = json!({ "providerInstances": { "grok": { "driver": "acpRegistry" } } });
        let mut settings = own.as_object().unwrap().clone();
        assert!(!add_to(&mut settings, &mut known, &found));
        assert_eq!(settings, *own.as_object().unwrap());
    }

    #[test]
    fn starts_a_batch_file_through_windows_and_finds_it_again() {
        let grok = speaks(Provider::Grok).unwrap();
        let (command, args) = start(grok, Path::new(r"C:\npm files\grok.cmd"));
        assert!(command.ends_with("cmd.exe"));
        assert_eq!(args[2..], [r"C:\npm files\grok.cmd", "agent", "stdio"]);
        let of = |command: &str, args: &[String]| json!({ "driver": "acpRegistry", "config": { "agentId": "grok", "commandPath": command, "commandArgs": args } });
        let ours = of(&command, &args);
        assert_eq!(program_in(grok, &ours), Some(r"C:\npm files\grok.cmd"));
        assert_eq!(program_in(grok, &of("x", &["acp".into()])), None);
    }

    #[test]
    fn says_what_is_in_the_way_and_where_to_go() {
        let said = |asked: &str, why: &str| {
            let answer = json!({ "problem": "not-ready", "asked": asked, "why": why });
            not_ready(&answer).unwrap().to_string()
        };
        assert_eq!(
            said("gemini", "sign-in"),
            "Gemini has to sign in once for Build."
        );
        assert!(said("grok", "missing").starts_with("Grok isn't set up"));
        assert!(not_ready(&json!({ "threadId": "a" })).is_none());
        assert_eq!(
            settings_of("gemini").unwrap(),
            "/settings/providers?instanceId=gemini"
        );
        assert!(settings_of("x&y=/../").is_err());
    }
}
