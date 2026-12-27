//! Codex through its own app server, over stdin and stdout, for work in the project folder and
//! in worktrees. Codex signs in by itself. It never gets a token from Nagi, and Nagi reads none.
use super::{
    approval::{instead, Answer, Question},
    delegate, pages,
    protocol::{self, Item},
    quiet,
    runs::{BuildRequest, Core, Place},
    sending,
    session::{self, Format, Pipe, Session, Steering, Unconfirmed},
    timeline::{self, text, Timeline},
    Permission,
};
use crate::{
    error::{AppError, Result},
    files::plain,
    uploads::Kept,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::mpsc::Sender,
    time::Duration,
};

const HELLO: u64 = 1;
const OPEN: u64 = 2;
const TURN: u64 = 3;
const LIMITS: u64 = 4;
const OPEN_AFRESH: u64 = 5;

pub fn input(message: &str, pictures: &[&Kept]) -> Value {
    let mut input = vec![json!({"type":"text","text":message,"text_elements":[]})];
    let picture = |p: &&Kept| json!({"type":"localImage","path":plain(&p.path)});
    input.extend(pictures.iter().map(picture));
    json!(input)
}

/// It asks in every case, and Nagi decides what waits for the person. So that can change
/// while it works.
fn sandbox(permission: Permission) -> &'static str {
    match permission {
        Permission::All => "read-only",
        Permission::Edits => "workspace-write",
        Permission::Auto => "danger-full-access",
    }
}

fn fail(message: &str) -> AppError {
    let message = message.trim();
    AppError::Unavailable(if message.is_empty() {
        "Codex stopped before the turn finished.".into()
    } else {
        protocol::clip(message)
    })
}

fn next(pipe: &Pipe) -> Result<Value> {
    let line = pipe.next().map_err(|e| fail(&e))?;
    // A line that is no message, such as a warning, says nothing about the turn.
    Ok(serde_json::from_str(&line).unwrap_or_default())
}

fn initialize(pipe: &Pipe) -> Result<()> {
    let client = json!({"name":"nagi","title":"Nagi","version":env!("CARGO_PKG_VERSION")});
    let able = json!({"experimentalApi":true,"requestAttestation":false});
    let params = json!({"clientInfo":client,"capabilities":able});
    pipe.send(json!({"id":HELLO,"method":"initialize","params":params}))?;
    reply(pipe, HELLO)?;
    pipe.send(json!({"method":"initialized"}))
}

/// The answer to one of Nagi's own requests, before any turn.
fn reply(pipe: &Pipe, id: u64) -> Result<Value> {
    loop {
        let frame = next(pipe)?;
        if frame["method"].is_string() {
            if !frame["id"].is_null() {
                unsupported(pipe, &frame["id"])?
            }
        } else if frame["id"] == id {
            if frame["error"].is_object() {
                return Err(fail(text(&frame["error"]["message"])));
            }
            return Ok(frame["result"].clone());
        }
    }
}

fn unsupported(pipe: &Pipe, id: &Value) -> Result<()> {
    let error = json!({"code":-32601,"message":"Nagi does not do that."});
    pipe.send(json!({"id":id,"error":error}))
}

/* Questions ---------------------------------------------------------------- */

/// Changes as Nagi shows them: a path, where it moves to, and the diff.
fn changes(raw: &Value) -> Value {
    let rows = raw.as_array().into_iter().flatten().map(|c| {
        let kind = c["kind"]["type"].as_str().unwrap_or("update");
        json!({"path":c["path"],"to":c["kind"]["move_path"],"kind":kind,"diff":c["diff"]})
    });
    json!(rows.collect::<Vec<_>>())
}

