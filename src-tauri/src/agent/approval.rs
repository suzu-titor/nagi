//! Permission prompts and lead-to-helper delegation over one MCP bridge.
//!
//! Claude Code talks to a second copy of Nagi (`nagi --approval-bridge`) over
//! stdio. That copy relays each request over an authenticated loopback socket
//! to the running app. Anything that goes wrong is a refusal. Helper tools are
//! enforced in the app listener, never just in the bridge.
use super::pages;
use crate::error::Result;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

pub const FLAG: &str = "--approval-bridge";
pub const TOOL: &str = "mcp__nagi__approve";
pub const DELEGATE_TOOL: &str = "mcp__nagi__delegate";
pub const WAIT_TOOL: &str = "mcp__nagi__wait_for_helpers";
pub const READ_TOOL: &str = "mcp__nagi__read_helper";
pub const TAKE_TOOL: &str = "mcp__nagi__take_changes";
/// Named as the bridge lists them.
const HELPER_TOOLS: [&str; 4] = [
    "delegate",
    "wait_for_helpers",
    "read_helper",
    "take_changes",
];

const ADDRESS: &str = "NAGI_APPROVAL_ADDRESS";
const TOKEN: &str = "NAGI_APPROVAL_TOKEN";
const HELPERS: &str = "NAGI_APPROVAL_HELPERS";
const PAGES: &str = "NAGI_APPROVAL_PAGES";
const MAX_LINE: u64 = 2 * 1024 * 1024;
const NO_PAGES: &str = "This run has no page of its own.";
const REFUSED: &str =
    "The person using Nagi did not allow this, or it was too long to show them in full.";
/// The most that a person can say along with a no.
pub const MAX_SAID: usize = 4_000;
/// How long the bridge may take to pass a reply on to the agent.
const RECEIPT: Duration = Duration::from_secs(10);

#[derive(Debug)]
pub struct Question {
    pub name: String,
    pub input: Value,
}

/// What came of a question.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    Allow,
    Updated(Value),
    /// With what the person wants done instead, if they said so.
    Refuse(Option<String>),
}

/// What an agent is told in place of a plain no.
pub fn instead(said: &str) -> String {
    format!("The person using Nagi did not allow this. They say: {said}")
}

#[derive(Debug)]
pub enum HelperCall {
    Delegate {
        title: String,
        task: String,
        include_my_changes: bool,
    },
    WaitForHelpers {
        task_ids: Vec<String>,
    },
    ReadHelper {
        task_id: String,
        path: Option<String>,
        offset: usize,
    },
    TakeChanges {
        task_id: String,
    },
}

/// What a lead is told.
pub struct Reply {
    pub text: String,
    /// A JPEG in base64.
    pub picture: Option<String>,
    /// Called once the reply is on its way to the agent.
    pub delivered: Option<Box<dyn FnOnce() + Send>>,
}

impl From<String> for Reply {
    fn from(text: String) -> Self {
        Self {
            text,
            picture: None,
            delivered: None,
        }
    }
}

pub type HelperHandler =
    Arc<dyn Fn(HelperCall) -> std::result::Result<Reply, String> + Send + Sync>;

/// Answers the tools for the agent's own page, by their names.
pub type PageHandler =
    Arc<dyn Fn(&str, &Value) -> std::result::Result<Reply, String> + Send + Sync>;

/// What a run is offered besides asking for permission.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Offers {
    pub helpers: bool,
    pub pages: bool,
}

/// Listens for one run. Dropping it stops the listener thread automatically.
pub struct Listener {
    pub address: SocketAddr,
    pub token: String,
    offers: Offers,
    stopped: Arc<AtomicBool>,
}

