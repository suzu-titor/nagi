//! Grok, Gemini and Kimi in the project folder and in worktrees, over the Agent Client Protocol.
//! They sign in by themselves with the person's subscription. They only listen between two
//! turns, so a message to one at work waits for its end. Grok in Nagi's own copy stays in
//! `grok`, with more taken away from it.
use super::{
    approval::{instead, Answer, Question},
    delegate, grok,
    protocol::{self, Item, Provider},
    quiet,
    runs::{BuildRequest, Core},
    sending,
    session::{self, Format, Pipe, Session, Steering},
    timeline::{self, number, text, Timeline},
    tools::Tools,
    Permission,
};
use crate::{
    error::{AppError, Result},
    files::plain,
    store::new_id,
    uploads::Kept,
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::Path,
    process::Command,
    sync::{Arc, Mutex},
};

const KEYS: [&str; 5] = [
    "XAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "KIMI_API_KEY",
    "MOONSHOT_API_KEY",
];

/// What has a program speak the protocol.
pub(crate) fn args(provider: Provider) -> &'static [&'static str] {
    match provider {
        Provider::Gemini => &["acp", "--stdio"],
        Provider::Kimi => &["acp"],
        _ => &["agent", "stdio"],
    }
}

const HELLO: u64 = 1;
const OPEN: u64 = 2;
const OPEN_AFRESH: u64 = 3;
const SETTING: u64 = 4;
const PROMPT: u64 = 5;

pub(super) struct Failed(pub String);

/// A key would be billed by itself, and Nagi only uses subscriptions.
pub(super) fn without_keys(cmd: &mut Command) -> &mut Command {
    for key in KEYS {
        cmd.env_remove(key);
    }
    cmd
}

pub(super) fn fail(name: &str, message: &str) -> Failed {
    let message = message.trim();
    let low = message.to_lowercase();
    let full = [
        "usage limit",
        "rate limit",
        "quota",
        "resource_exhausted",
        "429",
    ];
    Failed(if message.is_empty() {
        format!("{name} stopped before finishing.")
    } else if full.iter().any(|w| low.contains(w)) {
        // When it ends is only known if the provider says so here.
        protocol::clip(&format!("{name} reached its usage limit. {message}"))
    } else {
        protocol::clip(message)
    })
}

struct Talk<'a> {
    core: &'a Core,
    id: &'a str,
    name: &'static str,
    folder: &'a Path,
    timeline: Timeline,
    thinking: Option<String>,
    /// Steps that change files, and those it asked about.
    edits: HashSet<String>,
    asked: HashSet<String>,
    /// What the person said along with a no. It follows once the agent has stopped.
    words: Arc<Mutex<Vec<String>>>,
    context: Value,
}

pub(super) fn next(name: &str, pipe: &Pipe) -> std::result::Result<Value, Failed> {
    let line = pipe.next().map_err(|e| fail(name, &e))?;
    Ok(serde_json::from_str(&line).unwrap_or_default())
}

pub(super) fn tell(name: &str, pipe: &Pipe, mut frame: Value) -> std::result::Result<(), Failed> {
    frame["jsonrpc"] = json!("2.0");
    pipe.send(frame).map_err(|e| fail(name, &e.to_string()))
}

/// Asks for something before the turn, and passes over the old messages it repeats.
fn request(
    name: &str,
    pipe: &Pipe,
    id: u64,
    method: &str,
    params: Value,
) -> std::result::Result<Value, Failed> {
    tell(name, pipe, json!({"id":id,"method":method,"params":params}))?;
    loop {
        let frame = next(name, pipe)?;
        if frame["method"].is_string() {
            if !frame["id"].is_null() {
                unsupported(name, pipe, &frame["id"])?;
            }
        } else if frame["id"] == id {
            if frame["error"].is_object() {
                return Err(fail(name, text(&frame["error"]["message"])));
            }
            return Ok(frame["result"].clone());
        }
    }
}

fn unsupported(name: &str, pipe: &Pipe, id: &Value) -> std::result::Result<(), Failed> {
    let error = json!({"code":-32601,"message":"Nagi does not do that."});
    tell(name, pipe, json!({"id":id,"error":error}))
}

