//! Tool servers the person added for Nagi's builds. They work in the project folder or a
//! worktree, never in Nagi's copy and never for a question. What their variables and headers
//! hold is sealed for this Windows account, goes to an agent through its input alone, and is
//! never told to the interface. The set-up of the agents themselves stays as it is.
use super::{
    find_program, handshake,
    runs::{BuildRequest, Core},
    timeline,
};
use crate::{
    calendar::{seal, unseal},
    error::{AppError, Result},
    files::{project_root, require_trusted},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, HashMap},
    hash::{DefaultHasher, Hash, Hasher},
    path::PathBuf,
};
use tauri::State;

const MOST: usize = 40;
const MOST_VALUES: usize = 40;
const LONGEST: usize = 8 * 1024;

/// What the person sees of one. Of its values only the names.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolServer {
    pub id: String,
    pub name: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub names: Vec<String>,
    /// Whether projects have it that say nothing else.
    pub everywhere: bool,
    /// The projects that say something else.
    pub projects: HashMap<String, bool>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ToolPlan {
    /// None makes a new one.
    pub id: Option<String>,
    pub name: String,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub url: Option<String>,
    #[serde(default)]
    pub values: Vec<Named>,
    /// Only this project has it at first. None gives it to all.
    pub only_in: Option<String>,
}

/// A variable of a command, or a header of an address. Without a value the old one stays.
#[derive(Deserialize, Clone)]
pub struct Named {
    pub name: String,
    pub value: Option<String>,
}

type Values = BTreeMap<String, String>;

/// One that can be started, with everything it needs.
#[derive(Clone, Hash)]
pub(super) struct Ready {
    pub name: String,
    pub start: Start,
    pub values: Values,
}
#[derive(Clone, Hash)]
pub(super) enum Start {
    Command(PathBuf, Vec<String>),
    Address(String),
}

fn invalid(why: &str) -> AppError {
    AppError::Invalid(why.into())
}
fn missing() -> AppError {
    AppError::NotFound("That tool server is no longer there.".into())
}

/* What may be kept ----------------------------------------------------------- */

fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 40
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

/// Keys must not cross the network in the open.
pub(super) fn address(text: &str) -> Result<url::Url> {
    let url = url::Url::parse(text.trim())
        .map_err(|_| invalid("That is not an address. It starts with https://."))?;
    let host = url.host_str().unwrap_or_default();
    let here = ["localhost", "127.0.0.1", "[::1]"].contains(&host);
    if host.is_empty() || !(url.scheme() == "https" || url.scheme() == "http" && here) {
        return Err(invalid(
            "Use an address that starts with https://. Only a server on this computer may use http://.",
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid(
            "Leave the name and password out of the address, and add a header instead.",
        ));
    }
    Ok(url)
}

fn check(plan: &ToolPlan) -> Result<()> {
    if !plain_name(&plan.name) {
        return Err(invalid(
            "Give it a short name of letters, digits, “-” and “_”.",
        ));
    }
    // The bridge between Nagi and an agent has this name.
    if plan.name.eq_ignore_ascii_case("nagi") {
        return Err(invalid("Nagi uses that name itself. Choose another."));
    }
    let long = |s: &String| s.len() > LONGEST || s.contains('\0');
    match (&plan.command, &plan.url) {
        (Some(command), None) if !command.trim().is_empty() => {
            if long(command) || plan.args.len() > 100 || plan.args.iter().any(long) {
                return Err(invalid("That command is too long."));
            }
        }
        (None, Some(url)) => drop(address(url)?),
        _ => return Err(invalid("Write a command or an address.")),
    }
    if plan.values.len() > MOST_VALUES {
        return Err(invalid("That is more values than Nagi can keep."));
    }
    for value in &plan.values {
        let letters =
            |b: u8| b.is_ascii_alphanumeric() || b == b'_' || (plan.url.is_some() && b == b'-');
        let named = !value.name.is_empty() && value.name.len() <= 200;
        if !named || !value.name.bytes().all(letters) {
            return Err(AppError::Invalid(format!(
                "“{}” can't be the name of a value. Use letters, digits and “_”.",
                value.name
            )));
        }
        if value
            .value
            .as_ref()
            .is_some_and(|v| long(v) || (plan.url.is_some() && v.chars().any(char::is_control)))
        {
            return Err(AppError::Invalid(format!(
                "The value of {} can't be used as it is.",
                value.name
            )));
        }
    }
    Ok(())
}

/* Keeping ------------------------------------------------------------------ */

const COLUMNS: &str = "SELECT id,name,command,args,url,names,everywhere,sealed FROM tool_servers";

type Kept = (ToolServer, Option<Vec<u8>>);
fn kept(row: &Row) -> rusqlite::Result<Kept> {
    let list = |at: usize| -> rusqlite::Result<Vec<String>> {
        Ok(serde_json::from_str(&row.get::<_, String>(at)?).unwrap_or_default())
    };
    let server = ToolServer {
        id: row.get(0)?,
        name: row.get(1)?,
        command: row.get(2)?,
        args: list(3)?,
        url: row.get(4)?,
        names: list(5)?,
        everywhere: row.get(6)?,
        projects: HashMap::new(),
    };
    Ok((server, row.get(7)?))
}

fn all(store: &Store) -> Result<Vec<Kept>> {
    let db = store.conn();
    let mut found = db
        .prepare(&format!("{COLUMNS} ORDER BY name COLLATE NOCASE"))?
        .query_map([], kept)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut said = db.prepare("SELECT server_id,workspace_id,used FROM tool_server_projects")?;
    let rows = said.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get(1)?, r.get::<_, bool>(2)?))
    })?;
    for row in rows {
        let (id, project, used) = row?;
        if let Some((server, _)) = found.iter_mut().find(|(s, _)| s.id == id) {
            server.projects.insert(project, used);
        }
    }
    Ok(found)
}