impl Listener {
    /// `ask` blocks until the person answers.
    /// Without `helpers`, every helper request is refused, even with a valid token. The same
    /// goes for `pages`.
    pub fn start(
        ask: impl Fn(Question) -> Answer + Send + Sync + 'static,
        helpers: Option<HelperHandler>,
        pages: Option<PageHandler>,
    ) -> Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let listener = Self {
            address: socket.local_addr()?,
            // Two random UUIDs: 244 bits, never written to disk or logs by Nagi.
            token: format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4()),
            offers: Offers {
                helpers: helpers.is_some(),
                pages: pages.is_some(),
            },
            stopped: Arc::default(),
        };
        let (token, stopped) = (listener.token.clone(), listener.stopped.clone());
        let ask = Arc::new(ask);
        std::thread::spawn(move || {
            for stream in socket.incoming().flatten() {
                if stopped.load(Ordering::Acquire) {
                    break;
                }
                let (token, ask) = (token.clone(), ask.clone());
                let (helpers, pages) = (helpers.clone(), pages.clone());
                // On its own thread, so a silent connection holds up nobody.
                std::thread::spawn(move || {
                    serve(stream, &token, &*ask, helpers.as_ref(), pages.as_ref())
                });
            }
        });
        Ok(listener)
    }

    pub fn stop(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel) {
            // Wakes the thread that waits for the next connection.
            let _ = TcpStream::connect_timeout(&self.address, Duration::from_secs(1));
        }
    }

    /// Environment for the agent process. Its MCP child inherits it, which
    /// keeps the token off the command line.
    pub fn env(&self) -> [(&'static str, String); 4] {
        let said = |yes: bool| if yes { "1" } else { "0" }.to_string();
        [
            (ADDRESS, self.address.to_string()),
            (TOKEN, self.token.clone()),
            (HELPERS, said(self.offers.helpers)),
            (PAGES, said(self.offers.pages)),
        ]
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop();
    }
}

fn read_message(stream: &TcpStream, wait: Duration) -> Option<Value> {
    stream.set_read_timeout(Some(wait)).ok()?;
    let mut line = String::new();
    BufReader::new(stream.take(MAX_LINE))
        .read_line(&mut line)
        .ok()?;
    serde_json::from_str(&line).ok()
}

/// Answers one request, or closes the connection without a word.
fn serve(
    mut stream: TcpStream,
    token: &str,
    ask: &(dyn Fn(Question) -> Answer + Send + Sync),
    helpers: Option<&HelperHandler>,
    pages: Option<&PageHandler>,
) {
    let Some(request) =
        read_message(&stream, Duration::from_secs(5)).filter(|v| v["token"] == token)
    else {
        return;
    };
    let kind = request["kind"].as_str().unwrap_or("");
    let mut delivered = None;
    let reply = if kind == "approve" {
        match ask(Question {
            name: request["name"].as_str().unwrap_or("Unknown tool").into(),
            input: request["input"].clone(),
        }) {
            Answer::Allow => json!({ "allow": true }),
            Answer::Updated(input) => json!({"allow":true,"input":input}),
            Answer::Refuse(said) => json!({ "allow": false, "said": said }),
        }
    } else {
        let input = &request["input"];
        let reply = match pages {
            _ if !pages::is_one(kind) => help(kind, input, helpers),
            Some(pages) => pages(kind, input),
            None => Err(NO_PAGES.into()),
        };
        match reply {
            Ok(reply) => {
                delivered = reply.delivered;
                json!({ "ok": true, "text": reply.text, "picture": reply.picture })
            }
            Err(error) => json!({ "ok": false, "error": error }),
        }
    };
    if writeln!(stream, "{reply}").is_err() {
        return;
    }
    if let Some(delivered) = delivered {
        if read_message(&stream, RECEIPT).is_some_and(|v| v["received"] == true) {
            delivered();
        }
    }
}

fn help(
    kind: &str,
    input: &Value,
    handler: Option<&HelperHandler>,
) -> std::result::Result<Reply, String> {
    let Some(handler) = handler else {
        return Err("Delegation is not allowed for this run.".into());
    };
    let text = |name: &str| input[name].as_str().unwrap_or("").to_string();
    handler(match kind {
        "delegate" => HelperCall::Delegate {
            title: text("title"),
            task: text("task"),
            include_my_changes: input["include_my_changes"].as_bool().unwrap_or(false),
        },
        "wait_for_helpers" => HelperCall::WaitForHelpers {
            task_ids: input["task_ids"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(Into::into))
                .collect(),
        },
        "read_helper" => HelperCall::ReadHelper {
            task_id: text("task_id"),
            path: input["path"].as_str().map(Into::into),
            offset: input["offset"].as_u64().unwrap_or(0) as usize,
        },
        "take_changes" => HelperCall::TakeChanges {
            task_id: text("task_id"),
        },
        _ => return Err("Unknown request.".into()),
    })
}