/// What the person reads, or nothing if Nagi cannot put it to them.
fn question(method: &str, p: &Value, proposed: Option<&Value>) -> Option<Question> {
    let keep = |names: &[&str]| {
        let mut input = json!({});
        for name in names {
            if !p[*name].is_null() {
                input[*name] = p[*name].clone();
            }
        }
        input
    };
    let (name, input) = match method {
        "item/commandExecution/requestApproval" => {
            let name = match p["command"].as_str() {
                Some(command) if !command.is_empty() => "Bash",
                _ => "Network access",
            };
            (
                name,
                keep(&["command", "cwd", "reason", "networkApprovalContext"]),
            )
        }
        "item/fileChange/requestApproval" => {
            let mut input = keep(&["reason", "grantRoot"]);
            // Leave to write in a folder is more than leave for these changes.
            if let (Some(list), true) = (proposed, p["grantRoot"].is_null()) {
                input["changes"] = changes(list);
            }
            ("Edit", input)
        }
        "item/permissions/requestApproval" => {
            ("More permissions", keep(&["permissions", "cwd", "reason"]))
        }
        "mcpServer/elicitation/request" => {
            let asks = p["requestedSchema"]["required"].as_array();
            // Only a yes or no. Nagi has no form for anything else.
            if p["mode"] == "url" || asks.is_some_and(|a| !a.is_empty()) {
                return None;
            }
            ("Tool server", keep(&["serverName", "message"]))
        }
        _ => return None,
    };
    let name = name.into();
    Some(Question { name, input })
}

/// Waits for the person on a thread of its own, so the turn is read on meanwhile.
fn answer(core: &Core, run: &str, say: &Sender<String>, frame: &Value, proposed: Option<Value>) {
    let (method, p) = (text(&frame["method"]), &frame["params"]);
    let mut words = None;
    let result = if method == "item/tool/requestUserInput" {
        let chosen = core
            .store
            .with(|s| core.agents.choose(s, run, &p["questions"]));
        let mut answers = json!({});
        for (key, values) in chosen.iter().filter_map(Value::as_object).flatten() {
            answers[key] = json!({"answers":values});
        }
        json!({"answers":answers})
    } else {
        let allowed = question(method, p, proposed.as_ref()).is_some_and(|q| {
            match core.store.with(|s| core.agents.ask(s, run, q)) {
                Answer::Allow => true,
                Answer::Refuse(said) => {
                    words = said;
                    false
                }
                Answer::Updated(_) => false,
            }
        });
        match method {
            "item/permissions/requestApproval" => {
                let given = if allowed {
                    p["permissions"].clone()
                } else {
                    json!({})
                };
                json!({"permissions":given,"scope":"turn"})
            }
            "mcpServer/elicitation/request" => {
                let (action, content) = if allowed {
                    ("accept", json!({}))
                } else {
                    ("decline", Value::Null)
                };
                json!({"action":action,"content":content,"_meta":null})
            }
            _ => json!({"decision":if allowed {"accept"} else {"decline"}}),
        }
    };
    let _ = say.send(format!("{}\n", json!({"id":frame["id"],"result":result})));
    // A no has no room for words, so they follow as a message to the same turn.
    if let Some(words) = words {
        let params = json!({"threadId":p["threadId"],"expectedTurnId":p["turnId"],"input":input(&instead(&words),&[])});
        let steer = json!({"id":"instead","method":"turn/steer","params":params});
        let _ = say.send(format!("{steer}\n"));
    }
}

/// Does what it asks of its own page, on a thread of its own like every answer.
fn use_page(core: &Core, run: &str, place: &Place, say: &Sender<String>, frame: &Value) {
    let p = &frame["params"];
    let (result, good) = match pages::call(core, run, place, text(&p["tool"]), &p["arguments"]) {
        Ok(reply) => {
            let mut items = vec![json!({"type":"inputText","text":reply.text})];
            items.extend(reply.picture.map(|data| {
                json!({"type":"inputImage","imageUrl":format!("data:image/jpeg;base64,{data}")})
            }));
            (items, true)
        }
        Err(why) => (vec![json!({"type":"inputText","text":why})], false),
    };
    let result = json!({"contentItems":result,"success":good});
    let _ = say.send(format!("{}\n", json!({"id":frame["id"],"result":result})));
}

/// The tools for its own page, as Codex takes tools that its client has.
fn page_tools() -> Value {
    let tools = pages::list().into_iter().map(|mut tool| {
        tool["type"] = json!("function");
        tool
    });
    json!(tools.collect::<Vec<_>>())
}

/* One turn ------------------------------------------------------------------ */