/* What it does -------------------------------------------------------------- */

/// The names that Claude Code uses, so that a step reads the same everywhere.
fn name_of(call: &Value) -> String {
    let known = grok::plain_name(grok::tool_of(call));
    let by_kind = match text(&call["kind"]) {
        "read" => "Read",
        "edit" | "delete" | "move" => "Edit",
        "search" => "Grep",
        "execute" => "Bash",
        "fetch" => "WebFetch",
        _ => "",
    };
    let own = call["_meta"]["x.ai/tool"]["name"].is_string();
    match by_kind {
        "" if known.is_empty() => "Tool".into(),
        "" => known.into(),
        _ if own => known.into(),
        kind => kind.into(),
    }
}

/// The changes a call shows, as a path and a diff each.
fn changes_of(call: &Value) -> Vec<Value> {
    let marked = |mark: char, v: &Value| {
        let lines = text(v).lines().map(|l| format!("{mark}{l}\n"));
        lines.collect::<String>()
    };
    let blocks = call["content"].as_array().into_iter().flatten();
    blocks
        .filter(|b| b["type"] == "diff")
        .map(|b| {
            let diff = marked('-', &b["oldText"]) + &marked('+', &b["newText"]);
            json!({"path":b["path"],"kind":{"type":"update"},"diff":diff})
        })
        .collect()
}

fn output_of(call: &Value) -> String {
    let blocks = call["content"].as_array().into_iter().flatten();
    let said = blocks.filter_map(|b| b["content"]["text"].as_str());
    said.collect::<Vec<_>>().join("\n")
}

/// What the person reads before they decide.
fn question(call: &Value) -> Question {
    let name = name_of(call);
    let mut input = grok::input_of(call);
    let changes = changes_of(call);
    if name == "Edit" && input["file_path"].is_null() && !changes.is_empty() {
        input = json!({"changes":changes});
    } else if name == "Bash" && !input["command"].is_string() {
        input = json!({"command":call["title"],"input":call["rawInput"]});
    } else if !input.is_object() {
        input =
            json!({"request":call["title"],"input":call["rawInput"],"places":call["locations"]});
    }
    Question { name, input }
}