pub fn mcp_config(exe: &str) -> String {
    json!({ "mcpServers": { "nagi": { "type": "stdio", "command": exe, "args": [FLAG] } } })
        .to_string()
}

fn relay(address: &str, token: &str, name: &str, input: &Value) -> Option<Answer> {
    let mut stream = TcpStream::connect(address).ok()?;
    writeln!(
        stream,
        "{}",
        json!({ "token": token, "kind": "approve", "name": name, "input": input })
    )
    .ok()?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).ok()?;
    let reply: Value = serde_json::from_str(&line).ok()?;
    Some(if reply["allow"].as_bool()? {
        reply
            .get("input")
            .cloned()
            .map(Answer::Updated)
            .unwrap_or(Answer::Allow)
    } else {
        Answer::Refuse(reply["said"].as_str().map(Into::into))
    })
}

/// Asks the app about helpers or the agent's page. A good answer comes with the connection, to say
/// on it that the agent has the answer.
pub(super) fn relay_helper(
    address: &str,
    token: &str,
    kind: &str,
    input: &Value,
) -> std::result::Result<(Reply, TcpStream), String> {
    let mut stream =
        TcpStream::connect(address).map_err(|_| "Could not reach Nagi.".to_string())?;
    writeln!(
        stream,
        "{}",
        json!({ "token": token, "kind": kind, "input": input })
    )
    .map_err(|_| "Could not send request to Nagi.".to_string())?;
    let mut line = String::new();
    BufReader::new(&stream)
        .read_line(&mut line)
        .map_err(|_| "Nagi closed the connection.".to_string())?;
    let reply: Value = serde_json::from_str(&line)
        .map_err(|_| "Nagi returned an unreadable reply.".to_string())?;
    let said = |key: &str| reply[key].as_str().map(String::from);
    if reply["ok"] == true {
        let mut told = Reply::from(said("text").unwrap_or_default());
        told.picture = said("picture");
        Ok((told, stream))
    } else {
        Err(said("error").unwrap_or_else(|| "The request was refused.".into()))
    }
}

fn tool_list(offers: Offers) -> Value {
    let mut tools = vec![json!({
        "name": "approve",
        "description": "Asks the person using Nagi to allow or refuse an action.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tool_name": { "type": "string" },
                "input": { "type": "object" },
                "tool_use_id": { "type": "string" }
            },
            "required": ["tool_name", "input"]
        }
    })];
    if offers.pages {
        tools.extend(pages::list());
    }
    if offers.helpers {
        tools.push(json!({
            "name": "delegate",
            "description": "Start a helper in its own copy of the project for an independent subtask. Returns a task_id right away.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "task": { "type": "string" },
                    "include_my_changes": { "type": "boolean" }
                },
                "required": ["title", "task"]
            }
        }));
        tools.push(json!({
            "name": "wait_for_helpers",
            "description": "Wait for helpers to finish and return each helper's state, report, changed files and diff. Without task_ids it waits for every helper you started. What does not fit into one reply is cut and named in cut.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_ids": {
                        "type": "array",
                        "items": { "type": "string" }
                    }
                }
            }
        }));
        tools.push(json!({
            "name": "read_helper",
            "description": "Read more of what one finished helper left. Without a path you get its report and list of changed files, with a path that file's diff. When next_offset is not null, pass it as offset to read on.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "path": { "type": "string" },
                    "offset": { "type": "integer", "minimum": 0 }
                },
                "required": ["task_id"]
            }
        }));
        tools.push(json!({
            "name": "take_changes",
            "description": "Apply a finished helper's changes to your own copy of the project, all or nothing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" }
                },
                "required": ["task_id"]
            }
        }));
    }
    json!({ "tools": tools })
}