/// Follows what happens in a turn, also in the agents that Codex starts by itself.
struct Turn<'a> {
    core: &'a Core,
    id: &'a str,
    place: &'a Place,
    folder: String,
    native: String,
    active: String,
    timeline: Timeline,
    streamed: HashSet<String>,
    /// Changes it is about to ask for. The request names only the step.
    proposals: HashMap<String, Value>,
    /// Its own agents, and the step that started each.
    children: HashMap<String, String>,
    speaking: String,
    limits: Value,
}

impl Turn<'_> {
    fn say(&mut self, key: &str, words: &str) -> Result<()> {
        if words.is_empty() {
            return Ok(());
        }
        let again = !self.speaking.is_empty() && self.speaking != key;
        let gap = if again { "\n\n" } else { "" };
        self.speaking = key.into();
        let text = format!("{gap}{words}");
        if !self.core.agents.push(self.id, Item::Text { text }) {
            return Err(fail(
                "This wrote more than Nagi can keep, so Nagi stopped it.",
            ));
        }
        Ok(())
    }

    fn ours(&self, p: &Value) -> bool {
        let thread = text(&p["threadId"]);
        if thread == self.native {
            // A message from before this turn may still have been on its way.
            let turn = p["turnId"].as_str().or(p["turn"]["id"].as_str());
            return turn.is_none_or(|t| t == self.active);
        }
        self.children.contains_key(thread)
    }

    fn step(&mut self, it: &Value, done: bool, parent: &Value) {
        let (core, id) = (self.core, self.id);
        let (key, kind) = (text(&it["id"]), text(&it["type"]));
        let tool;
        let (name, detail) = match kind {
            "commandExecution" => ("Bash", text(&it["command"]).to_string()),
            "fileChange" => ("Edit", text(&it["changes"][0]["path"]).to_string()),
            "webSearch" => ("WebSearch", text(&it["query"]).to_string()),
            "reasoning" => ("Thinking", "Thinking".into()),
            "collabAgentToolCall" => ("Agent", text(&it["prompt"]).to_string()),
            "mcpToolCall" => {
                tool = format!("mcp__{}__{}", text(&it["server"]), text(&it["tool"]));
                (&*tool, it["arguments"].to_string())
            }
            "dynamicToolCall" => {
                let tool = text(&it["tool"]);
                (tool, protocol::describe(tool, &it["arguments"]))
            }
            "imageView" => ("Read", text(&it["path"]).to_string()),
            other => (other, String::new()),
        };
        if kind == "reasoning" && !self.streamed.contains(key) {
            let empty = |v: &Value| v.as_array().is_none_or(Vec::is_empty);
            // Codex often keeps its thoughts to itself, and then there is nothing to show.
            if !done || (empty(&it["summary"]) && empty(&it["content"])) {
                return;
            }
        }
        self.speaking.clear();
        self.timeline.start(core, id, key, name, &detail, parent);
        if kind == "collabAgentToolCall" {
            for child in it["receiverThreadIds"].as_array().into_iter().flatten() {
                if self.children.len() < 200 {
                    let known = self.children.entry(text(child).into());
                    known.or_insert_with(|| key.into());
                }
            }
        }
        if kind == "fileChange" {
            self.timeline.files(key, &it["changes"]);
        }
        if !done {
            if kind == "fileChange" {
                self.proposals.insert(key.into(), it["changes"].clone());
            }
            return;
        }
        self.proposals.remove(key);
        if !self.streamed.remove(key) {
            let parts = |v: &Value| {
                let rows = v.as_array().into_iter().flatten();
                let rows = rows.filter_map(|r| r.as_str().or(r["text"].as_str()));
                rows.collect::<Vec<_>>().join("\n\n")
            };
            let output = match kind {
                "reasoning" => match parts(&it["summary"]) {
                    said if said.is_empty() => parts(&it["content"]),
                    said => said,
                },
                "mcpToolCall" => match it["error"]["message"].as_str() {
                    Some(error) => error.into(),
                    None => parts(&it["result"]["content"]),
                },
                _ => text(&it["aggregatedOutput"]).into(),
            };
            self.timeline.output(core, id, key, &output);
        }
        let failed = matches!(text(&it["status"]), "failed" | "declined");
        let code = it["exitCode"].as_i64();
        self.timeline.end(core, id, key, failed, code);
    }

    fn read(&mut self, method: &str, p: &Value) -> Result<()> {
        let (core, id) = (self.core, self.id);
        let key = text(&p["itemId"]);
        let child = self.children.get(text(&p["threadId"])).cloned();
        let lead = child.is_none();
        match method {
            "item/agentMessage/delta" if lead => {
                self.streamed.insert(key.into());
                self.say(key, text(&p["delta"]))?;
            }
            "item/commandExecution/outputDelta"
            | "item/reasoning/summaryTextDelta"
            | "item/reasoning/textDelta" => {
                if self.streamed.insert(key.into()) && method.starts_with("item/reasoning") {
                    self.speaking.clear();
                    let parent = json!(child);
                    let thinking = "Thinking";
                    self.timeline
                        .start(core, id, key, thinking, thinking, &parent);
                }
                self.timeline.output(core, id, key, text(&p["delta"]));
            }
            "item/fileChange/patchUpdated" => {
                self.timeline.files(key, &p["changes"]);
                self.proposals.insert(key.into(), p["changes"].clone());
            }
            "thread/tokenUsage/updated" if lead => {
                let usage = &p["tokenUsage"];
                let u = &usage["last"];
                let used = json!({"input":u["inputTokens"],"output":u["outputTokens"],"cached":u["cachedInputTokens"],
                    "context":u["totalTokens"],"contextLimit":usage["modelContextWindow"]});
                timeline::tokens(core, id, used);
            }
            "turn/plan/updated" if lead => {
                let state = |t: &Value| match text(&t["status"]) {
                    "completed" => "done",
                    "inProgress" => "doing",
                    _ => "open",
                };
                let rows = p["plan"].as_array().into_iter().flatten().take(100);
                let rows =
                    rows.map(|t| json!({"text":protocol::clip(text(&t["step"])),"state":state(t)}));
                let tasks = json!({"kind":"tasks","items":rows.collect::<Vec<_>>()});
                timeline::item(core, id, tasks);
            }
            "item/started" | "item/completed" => {
                let done = method == "item/completed";
                let it = &p["item"];
                match text(&it["type"]) {
                    "userMessage" | "hookPrompt" => {}
                    "agentMessage" => {
                        let key = text(&it["id"]);
                        if done && lead && !self.streamed.remove(key) {
                            self.say(key, text(&it["text"]))?;
                        }
                    }
                    "plan" if done && lead => {
                        let plan: String = text(&it["text"]).chars().take(64_000).collect();
                        timeline::item(core, id, json!({"kind":"plan","text":plan}));
                    }
                    "contextCompaction" if done && lead => timeline::item(
                        core,
                        id,
                        json!({"kind":"compacted","before":null,"after":null}),
                    ),
                    "plan" | "contextCompaction" => {}
                    _ => self.step(it, done, &json!(child)),
                }
            }
            _ => {}
        }
        if self.streamed.len() > 20_000 || self.proposals.len() > 1_000 {
            return Err(fail(
                "This took more steps than Nagi can follow, so Nagi stopped it.",
            ));
        }
        Ok(())
    }

    /// Why a turn failed, in words that say what to do about it.
    fn why(&self, pipe: &Pipe, error: &Value) -> AppError {
        if error["codexErrorInfo"] != "usageLimitExceeded" {
            return fail(text(&error["message"]));
        }
        let mut limits = self.limits.clone();
        if ends(&limits).is_none() {
            let _ = pipe.send(json!({"id":LIMITS,"method":"account/rateLimits/read"}));
            while let Some(Ok(line)) = pipe.next_within(Duration::from_secs(5)) {
                let frame: Value = serde_json::from_str(&line).unwrap_or_default();
                if frame["id"] == LIMITS && frame["method"].is_null() {
                    limits = frame["result"]["rateLimits"].clone();
                    break;
                }
            }
        }
        AppError::Unavailable(session::limit_reached(self.core, "Codex", ends(&limits)))
    }
}