impl Talk<'_> {
    fn thought(&mut self, words: &str) {
        let (core, id) = (self.core, self.id);
        let key = self.thinking.get_or_insert_with(new_id).clone();
        let name = "Thinking";
        self.timeline
            .start(core, id, &key, name, name, &Value::Null);
        self.timeline.output(core, id, &key, words);
    }

    fn call(&mut self, call: &Value) -> std::result::Result<(), Failed> {
        let (core, id) = (self.core, self.id);
        let key = text(&call["toolCallId"]);
        let name = name_of(call);
        // Later news about a step can leave out what it is.
        if matches!(name.as_str(), "Edit" | "Write") {
            self.edits.insert(key.into());
        }
        if call["sessionUpdate"] == "tool_call" {
            let input = grok::input_of(call);
            let detail = match (input.is_object(), text(&call["title"])) {
                (false, title) if !title.is_empty() => protocol::clip(title),
                _ => grok::describe(&name, &input),
            };
            self.timeline
                .start(core, id, key, &name, &detail, &Value::Null);
        }
        let changes = changes_of(call);
        if !changes.is_empty() {
            self.timeline.files(key, &json!(changes));
        }
        let state = text(&call["status"]);
        if !matches!(state, "completed" | "failed") {
            return Ok(());
        }
        self.timeline.output(core, id, key, &output_of(call));
        let code = call["rawOutput"]["exitCode"]
            .as_i64()
            .or(call["rawOutput"]["exit_code"].as_i64());
        self.timeline.end(core, id, key, state == "failed", code);
        if state == "completed" && self.edits.contains(key) && !self.asked.contains(key) {
            let places = call["locations"].as_array().into_iter().flatten();
            let paths = places.chain(&changes).filter_map(|p| p["path"].as_str());
            let outside = paths.into_iter().any(|p| !grok::is_inside(self.folder, p));
            if outside || core.agents.permission_of(id) == Permission::All {
                let name = self.name;
                return Err(Failed(format!("{name} changed a file without asking first, so Nagi stopped it. A rule in {name}'s own settings may allow that.")));
            }
        }
        Ok(())
    }

    fn update(&mut self, update: &Value) -> std::result::Result<(), Failed> {
        let (core, id) = (self.core, self.id);
        let kind = text(&update["sessionUpdate"]);
        if kind == "agent_thought_chunk" {
            self.thought(text(&update["content"]["text"]));
            return Ok(());
        }
        if let Some(key) = self.thinking.take_if(|_| kind != "usage_update") {
            self.timeline.end(core, id, &key, false, None);
        }
        match kind {
            "agent_message_chunk" => {
                let said = text(&update["content"]["text"]);
                let item = Item::Text { text: said.into() };
                if !said.is_empty() && !core.agents.push(id, item) {
                    let why = "This wrote more than Nagi can keep, so Nagi stopped it.";
                    return Err(Failed(why.into()));
                }
            }
            "tool_call" | "tool_call_update" => self.call(update)?,
            "plan" => {
                let rows = update["entries"].as_array().into_iter().flatten().take(100);
                let rows = rows.map(|e| {
                    let state = match text(&e["status"]) {
                        "completed" => "done",
                        "in_progress" => "doing",
                        _ => "open",
                    };
                    json!({"text":protocol::clip(text(&e["content"])),"state":state})
                });
                let tasks = json!({"kind":"tasks","items":rows.collect::<Vec<_>>()});
                timeline::item(core, id, tasks);
            }
            "usage_update" => self.context = update.clone(),
            _ => {}
        }
        Ok(())
    }

    /// Waits for the person on a thread of its own, so the turn is read on meanwhile.
    fn wants(&mut self, pipe: &Pipe, frame: &Value) {
        let p = &frame["params"];
        let call = &p["toolCall"];
        self.asked.insert(text(&call["toolCallId"]).into());
        let option = |kind: &str| {
            let options = p["options"].as_array().into_iter().flatten();
            let mut found = options.filter(|o| o["kind"] == kind);
            found.next().map(|o| o["optionId"].clone())
        };
        // Only ever for this one time.
        let (yes, no) = (option("allow_once"), option("reject_once"));
        let (core, id, say) = (self.core.clone(), self.id.to_string(), pipe.input.clone());
        let (request, asks, words) = (frame["id"].clone(), question(call), self.words.clone());
        std::thread::spawn(move || {
            let choice = match core.store.with(|s| core.agents.ask(s, &id, asks)) {
                Answer::Allow => yes,
                Answer::Refuse(said) => {
                    words.lock().unwrap().extend(said.map(|s| instead(&s)));
                    no
                }
                Answer::Updated(_) => None,
            };
            let outcome = match choice {
                Some(option) => json!({"outcome":"selected","optionId":option}),
                None => json!({"outcome":"cancelled"}),
            };
            let reply = json!({"jsonrpc":"2.0","id":request,"result":{"outcome":outcome}});
            let _ = say.send(format!("{reply}\n"));
        });
    }

    /// One message and everything that comes of it.
    fn turn(&mut self, pipe: &Pipe, native: &str, first: Value) -> std::result::Result<(), Failed> {
        let name = self.name;
        let ask = |prompt: Value| {
            let params = json!({"sessionId":native,"prompt":prompt});
            json!({"id":PROMPT,"method":"session/prompt","params":params})
        };
        tell(name, pipe, ask(first))?;
        loop {
            let frame = next(name, pipe)?;
            let p = &frame["params"];
            match (frame["method"].as_str(), frame["id"].is_null()) {
                (Some("session/update"), true) if p["sessionId"] == native => {
                    self.update(&p["update"])?
                }
                (Some("session/request_permission"), false) if p["sessionId"] == native => {
                    self.wants(pipe, &frame)
                }
                (Some(_), false) => unsupported(name, pipe, &frame["id"])?,
                (Some(_), true) => {}
                (None, _) if frame["id"] == PROMPT => {
                    if frame["error"].is_object() {
                        return Err(fail(name, text(&frame["error"]["message"])));
                    }
                    let result = &frame["result"];
                    self.tokens(&result["usage"]);
                    let words = std::mem::take(&mut *self.words.lock().unwrap());
                    if words.is_empty() {
                        return grok::ending(name, result).map_or(Ok(()), |e| Err(Failed(e)));
                    }
                    let words = grok::harmless(&words.join("\n\n"));
                    tell(name, pipe, ask(json!([{"type":"text","text":words}])))?;
                }
                _ => {}
            }
        }
    }

    fn tokens(&self, usage: &Value) {
        if usage["inputTokens"].is_u64() {
            let used = json!({"input":number(&usage["inputTokens"]),"output":number(&usage["outputTokens"]),
                "cached":number(&usage["cachedReadTokens"]),"context":self.context["used"],"contextLimit":self.context["size"]});
            timeline::tokens(self.core, self.id, used);
        }
    }
}