/// Answers one MCP message, or None for notifications.
fn answer(
    message: &Value,
    offers: Offers,
    ask: &dyn Fn(&str, &Value) -> Answer,
    nagi: &dyn Fn(&str, &Value) -> std::result::Result<Reply, String>,
) -> Option<Value> {
    let id = message.get("id")?.clone();
    let result = match message["method"].as_str().unwrap_or("") {
        "initialize" => json!({
            "protocolVersion": message["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "nagi", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => tool_list(offers),
        "tools/call" => {
            let tool = message["params"]["name"].as_str().unwrap_or("approve");
            let args = &message["params"]["arguments"];
            match tool {
                "approve" => {
                    let name = args["tool_name"].as_str().unwrap_or("Unknown tool");
                    let decision = match ask(name, &args["input"]) {
                        Answer::Updated(input) => json!({"behavior":"allow","updatedInput":input}),
                        Answer::Allow => {
                            json!({ "behavior": "allow", "updatedInput": args["input"] })
                        }
                        Answer::Refuse(said) => json!({
                            "behavior": "deny",
                            "message": said.map_or(REFUSED.into(), |said| instead(&said))
                        }),
                    };
                    json!({ "content": [{ "type": "text", "text": decision.to_string() }] })
                }
                tool if HELPER_TOOLS.contains(&tool) || pages::is_one(tool) => {
                    let reply = match pages::is_one(tool) {
                        true if !offers.pages => Err(NO_PAGES.into()),
                        false if !offers.helpers => {
                            Err("Delegation is not allowed for this run.".into())
                        }
                        _ => nagi(tool, args),
                    };
                    let failed = reply.is_err();
                    let reply = reply.unwrap_or_else(Reply::from);
                    let mut content = vec![json!({ "type": "text", "text": reply.text })];
                    content.extend(reply.picture.map(
                        |data| json!({ "type": "image", "data": data, "mimeType": "image/jpeg" }),
                    ));
                    json!({ "content": content, "isError": failed })
                }
                _ => json!({
                    "content": [{ "type": "text", "text": "Unknown tool." }],
                    "isError": true
                }),
            }
        }
        _ => {
            return Some(json!({
                "jsonrpc": "2.0", "id": id,
                "error": { "code": -32601, "message": "Method not found" }
            }))
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// Runs as the MCP server until the agent closes its input.
/// Each call runs on its own thread and writes to stdout are serialized, so a
/// blocking `wait_for_helpers` never blocks an approval or another tool call.
pub fn run_bridge() {
    let address = std::env::var(ADDRESS).unwrap_or_default();
    let token = std::env::var(TOKEN).unwrap_or_default();
    let offered = |name: &str| std::env::var(name).ok().as_deref() == Some("1");
    let offers = Offers {
        helpers: offered(HELPERS),
        pages: offered(PAGES),
    };
    run_bridge_io(
        std::io::stdin().lock(),
        std::io::stdout(),
        address,
        token,
        offers,
    );
}

pub(crate) fn run_bridge_io<R: BufRead, W: Write + Send + 'static>(
    reader: R,
    writer: W,
    address: String,
    token: String,
    offers: Offers,
) {
    let address = Arc::new(address);
    let token = Arc::new(token);
    let out = Arc::new(Mutex::new(writer));
    let mut handles = Vec::new();
    for line in reader.lines().map_while(|l| l.ok()) {
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if message.get("id").is_none() {
            continue;
        }
        let (address, token, out) = (address.clone(), token.clone(), out.clone());
        handles.push(std::thread::spawn(move || {
            let ask = |name: &str, input: &Value| {
                relay(&address, &token, name, input).unwrap_or(Answer::Refuse(None))
            };
            let nagi = RefCell::new(None);
            let helper = |kind: &str, input: &Value| {
                let (reply, stream) = relay_helper(&address, &token, kind, input)?;
                nagi.replace(Some(stream));
                Ok(reply)
            };
            let Some(reply) = answer(&message, offers, &ask, &helper) else {
                return;
            };
            let passed_on = {
                let mut w = out.lock().unwrap_or_else(|e| e.into_inner());
                writeln!(w, "{reply}").and_then(|_| w.flush())
            };
            if let (Ok(()), Some(mut nagi)) = (passed_on, nagi.take()) {
                let _ = writeln!(nagi, "{}", json!({ "received": true }));
            }
        }));
    }
    for h in handles {
        let _ = h.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn call(ask: &dyn Fn(&str, &Value) -> Answer) -> Value {
        let message = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "approve",
            "arguments": { "tool_name": "Bash", "input": { "command": "npm test" } }
        }});
        let no_helper = |_: &str, _: &Value| Err("no".into());
        let reply = answer(&message, Offers::default(), ask, &no_helper).unwrap();
        let text = reply["result"]["content"][0]["text"].as_str().unwrap();
        serde_json::from_str(text).unwrap()
    }

    fn told(l: &Listener, kind: &str, input: Value) -> std::result::Result<String, String> {
        relay_helper(&l.address.to_string(), &l.token, kind, &input).map(|(reply, _)| reply.text)
    }

    #[derive(Clone, Default)]
    struct Written(Arc<Mutex<Vec<u8>>>);
    impl Write for Written {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// Everything the bridge writes when the agent makes these tool calls.
    fn bridged(l: &Listener, writer: impl Write + Send + 'static, calls: &[(&str, Value)]) {
        let lines: String = calls
            .iter()
            .enumerate()
            .map(|(n, (tool, input))| {
                let params = json!({ "name": tool, "arguments": input });
                json!({ "jsonrpc": "2.0", "id": n + 1, "method": "tools/call", "params": params })
                    .to_string()
                    + "\n"
            })
            .collect();
        run_bridge_io(
            std::io::Cursor::new(lines),
            writer,
            l.address.to_string(),
            l.token.clone(),
            Offers {
                helpers: true,
                pages: true,
            },
        );
    }

    #[test]
    fn a_persons_answer_reaches_the_agent() {
        let ask = |q: Question| match &*q.name {
            "Bash" if q.input["command"] == "npm test" => Answer::Allow,
            "Bash" => Answer::Refuse(None),
            _ => Answer::Refuse(Some("Use the test script".into())),
        };
        let l = Listener::start(ask, None, None).unwrap();
        let address = l.address.to_string();
        let yes = call(&|n, i| relay(&address, &l.token, n, i).unwrap());
        assert_eq!(yes["behavior"], "allow");
        assert_eq!(yes["updatedInput"]["command"], "npm test");
        let no = call(&|n, _| relay(&address, &l.token, n, &json!({})).unwrap());
        assert_eq!(
            (&no["behavior"], &no["message"]),
            (&json!("deny"), &json!(REFUSED))
        );
        let instead = call(&|_, i| relay(&address, &l.token, "Write", i).unwrap());
        assert_eq!(instead["behavior"], "deny");
        let said = instead["message"].as_str().unwrap();
        assert!(said.ends_with("They say: Use the test script"), "{said}");
    }

    #[test]
    fn a_wrong_token_or_missing_app_is_a_refusal() {
        let l = Listener::start(|_| Answer::Allow, None, None).unwrap();
        let input = json!({});
        assert_eq!(relay(&l.address.to_string(), "guess", "Bash", &input), None);
        assert_eq!(relay("127.0.0.1:1", "x", "Bash", &input), None);
    }

    #[test]
    fn a_silent_connection_does_not_hold_up_the_next_question() {
        let l = Listener::start(|_| Answer::Allow, None, None).unwrap();
        let _silent = TcpStream::connect(l.address).unwrap();
        let start = std::time::Instant::now();
        let answer = relay(&l.address.to_string(), &l.token, "Bash", &json!({}));
        assert_eq!(answer, Some(Answer::Allow));
        assert!(start.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn dropping_a_listener_stops_it() {
        let l = Listener::start(|_| Answer::Allow, None, None).unwrap();
        let (address, token) = (l.address.to_string(), l.token.clone());
        drop(l);
        assert_eq!(relay(&address, &token, "Bash", &json!({})), None);
    }

    #[test]
    fn notifications_get_no_reply() {
        let n = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        let no_helper = |_: &str, _: &Value| Err("no".into());
        assert!(answer(&n, Offers::default(), &|_, _| Answer::Allow, &no_helper).is_none());
    }

    #[test]
    fn a_run_without_helpers_is_refused_every_helper_tool_even_with_its_token() {
        let l = Listener::start(|_| Answer::Allow, None, None).unwrap();
        for tool in HELPER_TOOLS {
            assert!(told(&l, tool, json!({ "task_id": "x" })).is_err(), "{tool}");
        }
        let names = |helpers| -> Vec<String> {
            tool_list(helpers)["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["name"].as_str().unwrap().into())
                .collect()
        };
        assert_eq!(names(Offers::default()), ["approve"]);
        let helpers = Offers {
            helpers: true,
            ..Offers::default()
        };
        assert_eq!(names(helpers)[1..], HELPER_TOOLS);
    }

    #[test]
    fn a_question_is_answered_while_the_lead_waits_for_helpers() {
        let (tell, asked) = mpsc::channel::<()>();
        let asked = Mutex::new(asked);
        let tell = Mutex::new(tell);
        let handler: HelperHandler = Arc::new(move |call| match call {
            HelperCall::WaitForHelpers { .. } => asked
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .map(|()| "waited".to_string().into())
                .map_err(|_| "The question never came.".into()),
            _ => Err("unexpected".into()),
        });
        let l = Listener::start(
            move |_| {
                tell.lock().unwrap().send(()).unwrap();
                Answer::Allow
            },
            Some(handler),
            None,
        )
        .unwrap();
        // The first call only returns once the second has been answered.
        let written = Written::default();
        let question = json!({ "tool_name": "Bash", "input": { "command": "ok" } });
        bridged(
            &l,
            written.clone(),
            &[("wait_for_helpers", json!({})), ("approve", question)],
        );
        let output = String::from_utf8(written.0.lock().unwrap().clone()).unwrap();
        let mut replies: Vec<Value> = output
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        replies.sort_by_key(|r| r["id"].as_u64());
        let text = |n: usize| replies[n]["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(replies.len(), 2);
        assert_eq!(text(0), "waited");
        assert!(text(1).contains("\"allow\""));
    }

    #[test]
    fn a_page_comes_back_with_its_picture_and_only_to_a_run_that_has_one() {
        let pages: PageHandler = Arc::new(|tool, input| {
            assert_eq!((tool, &input["offset"]), ("browser_read", &json!(3)));
            Ok(Reply {
                picture: Some("AAAA".into()),
                ..Reply::from("read".to_string())
            })
        });
        let l = Listener::start(|_| Answer::Allow, None, Some(pages)).unwrap();
        let written = Written::default();
        bridged(
            &l,
            written.clone(),
            &[("browser_read", json!({ "offset": 3 }))],
        );
        let output = String::from_utf8(written.0.lock().unwrap().clone()).unwrap();
        let reply: Value = serde_json::from_str(&output).unwrap();
        let content = &reply["result"]["content"];
        assert_eq!(
            (&content[0]["text"], &content[1]["data"]),
            (&json!("read"), &json!("AAAA"))
        );
        assert!(told(&l, "delegate", json!({})).is_err());

        let without = Listener::start(|_| Answer::Allow, None, None).unwrap();
        assert_eq!(
            told(&without, "browser_read", json!({})),
            Err(NO_PAGES.into())
        );
        let offered = |pages| {
            tool_list(Offers {
                helpers: false,
                pages,
            })["tools"]
                .to_string()
        };
        assert!(!offered(false).contains("browser_"));
        assert!(offered(true).contains("browser_open"));
    }

    #[test]
    fn a_report_counts_as_delivered_only_once_the_agent_has_it() {
        struct Closed;
        impl Write for Closed {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (tell, delivered) = mpsc::channel();
        let tell = Mutex::new(tell);
        let handler: HelperHandler = Arc::new(move |_| {
            let tell = tell.lock().unwrap().clone();
            Ok(Reply {
                picture: None,
                text: "report".into(),
                delivered: Some(Box::new(move || tell.send(()).unwrap())),
            })
        });
        let l = Listener::start(|_| Answer::Allow, Some(handler), None).unwrap();
        bridged(&l, Closed, &[("wait_for_helpers", json!({}))]);
        assert!(delivered.recv_timeout(Duration::from_millis(300)).is_err());
        bridged(&l, Written::default(), &[("wait_for_helpers", json!({}))]);
        assert!(delivered.recv_timeout(Duration::from_secs(5)).is_ok());
    }
}