/// When the person can go on: every full window has to have ended.
fn ends(limits: &Value) -> Option<i64> {
    let full = ["primary", "secondary"]
        .map(|w| &limits[w])
        .into_iter()
        .filter(|w| w["usedPercent"].as_f64().is_some_and(|used| used >= 100.0));
    full.filter_map(|w| w["resetsAt"].as_i64()).max()
}

fn open(
    pipe: &Pipe,
    req: &BuildRequest,
    folder: &Path,
    permission: Permission,
    resume: Option<&str>,
    own_page: bool,
) -> Result<(String, bool)> {
    let mut rules = delegate::direct_rules(req.provider, false, permission);
    if own_page {
        rules = format!("{rules} {}", pages::RULES);
    }
    let mut params = json!({
        "cwd":plain(folder),"model":req.message.model,"sandbox":sandbox(permission),
        "approvalPolicy":"untrusted","approvalsReviewer":"user",
        "developerInstructions":rules
    });
    let id_of = |started: Value| match text(&started["thread"]["id"]) {
        "" => Err(fail("Codex could not open this conversation.")),
        id => Ok(id.to_string()),
    };
    if let Some(native) = resume {
        let mut params = params.clone();
        params["threadId"] = json!(native);
        params["excludeTurns"] = json!(true);
        pipe.send(json!({"id":OPEN,"method":"thread/resume","params":params}))?;
        // Codex may have cleaned up since. Then it gets the conversation anew.
        if let Ok(id) = reply(pipe, OPEN).and_then(id_of) {
            return Ok((id, true));
        }
    }
    // A conversation that is taken up again still has the tools it began with.
    if own_page {
        params["dynamicTools"] = page_tools();
    }
    pipe.send(json!({"id":OPEN_AFRESH,"method":"thread/start","params":params}))?;
    Ok((reply(pipe, OPEN_AFRESH).and_then(id_of)?, false))
}