fn one(store: &Store, id: &str) -> Result<Kept> {
    let found = all(store)?.into_iter().find(|(s, _)| s.id == id);
    found.ok_or_else(missing)
}

fn open(sealed: Option<&[u8]>) -> Result<Values> {
    let Some(bytes) = sealed else {
        return Ok(Values::new());
    };
    let text = unseal(bytes)
        .map_err(|_| invalid("Its values can't be read on this account. Enter them again."))?;
    Ok(serde_json::from_slice(&text)?)
}

pub(super) fn save(store: &Store, mut plan: ToolPlan) -> Result<ToolServer> {
    plan.name = plan.name.trim().into();
    check(&plan)?;
    let before = plan.id.as_ref().map(|id| one(store, id)).transpose()?;
    let others = all(store)?;
    let mut others = others
        .iter()
        .map(|(s, _)| s)
        .filter(|s| plan.id.as_ref() != Some(&s.id));
    if others.clone().count() >= MOST {
        return Err(invalid("That is more tool servers than Nagi can keep."));
    }
    if others.any(|s| s.name.eq_ignore_ascii_case(&plan.name)) {
        return Err(invalid("You already have a tool server with that name."));
    }
    let same_place = before.as_ref().is_some_and(|(s, _)| {
        s.url.is_some() == plan.url.is_some()
            && s.url
                .as_deref()
                .and_then(|u| address(u).ok())
                .map(|u| u.origin())
                == plan
                    .url
                    .as_deref()
                    .and_then(|u| address(u).ok())
                    .map(|u| u.origin())
    });
    let needs_old = plan.values.iter().any(|v| v.value.is_none());
    let old = match &before {
        // A key that was given for one place does not go to another by itself.
        Some((_, sealed)) if needs_old && same_place => open(sealed.as_deref())?,
        _ => Values::new(),
    };
    let mut values = Values::new();
    for Named { name, value } in &plan.values {
        let value = value.as_ref().or_else(|| old.get(name)).ok_or_else(|| {
            AppError::Invalid(format!(
                "Enter the value of {name}. Nagi doesn't have it yet."
            ))
        })?;
        values.insert(name.clone(), value.clone());
    }
    let sealed = (!values.is_empty())
        .then(|| seal(&serde_json::to_vec(&values)?))
        .transpose()?;
    let names = json!(values.keys().collect::<Vec<_>>()).to_string();
    let (args, id) = (
        json!(plan.args).to_string(),
        plan.id.clone().unwrap_or_else(new_id),
    );
    let command = plan.command.as_deref().map(str::trim);
    let url = plan.url.as_deref().map(str::trim);
    if before.is_some() {
        store.conn().execute(
            "UPDATE tool_servers SET name=?2,command=?3,args=?4,url=?5,names=?6,sealed=?7 WHERE id=?1",
            params![id, plan.name, command, args, url, names, sealed],
        )?;
    } else {
        let mut db = store.conn();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO tool_servers(id,name,command,args,url,names,sealed,everywhere,created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                id,
                plan.name,
                command,
                args,
                url,
                names,
                sealed,
                plan.only_in.is_none(),
                now_ms()
            ],
        )?;
        if let Some(project) = &plan.only_in {
            tx.execute(
                "INSERT INTO tool_server_projects(server_id,workspace_id,used) VALUES(?1,?2,1)",
                params![id, project],
            )?;
        }
        tx.commit()?;
    }
    Ok(one(store, &id)?.0)
}

