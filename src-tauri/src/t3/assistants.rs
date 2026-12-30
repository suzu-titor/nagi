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

const ADDED: [Provider; 2] = [Provider::Gemini, Provider::Grok];

const GROK: [&str; 2] = ["agent", "stdio"];

/// How Build starts Grok. It takes no batch file, which is what an install with npm leaves.
fn grok(program: &Path) -> (String, Vec<String>) {
    let path = program.to_string_lossy().into_owned();
    let batch = program
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    if !batch {
        return (path, GROK.map(Into::into).into());
    }
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let mut args = vec!["/d".into(), "/c".into(), path];
    args.extend(GROK.map(String::from));
    (format!(r"{system}\System32\cmd.exe"), args)
}

/// The program that such settings start, if they are as Nagi writes them.
fn grok_in(entry: &Value) -> Option<&str> {
    let config = &entry["config"];
    if entry["driver"] != "acpRegistry" || config["agentId"] != "grok" {
        return None;
    }
    let args = config["commandArgs"].as_array()?;
    let ours = args.len() >= 2 && args[args.len() - 2..] == GROK.map(Value::from);
    match (ours, args.len()) {
        (true, 2) => config["commandPath"].as_str(),
        (true, 5) if args[0] == "/d" && args[1] == "/c" => args[2].as_str(),
        _ => None,
    }
}

/// The name Build has for it, and what its settings say about it.
fn entry(provider: Provider, program: &Path) -> (&'static str, Value) {
    match provider {
        // Build signs in to it on its own and keeps that apart from the program's.
        Provider::Gemini => (
            "antigravity",
            json!({ "driver": "antigravity", "displayName": "Gemini", "enabled": true, "config": {} }),
        ),
        // The program speaks the open protocol, with the sign-in it has.
        _ => {
            let (command, args) = grok(program);
            let entry = json!({
                "driver": "acpRegistry", "displayName": "Grok", "enabled": true,
                "config": {
                    "source": "local", "agentId": "grok",
                    "registryIconUrl": "https://cdn.agentclientprotocol.com/registry/v1/latest/grok-build.svg",
                    "commandPath": command, "commandArgs": args,
                },
            });
            ("grok", entry)
        }
    }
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
    for (provider, program) in found {
        let (name, entry) = entry(*provider, program);
        match all.get_mut(name) {
            None if known.insert(name.into()) => {
                all.insert(name.into(), entry);
                changed = true;
            }
            // The person's own, from before Nagi looked.
            Some(_) if !known.contains(name) => {}
            // It has moved, as with an update.
            Some(there) => {
                let gone = grok_in(there).is_some_and(|at| !Path::new(at).exists());
                if gone {
                    let (command, args) = grok(program);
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
        .filter_map(|provider| Some((provider, locate(provider)?)))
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
        "gemini" => "antigravity",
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
        let found = [
            (Provider::Gemini, dir.path().join("agy.exe")),
            (Provider::Grok, program.clone()),
        ];
        let (mut settings, mut known) = (Map::new(), BTreeSet::new());
        settings.insert("kept".into(), json!(1));
        assert!(add_to(&mut settings, &mut known, &found));
        assert_eq!(settings["kept"], 1);
        let all = &settings["providerInstances"];
        assert_eq!(all["antigravity"]["driver"], "antigravity");
        assert_eq!(all["grok"]["config"]["commandPath"], json!(program));
        assert!(!add_to(&mut settings, &mut known, &found));
        settings["providerInstances"] = json!({});
        assert!(!add_to(&mut settings, &mut known, &found), "stays removed");
        assert_eq!(settings["providerInstances"], json!({}));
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
        let (command, args) = grok(Path::new(r"C:\npm files\grok.cmd"));
        assert!(command.ends_with("cmd.exe"));
        assert_eq!(args[2..], [r"C:\npm files\grok.cmd", "agent", "stdio"]);
        let of = |command: &str, args: &[String]| json!({ "driver": "acpRegistry", "config": { "agentId": "grok", "commandPath": command, "commandArgs": args } });
        let ours = of(&command, &args);
        assert_eq!(grok_in(&ours), Some(r"C:\npm files\grok.cmd"));
        assert_eq!(grok_in(&of("x", &["acp".into()])), None);
    }

    #[test]
    fn says_what_is_in_the_way_and_where_to_go() {
        let said = |asked: &str, why: &str| {
            let answer = json!({ "problem": "not-ready", "asked": asked, "why": why });
            not_ready(&answer).unwrap().to_string()
        };
        assert_eq!(
            said("antigravity", "sign-in"),
            "Gemini has to sign in once for Build."
        );
        assert!(said("grok", "missing").starts_with("Grok isn't set up"));
        assert!(not_ready(&json!({ "threadId": "a" })).is_none());
        assert_eq!(
            settings_of("gemini").unwrap(),
            "/settings/providers?instanceId=antigravity"
        );
        assert!(settings_of("x&y=/../").is_err());
    }
}