pub(super) fn run(
    core: &Core,
    id: &str,
    req: &BuildRequest,
    folder: &Path,
    permission: Permission,
) -> Result<Option<String>> {
    let resume = core.store.with(|s| session::previous(s, req, id, folder))?;
    let message = &req.message;
    let own_page = session::has_page(core, req);
    let key = json!([
        "codex",
        req.program,
        folder,
        permission,
        message.model,
        message.effort,
        own_page
    ]);
    let key = key.to_string();
    let thread = &req.place.thread_id;
    let pool = core.agents.pool();
    let known = resume.as_deref();
    let (mut session, resumed) = match pool.take(thread, &key, known.unwrap_or_default()) {
        Some(s) => (s, true),
        None => {
            let mut cmd = quiet(&req.program);
            cmd.args(["app-server", "--stdio", "--forced-login-method", "chatgpt"]);
            // A key would be billed by itself, and Nagi only uses subscriptions.
            cmd.env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY");
            let pipe = Pipe::start(cmd, folder)?;
            if !core.agents.attach(id, pipe.tree.clone()) {
                return Err(fail(""));
            }
            // From here on it has started, so what goes wrong is how the run ended.
            let opened = initialize(&pipe)
                .and_then(|()| open(&pipe, req, folder, permission, known, own_page));
            let (native, resumed) = match opened {
                Ok(opened) => opened,
                Err(e) => return Ok(Some(e.to_string())),
            };
            let session = Session::new(pipe, key, &req.place.workspace_id, &native);
            (session, resumed)
        }
    };
    if !core.agents.attach(id, session.pipe.tree.clone()) {
        return Err(fail(""));
    }
    session::remember(core, id, folder, &session.native)?;
    let (words, kept) = session::turn_prompt(core, id, req, resumed)?;
    let input = input(&words, &sending::pictures(&kept));
    let effort = message.effort.as_deref();
    let outcome = turn(core, id, req, &mut session, folder, input, effort);
    core.agents.listen(id, None);
    if outcome.is_ok() && req.place.parent_thread_id.is_none() && !core.agents.stopping(id) {
        pool.park(thread.clone(), session);
    }
    Ok(outcome.err().map(|e| e.to_string()))
}