pub(super) fn turn_on(
    store: &Store,
    id: &str,
    project: Option<&str>,
    on: bool,
) -> Result<ToolServer> {
    let (server, _) = one(store, id)?;
    match project {
        None => {
            store.conn().execute(
                "UPDATE tool_servers SET everywhere=?2 WHERE id=?1",
                params![id, on],
            )?;
        }
        // Saying the same as everywhere else needs no words of its own.
        Some(project) if on == server.everywhere => {
            store.conn().execute(
                "DELETE FROM tool_server_projects WHERE server_id=?1 AND workspace_id=?2",
                params![id, project],
            )?;
        }
        Some(project) => {
            store.conn().execute(
                "INSERT INTO tool_server_projects(server_id,workspace_id,used) VALUES(?1,?2,?3)
                 ON CONFLICT(server_id,workspace_id) DO UPDATE SET used=excluded.used",
                params![id, project, on],
            )?;
        }
    }
    Ok(one(store, id)?.0)
}

/* Handing them to a build ---------------------------------------------------- */

fn ready((server, sealed): &Kept) -> std::result::Result<Ready, String> {
    let start = match (&server.command, &server.url) {
        (Some(command), _) => {
            let program = PathBuf::from(command);
            // A name is looked up as in a terminal, but never in the project's own folder.
            let found = if program.is_absolute() {
                Some(program).filter(|p| p.is_file())
            } else if command.contains(['/', '\\']) {
                None
            } else {
                find_program(command, std::env::var_os("PATH"))
            };
            let found = found.ok_or_else(|| {
                format!("Nagi can't find “{command}”. Check that it is installed, or give its whole path.")
            })?;
            Start::Command(found, server.args.clone())
        }
        (None, Some(url)) => Start::Address(address(url).map_err(|e| e.to_string())?.into()),
        _ => return Err("It has no command and no address.".into()),
    };
    Ok(Ready {
        name: server.name.clone(),
        start,
        values: open(sealed.as_deref()).map_err(|e| e.to_string())?,
    })
}

/// The tool servers of one build, and those that can't take part, with the reason.
#[derive(Default)]
pub(super) struct Tools {
    pub ready: Vec<Ready>,
    pub left_out: Vec<(String, String)>,
}

impl Tools {
    /// Those of the project. A helper works in a copy, which gets none.
    pub fn of(store: &Store, req: &BuildRequest) -> Result<Self> {
        let mut tools = Self::default();
        if req.place.parent_thread_id.is_some() {
            return Ok(tools);
        }
        let project = &req.place.workspace_id;
        let on = |s: &ToolServer| *s.projects.get(project).unwrap_or(&s.everywhere);
        for one in all(store)?.iter().filter(|(s, _)| on(s)) {
            match ready(one) {
                Ok(server) => tools.ready.push(server),
                Err(why) => tools.left_out.push((one.0.name.clone(), why)),
            }
        }
        Ok(tools)
    }

    /// Tells one set-up from another, so that a resting agent with an old one is not used.
    pub fn mark(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        self.ready.hash(&mut hasher);
        hasher.finish()
    }

    pub fn tell_left_out(&self, core: &Core, id: &str) {
        for (name, why) in &self.left_out {
            tell_trouble(core, id, name, why);
        }
    }

