//! What the installed agents already have in the person's own set-up: tool servers, skills and
//! commands. Nagi only looks, and never writes there. Of a server it tells the name and the
//! program or the host. Its arguments and variables can hold keys, so they are left out.
use super::{
    installed,
    limits::{ask_program, claude_answer, codex_hello, in_empty_folder},
    probe,
    protocol::{clip, Provider},
};
use crate::{
    error::Result,
    files::{plain, project_root, require_trusted},
    store::{now_ms, Store},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::State;

const FRESH: i64 = 5 * 60_000;
const PATIENCE: Duration = Duration::from_secs(20);
const MOST: usize = 400;
const MAX_FILE: u64 = 16 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FoundServer {
    name: String,
    /// The program's name, or the host of an address.
    runs: String,
    /// Where the person set it up.
    source: &'static str,
    on: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    note: String,
    source: &'static str,
}

/// One of the agent's own, typed with "/".
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OwnCommand {
    name: String,
    note: String,
    /// What can follow it.
    takes: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    provider: &'static str,
    servers: Vec<FoundServer>,
    pub skills: Vec<Skill>,
    commands: Vec<OwnCommand>,
    /// Whether it tells its skills at all.
    tells_skills: bool,
    /// What Nagi could not find out.
    problem: Option<String>,
    read_at: i64,
}

/* Tool servers --------------------------------------------------------------- */

const YOURS: &str = "Your own set-up";
const PROJECT: &str = "This project";

/// A server as nearly every program writes it down.
fn server(name: &str, said: &Value, source: &'static str, on: bool) -> FoundServer {
    let address = ["url", "serverUrl", "httpUrl"].map(|k| said[k].as_str());
    let host = address.into_iter().flatten().next().map(|u| {
        let url = url::Url::parse(u).ok();
        url.and_then(|u| u.host_str().map(String::from))
            .unwrap_or_default()
    });
    let program = said["command"].as_str().unwrap_or_default();
    let program = program.rsplit(['/', '\\']).next().unwrap_or_default();
    let program = program
        .get(..program.len().saturating_sub(4))
        .filter(|_| program.to_lowercase().ends_with(".exe"))
        .unwrap_or(program);
    FoundServer {
        name: clip(name),
        runs: clip(&host.unwrap_or_else(|| program.to_string())),
        source,
        on: on && said["disabled"] != true && said["enabled"] != false,
    }
}

fn servers(said: &Value, source: &'static str, on: impl Fn(&str) -> bool) -> Vec<FoundServer> {
    let list = said["mcpServers"].as_object().into_iter().flatten();
    list.take(MOST)
        .map(|(name, s)| server(name, s, source, on(name)))
        .collect()
}

fn json_file(path: &Path) -> Value {
    let small = std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE);
    let text = small.then(|| std::fs::read_to_string(path).ok()).flatten();
    text.and_then(|t| serde_json::from_str(t.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default()
}

pub(super) fn home() -> Option<PathBuf> {
    let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn claude_servers(config: &Value, project: Option<&Path>) -> Vec<FoundServer> {
    let mut found = servers(config, YOURS, |_| true);
    let Some(root) = project else {
        return found;
    };
    let same = |a: &str| a.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let here = same(&plain(root).to_string_lossy());
    let own = config["projects"].as_object().into_iter().flatten();
    let own = own.into_iter().find(|(path, _)| same(path) == here);
    let own = own.map(|(_, p)| p).unwrap_or(&Value::Null);
    found.extend(servers(own, PROJECT, |_| true));
    // The project's own file counts once the person agreed to it in Claude Code.
    let names = |list: &Value, name: &str| {
        let mut all = list.as_array().into_iter().flatten();
        all.any(|n| n == name)
    };
    let shared = json_file(&root.join(".mcp.json"));
    found.extend(servers(&shared, PROJECT, |name| {
        names(&own["enabledMcpjsonServers"], name) && !names(&own["disabledMcpjsonServers"], name)
    }));
    found
}

/// Codex and Grok print a list of them.
fn listed(said: &Value) -> Vec<FoundServer> {
    let list = said.as_array().into_iter().flatten().take(MOST);
    list.filter_map(|s| {
        let how = if s["transport"].is_object() {
            &s["transport"]
        } else {
            s
        };
        let source = match s["scope"].as_str() {
            Some("project" | "local") => PROJECT,
            _ => YOURS,
        };
        Some(server(
            s["name"].as_str()?,
            how,
            source,
            s["enabled"] != false,
        ))
    })
    .collect()
}

/* Skills and commands -------------------------------------------------------- */

/// Those of Claude Code's own commands that do something in a build of Nagi. The rest changes
/// settings of a terminal, or what Nagi has its own place for.
const OWN: [&str; 6] = [
    "compact",
    "init",
    "code-review",
    "security-review",
    "simplify",
    "verify",
];

fn word(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_:.".contains(&b))
}

fn claude_skills(said: &Value) -> (Vec<Skill>, Vec<OwnCommand>) {
    let (mut skills, mut commands) = (Vec::new(), Vec::new());
    for c in said["commands"].as_array().into_iter().flatten().take(MOST) {
        let text = |key: &str| clip(c[key].as_str().unwrap_or_default());
        let name = text("name");
        if !word(&name) {
            continue;
        }
        if c["builtin"] == true {
            if OWN.contains(&name.as_str()) {
                commands.push(OwnCommand {
                    name,
                    note: text("description"),
                    takes: text("argumentHint"),
                });
            }
            continue;
        }
        let source = match c["source"].as_str() {
            Some("project" | "local") => PROJECT,
            Some("synced") => "Your Claude account",
            Some("plugin") => "A plugin",
            _ => YOURS,
        };
        skills.push(Skill {
            name,
            note: text("description"),
            source,
        });
    }
    (skills, commands)
}

fn codex_skills(said: &Value) -> Vec<Skill> {
    let folders = said["data"].as_array().into_iter().flatten();
    let all = folders.flat_map(|f| f["skills"].as_array().into_iter().flatten());
    let mut skills: Vec<Skill> = Vec::new();
    for s in all.filter(|s| s["enabled"] != false).take(MOST) {
        let name = s["name"].as_str().unwrap_or_default();
        if !word(name) || skills.iter().any(|k| k.name == name) {
            continue;
        }
        let short = s["interface"]["shortDescription"].as_str();
        skills.push(Skill {
            name: name.into(),
            note: clip(short.or(s["description"].as_str()).unwrap_or_default()),
            source: match s["scope"].as_str() {
                Some("repo" | "project") => PROJECT,
                Some("system" | "admin") => "Comes with Codex",
                _ => YOURS,
            },
        });
    }
    skills
}

/* Looking ------------------------------------------------------------------ */

type Key = (&'static str, Option<PathBuf>);
static KNOWN: LazyLock<Mutex<HashMap<Key, Found>>> = LazyLock::new(Mutex::default);

/// `project` is the folder of a project the person trusts.
fn look(provider: Provider, program: &Path, folder: &Path, project: Option<&Path>) -> Found {
    let name = provider.name();
    let mut found = Found {
        provider: provider.id(),
        read_at: now_ms(),
        ..Found::default()
    };
    let list = |args: &[&str]| -> Option<Value> {
        let said = probe(program, args, PATIENCE).ok()?;
        serde_json::from_str(&said).ok()
    };
    let quiet_one = || {
        Some(format!(
            "{name} did not tell Nagi about its set-up. Try again."
        ))
    };
    match provider {
        Provider::Claude => {
            let config = std::env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .or_else(home)
                .map(|at| json_file(&at.join(".claude.json")));
            found.servers = claude_servers(&config.unwrap_or_default(), project);
            found.tells_skills = true;
            let request = json!({"type":"control_request","request_id":"hello","request":{"subtype":"initialize"}});
            // The hooks of the person and the project are for their own sessions.
            let more = ["--settings", r#"{"disableAllHooks":true}"#];
            let said = ask_program(provider, program, folder, &more, &[request], |f| {
                claude_answer(f, "hello")
            });
            match said {
                Some(said) => (found.skills, found.commands) = claude_skills(&said),
                None => found.problem = quiet_one(),
            }
        }
        Provider::Codex => {
            found.tells_skills = true;
            let [hello, ready] = codex_hello();
            let request = json!({"id":2,"method":"skills/list","params":{"cwds":[plain(folder)]}});
            let (servers, said) = std::thread::scope(|s| {
                let servers = s.spawn(|| list(&["mcp", "list", "--json"]));
                let said = ask_program(
                    provider,
                    program,
                    folder,
                    &[],
                    &[hello, ready, request],
                    |f| (f["id"] == 2 && f["method"].is_null()).then(|| f["result"].clone()),
                );
                (servers.join().ok().flatten(), said)
            });
            if servers.is_none() || said.is_none() {
                found.problem = quiet_one();
            }
            found.servers = listed(&servers.unwrap_or_default());
            found.skills = codex_skills(&said.unwrap_or_default());
        }
        Provider::Grok => match list(&["mcp", "list", "--json"]) {
            Some(said) => found.servers = listed(&said),
            None => found.problem = quiet_one(),
        },
        Provider::Gemini => {
            let file = home().map(|h| json_file(&h.join(".gemini/config/mcp_config.json")));
            found.servers = servers(&file.unwrap_or_default(), YOURS, |_| true);
        }
        Provider::Kimi => {
            found.problem = Some(format!(
                "{name} doesn't tell other programs about its set-up."
            ));
        }
    }
    found
}

fn found(store: &Store, id: &str, workspace: Option<&str>, again: bool) -> Result<Found> {
    let (provider, program) = installed(id)?;
    // What a project brings along is looked at only once the person trusts it.
    let project = workspace
        .filter(|w| require_trusted(store, w).is_ok())
        .and_then(|w| project_root(store, w).ok());
    in_folder(store, provider, &program, project, again)
}

fn in_folder(
    store: &Store,
    provider: Provider,
    program: &Path,
    project: Option<PathBuf>,
    again: bool,
) -> Result<Found> {
    let key = (provider.id(), project);
    let known = || KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    let old = known().get(&key).cloned();
    if let Some(old) = old.filter(|f| !again && now_ms() - f.read_at < FRESH) {
        return Ok(old);
    }
    let found = match &key.1 {
        Some(root) => look(provider, program, root, Some(root)),
        None => in_empty_folder(store, |at| look(provider, program, at, None))?,
    };
    // A failed look is no news, so the next one tries again.
    if found.problem.is_none() {
        known().insert(key, found.clone());
    }
    Ok(found)
}

/// The skills a message to Claude Code names with "$". It has no sign of its own for them in the
/// middle of a text, so Nagi says which ones are meant.
pub(super) fn named_skills(
    store: &Store,
    program: &Path,
    folder: &Path,
    text: &str,
) -> Vec<String> {
    let mut named: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || "()[]{}\"',;".contains(c))
        .filter_map(|w| w.strip_prefix('$'))
        .map(|w| w.trim_end_matches(['.', ':', '!', '?']))
        .filter(|w| word(w) && w.starts_with(|c: char| c.is_ascii_lowercase()))
        .collect();
    if named.is_empty() {
        return Vec::new();
    }
    let folder = Some(folder.to_path_buf());
    let Ok(found) = in_folder(store, Provider::Claude, program, folder, false) else {
        return Vec::new();
    };
    named.dedup();
    named.retain(|n| found.skills.iter().any(|s| s.name == *n));
    named.into_iter().map(Into::into).collect()
}

/// What one installed agent has, or all of them. In a project it includes what is there.
#[tauri::command(async)]
pub fn tools_found(
    store: State<'_, Store>,
    workspace_id: Option<String>,
    provider: Option<String>,
    again: bool,
) -> Vec<Found> {
    let (store, workspace) = (store.inner(), workspace_id.as_deref());
    std::thread::scope(|s| {
        let wanted = Provider::ALL
            .into_iter()
            .filter(|p| provider.as_deref().is_none_or(|id| id == p.id()));
        let asked: Vec<_> = wanted
            .map(|p| s.spawn(move || found(store, p.id(), workspace, again).ok()))
            .collect();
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
    fn servers_are_told_without_their_keys() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let shared = json!({"mcpServers":{"yes":{"command":"npx"},"no":{"command":"npx"}}});
        std::fs::write(root.join(".mcp.json"), shared.to_string()).unwrap();
        let here = root.to_string_lossy().replace('\\', "/");
        let config = json!({
            "mcpServers":{
                "tide":{"command":"C:\\Tools\\tide.exe","args":["--key","hidden"],"env":{"K":"hidden"}},
                "maps":{"type":"http","url":"https://maps.example.com/mcp?key=hidden","headers":{"A":"hidden"}}
            },
            "projects":{here:{"mcpServers":{"local":{"command":"node"}},"enabledMcpjsonServers":["yes"]}}
        });
        let found = claude_servers(&config, Some(root));
        assert!(!json!(found).to_string().contains("hidden"));
        let mut said: Vec<_> = found
            .iter()
            .map(|s| (&*s.name, &*s.runs, s.source, s.on))
            .collect();
        said.sort();
        assert_eq!(
            said,
            [
                ("local", "node", PROJECT, true),
                ("maps", "maps.example.com", YOURS, true),
                ("no", "npx", PROJECT, false),
                ("tide", "tide", YOURS, true),
                ("yes", "npx", PROJECT, true),
            ]
        );
        assert_eq!(claude_servers(&config, None).len(), 2);

        let codex = json!([{"name":"b","enabled":false,"transport":{"type":"stdio","command":"uvx","env":{"K":"hidden"}}}]);
        let grok = json!([{"name":"b","enabled":true,"scope":"project","command":"/usr/bin/uvx"}]);
        assert_eq!(
            listed(&codex)[0],
            server("b", &json!({"command":"uvx"}), YOURS, false)
        );
        assert_eq!(
            listed(&grok)[0],
            server("b", &json!({"command":"uvx"}), PROJECT, true)
        );
    }

    #[test]
    fn skills_and_commands_are_told_apart() {
        let said = json!({"commands":[
            {"name":"tides","description":"Reads tides","source":"user"},
            {"name":"two words","source":"user"},
            {"name":"compact","description":"Free up context","argumentHint":"<what to keep>","builtin":true},
            {"name":"color","builtin":true}
        ]});
        let (skills, commands) = claude_skills(&said);
        assert_eq!((skills.len(), commands.len()), (1, 1));
        assert_eq!((&*skills[0].name, skills[0].source), ("tides", YOURS));
        assert_eq!(commands[0].takes, "<what to keep>");

        let said = json!({"data":[{"skills":[
            {"name":"pdf","description":"Long","interface":{"shortDescription":"Short"},"scope":"system","enabled":true},
            {"name":"pdf","scope":"user"},{"name":"off","enabled":false}]}]});
        let skills = codex_skills(&said);
        assert_eq!((skills.len(), &*skills[0].note), (1, "Short"));
    }

    /// Looks at the agents that are really installed here. It calls no model.
    #[test]
    #[ignore = "needs installed assistants"]
    fn the_installed_programs_tell_what_they_have() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("nagi.db")).unwrap();
        for p in Provider::ALL {
            let Ok(found) = found(&store, p.id(), None, true) else {
                continue;
            };
            println!(
                "{}: {} servers, {} skills, {} commands, {:?}",
                p.id(),
                found.servers.len(),
                found.skills.len(),
                found.commands.len(),
                found.problem
            );
            assert!(found.problem.is_none());
        }
    }
}