fn turn(
    core: &Core,
    id: &str,
    req: &BuildRequest,
    session: &mut Session,
    folder: &Path,
    input: Value,
    effort: Option<&str>,
) -> Result<()> {
    let pipe = &session.pipe;
    let params = json!({"threadId":session.native,"input":input,"effort":effort});
    pipe.send(json!({"method":"turn/start","id":TURN,"params":params}))?;
    let waiting = Unconfirmed::default();
    let mut turn = Turn {
        core,
        id,
        place: &req.place,
        folder: plain(folder).to_string_lossy().into_owned(),
        native: session.native.clone(),
        active: String::new(),
        timeline: Timeline::default(),
        streamed: HashSet::new(),
        proposals: HashMap::new(),
        children: HashMap::new(),
        speaking: String::new(),
        limits: Value::Null,
    };
    let ended = follow(&mut turn, pipe, &waiting);
    // Whoever still waits for a yes learns that it is too late.
    waiting.lock().unwrap().clear();
    turn.timeline.finish(core, id, ended.is_err());
    ended
}

fn follow(turn: &mut Turn, pipe: &Pipe, waiting: &Unconfirmed) -> Result<()> {
    let (core, id) = (turn.core, turn.id);
    loop {
        let mut frame = next(pipe)?;
        // Only another folder than the one it works in is worth reading about.
        if frame["params"]["cwd"] == *turn.folder {
            frame["params"]["cwd"] = Value::Null;
        }
        let method = text(&frame["method"]);
        let p = &frame["params"];
        let mut started = "";
        if method.is_empty() {
            if frame["id"] == TURN {
                if frame["error"].is_object() {
                    return Err(turn.why(
                        pipe,
                        &json!({"message":frame["error"]["message"],
                        "codexErrorInfo":frame["error"]["data"]["codexErrorInfo"]}),
                    ));
                }
                started = text(&frame["result"]["turn"]["id"]);
            } else if let Some(word) = frame["id"].as_str() {
                if let Some(confirm) = waiting.lock().unwrap().remove(word) {
                    let _ = confirm.send(frame["error"].is_null());
                }
            }
        } else if method == "turn/started" && p["threadId"] == *turn.native {
            started = text(&p["turn"]["id"]);
        }
        if !started.is_empty() && turn.active.is_empty() {
            turn.active = started.into();
            let stop = json!({"id":"stop","method":"turn/interrupt","params":{"threadId":turn.native,"turnId":started}});
            let steering = Steering {
                input: pipe.input.clone(),
                format: Format::Codex(turn.native.clone(), started.into(), waiting.clone()),
                stop: Some(format!("{stop}\n")),
            };
            core.agents.listen(id, Some(steering));
        }
        if method.is_empty() {
            continue;
        }
        if method == "account/rateLimits/updated" {
            turn.limits = p["rateLimits"].clone();
            continue;
        }
        if !frame["id"].is_null() {
            let known = matches!(
                method,
                "item/tool/requestUserInput"
                    | "item/fileChange/requestApproval"
                    | "item/commandExecution/requestApproval"
                    | "item/permissions/requestApproval"
                    | "mcpServer/elicitation/request"
                    | "item/tool/call"
            );
            if !known || !turn.ours(p) {
                unsupported(pipe, &frame["id"])?;
                continue;
            }
            if method == "item/tool/call" {
                let (core, id, say) = (core.clone(), id.to_string(), pipe.input.clone());
                let place = turn.place.clone();
                std::thread::spawn(move || use_page(&core, &id, &place, &say, &frame));
                continue;
            }
            let proposed = turn.proposals.get(text(&p["itemId"])).cloned();
            let (core, id, say) = (core.clone(), id.to_string(), pipe.input.clone());
            std::thread::spawn(move || answer(&core, &id, &say, &frame, proposed));
            continue;
        }
        if !turn.ours(p) {
            continue;
        }
        if method == "turn/completed" && p["threadId"] == *turn.native {
            return match text(&p["turn"]["status"]) {
                "completed" => Ok(()),
                _ => Err(turn.why(pipe, &p["turn"]["error"])),
            };
        }
        turn.read(method, p)?;
    }
}