    /// As Claude Code takes them.
    pub fn for_claude(&self) -> Value {
        let one = |s: &Ready| match &s.start {
            Start::Command(program, args) => {
                json!({"type":"stdio","command":program,"args":args,"env":s.values})
            }
            Start::Address(url) => json!({"type":"http","url":url,"headers":s.values}),
        };
        by_name(self.ready.iter().map(|s| (s.name.clone(), one(s))))
    }

    /// As Codex takes them. By itself it would let some tools through without a question.
    pub fn for_codex(&self) -> Value {
        let one = |s: &Ready| {
            let mut server = match &s.start {
                Start::Command(program, args) => {
                    json!({"command":program,"args":args,"env":s.values})
                }
                Start::Address(url) => json!({"url":url,"http_headers":s.values}),
            };
            server["default_tools_approval_mode"] = json!("prompt");
            server
        };
        by_name(self.ready.iter().map(|s| (codex_name(&s.name), one(s))))
    }

    /// As agents that speak the Agent Client Protocol take them. `web` says whether this one
    /// can use an address.
    pub fn for_acp(&self, web: bool) -> Value {
        let pairs = |values: &Values| -> Vec<Value> {
            let pairs = values.iter();
            pairs.map(|(n, v)| json!({"name":n,"value":v})).collect()
        };
        let one = |s: &Ready| match &s.start {
            Start::Command(program, args) => {
                Some(json!({"name":s.name,"command":program,"args":args,"env":pairs(&s.values)}))
            }
            Start::Address(url) => web
                .then(|| json!({"type":"http","name":s.name,"url":url,"headers":pairs(&s.values)})),
        };
        self.ready.iter().filter_map(one).collect()
    }
}

fn by_name(servers: impl Iterator<Item = (String, Value)>) -> Value {
    Value::Object(servers.collect::<Map<_, _>>())
}

/// Codex mixes what it is given with the person's own set-up. A name of its own keeps a server
/// there from being changed by one here.
fn codex_name(name: &str) -> String {
    format!("{name}{OURS}")
}
const OURS: &str = "_nagi";
/// The name the person gave it, if it is one of Nagi's.
pub(super) fn own_name(codex: &str) -> Option<&str> {
    codex.strip_suffix(OURS)
}

/// A tool server that did not start is a step that failed. The build goes on without it.
pub(super) fn tell_trouble(core: &Core, id: &str, name: &str, why: &str) {
    let mut steps = timeline::Timeline::default();
    let key = format!("tools-{}", new_id());
    steps.start(core, id, &key, "Tool server", name, &Value::Null);
    steps.output(core, id, &key, why);
    steps.end(core, id, &key, true, None);
}

/* Commands ------------------------------------------------------------------- */

#[tauri::command(async)]
pub fn tools_list(store: State<'_, Store>) -> Result<Vec<ToolServer>> {
    Ok(all(&store)?.into_iter().map(|(s, _)| s).collect())
}

#[tauri::command(async)]
pub fn tools_save(store: State<'_, Store>, plan: ToolPlan) -> Result<ToolServer> {
    save(&store, plan)
}

/// Switches it on or off in one project, or without one everywhere.
#[tauri::command(async)]
pub fn tools_use(
    store: State<'_, Store>,
    id: String,
    workspace_id: Option<String>,
    on: bool,
) -> Result<ToolServer> {
    turn_on(&store, &id, workspace_id.as_deref(), on)
}

#[tauri::command(async)]
pub fn tools_remove(store: State<'_, Store>, id: String) -> Result<()> {
    store
        .conn()
        .execute("DELETE FROM tool_servers WHERE id=?1", [id])?;
    Ok(())
}

/// Starts it as a build would, and asks what it can do.
#[tauri::command]
pub async fn tools_test(
    store: State<'_, Store>,
    id: String,
    workspace_id: Option<String>,
) -> Result<Vec<String>> {
    let server = ready(&one(&store, &id)?).map_err(AppError::Unavailable)?;
    let root = workspace_id
        .filter(|id| require_trusted(&store, id).is_ok())
        .and_then(|id| project_root(&store, &id).ok());
    let folder = root.unwrap_or_else(|| store.1.clone());
    handshake::tools_of(server, folder).await
}