/* The conversation ----------------------------------------------------------- */

/// Settles what it was asked to use. What the agent does not offer is an error, not a guess.
pub(super) fn settle(
    (provider, model, effort): (Provider, Option<&str>, Option<&str>),
    pipe: &Pipe,
    native: &str,
    offered: &Value,
) -> std::result::Result<(), Failed> {
    let name = provider.name();
    if provider == Provider::Grok {
        // It was told all of this when it started.
        return Ok(());
    }
    // Its own settings could let everything through.
    let wanted = [
        ("mode", Some("default")),
        ("model", model),
        ("thought_level", effort),
    ];
    for (id, value) in wanted {
        // Each has names of its own for them, but the kinds are the same.
        let mut options = offered.as_array().into_iter().flatten();
        let option = options.find(|o| o["id"] == id || o["category"] == id);
        let now = option.and_then(|o| o["currentValue"].as_str());
        if let Some(value) = value.filter(|v| now != Some(*v)) {
            let id = option.and_then(|o| o["id"].as_str()).unwrap_or(id);
            let params = json!({"sessionId":native,"configId":id,"value":value});
            request(name, pipe, SETTING, "session/set_config_option", params)?;
        }
    }
    Ok(())
}

/// Opens one without tools of others. Comes back with what can be set in it.
pub(super) fn open_plain(
    name: &str,
    pipe: &Pipe,
    folder: &Path,
) -> std::result::Result<(String, Value), Failed> {
    let able = json!({"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false});
    let hello = json!({"protocolVersion":1,"clientCapabilities":able});
    request(name, pipe, HELLO, "initialize", hello)?;
    let params = json!({"cwd":plain(folder),"mcpServers":[]});
    let new = request(name, pipe, OPEN_AFRESH, "session/new", params)?;
    match text(&new["sessionId"]) {
        "" => Err(fail(name, "")),
        native => Ok((native.into(), new["configOptions"].clone())),
    }
}

/// Opens the conversation. Says whether the agent still knows what was said before.
fn open(
    req: &BuildRequest,
    folder: &Path,
    pipe: &Pipe,
    rules: &str,
    tools: &Tools,
    resume: Option<&str>,
) -> std::result::Result<(String, bool), Failed> {
    let name = req.provider.name();
    // Without these it works in the folder by itself, and asks first.
    let able = json!({"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false});
    let hello = json!({"protocolVersion":1,"clientCapabilities":able});
    let known = request(name, pipe, HELLO, "initialize", hello)?;
    let web = known["agentCapabilities"]["mcpCapabilities"]["http"] == true;
    let mut params = json!({"cwd":plain(folder),"mcpServers":tools.for_acp(web)});
    if req.provider == Provider::Grok {
        params["_meta"] = json!({"rules":rules,"yoloMode":false,"autoMode":false});
    }
    let mut opened = None;
    if let Some(native) = resume {
        let mut again = params.clone();
        again["sessionId"] = json!(native);
        // It may have cleaned up since. Then it gets the conversation anew.
        let known = request(name, pipe, OPEN, "session/resume", again);
        opened = known.ok().map(|o| (native.to_string(), true, o));
    }
    let (native, resumed, offered) = match opened {
        Some(opened) => opened,
        None => {
            let new = request(name, pipe, OPEN_AFRESH, "session/new", params)?;
            (text(&new["sessionId"]).to_string(), false, new)
        }
    };
    if native.is_empty() {
        return Err(fail(name, ""));
    }
    let message = &req.message;
    let wanted = (
        req.provider,
        message.model.as_deref(),
        message.effort.as_deref(),
    );
    settle(wanted, pipe, &native, &offered["configOptions"])?;
    Ok((native, resumed))
}

fn blocks(words: String, pictures: &[&Kept]) -> Result<Value> {
    let mut blocks = vec![json!({"type":"text","text":words})];
    for p in pictures {
        blocks.push(json!({"type":"image","mimeType":p.kind,"data":p.base64()?}));
    }
    Ok(json!(blocks))
}

pub(super) fn run(
    core: &Core,
    id: &str,
    req: &BuildRequest,
    folder: &Path,
    permission: Permission,
) -> Result<Option<String>> {
    let provider = req.provider;
    let (name, message) = (provider.name(), &req.message);
    let gone = || AppError::Unavailable(format!("{name} stopped before finishing."));
    let resume = core.store.with(|s| session::previous(s, req, id, folder))?;
    let tools = core.store.with(|s| Tools::of(s, req))?;
    let key = json!([
        provider.id(),
        req.program,
        folder,
        permission,
        message.model,
        message.effort,
        tools.mark()
    ]);
    let key = key.to_string();
    let rules = delegate::direct_rules(provider, false, permission);
    let thread = &req.place.thread_id;
    let pool = core.agents.pool();
    let known = resume.as_deref();
    let (session, resumed) = match pool.take(thread, &key, known.unwrap_or_default()) {
        Some(s) => (s, true),
        None => {
            let mut cmd = quiet(&req.program);
            without_keys(&mut cmd);
            if provider == Provider::Grok {
                let (model, effort) = (message.model.as_deref(), message.effort.as_deref());
                cmd.args(grok::direct_args(model, effort));
            } else {
                cmd.args(args(provider));
            }
            let pipe = Pipe::start(cmd, folder)?;
            if !core.agents.attach(id, pipe.tree.clone()) {
                return Err(gone());
            }
            tools.tell_left_out(core, id);
            // From here on it has started, so what goes wrong is how the run ended.
            let (native, resumed) = match open(req, folder, &pipe, &rules, &tools, known) {
                Ok(opened) => opened,
                Err(Failed(why)) => return Ok(Some(why)),
            };
            let session = Session::new(pipe, key, &req.place.workspace_id, &native);
            (session, resumed)
        }
    };
    if !core.agents.attach(id, session.pipe.tree.clone()) {
        return Err(gone());
    }
    let native = &session.native;
    session::remember(core, id, folder, native)?;
    let (mut words, kept) = session::turn_prompt(core, id, req, resumed)?;
    if provider != Provider::Grok && !resumed {
        words = format!("How to work here: {rules}\n\n{words}");
    }
    let stop = json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":native}});
    let steering = Steering {
        input: session.pipe.input.clone(),
        format: Format::Deaf,
        stop: Some(format!("{stop}\n")),
    };
    core.agents.listen(id, Some(steering));
    let mut talk = Talk {
        core,
        id,
        name,
        folder,
        timeline: Timeline::default(),
        thinking: None,
        edits: HashSet::new(),
        asked: HashSet::new(),
        words: Arc::default(),
        context: Value::Null,
    };
    let first = blocks(words, &sending::pictures(&kept))?;
    let outcome = talk.turn(&session.pipe, native, first);
    core.agents.listen(id, None);
    talk.timeline.finish(core, id, outcome.is_err());
    if outcome.is_ok() && req.place.parent_thread_id.is_none() && !core.agents.stopping(id) {
        pool.park(thread.clone(), session);
    }
    Ok(outcome.err().map(|Failed(why)| why))
}
