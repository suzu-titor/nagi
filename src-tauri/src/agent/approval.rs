//! Permission prompts and lead-to-helper delegation over one MCP bridge.
//!
//! Claude Code talks to a second copy of Nagi (`nagi --approval-bridge`) over
//! stdio. That copy relays each request over an authenticated loopback socket
//! to the running app. Anything that goes wrong is a refusal. Helper tools are
//! enforced in the app listener, never just in the bridge.
use crate::error::Result;
use serde_json::{json, Value};
use std::{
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
pub const TAKE_TOOL: &str = "mcp__nagi__take_changes";

const ADDRESS: &str = "NAGI_APPROVAL_ADDRESS";
const TOKEN: &str = "NAGI_APPROVAL_TOKEN";
const HELPERS: &str = "NAGI_APPROVAL_HELPERS";
const MAX_LINE: u64 = 2 * 1024 * 1024;

#[derive(Debug)]
pub struct Question {
    pub name: String,
    pub input: Value,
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
    TakeChanges {
        task_id: String,
    },
}

pub type HelperHandler =
    Arc<dyn Fn(HelperCall) -> std::result::Result<String, String> + Send + Sync>;

/// Listens for one run. Dropping it stops the listener thread automatically.
pub struct Listener {
    pub address: SocketAddr,
    pub token: String,
    has_helpers: bool,
    stopped: AtomicBool,
}

impl Listener {
    /// `ask` blocks until the person answers and returns whether to allow.
    pub fn start(ask: impl Fn(Question) -> bool + Send + Sync + 'static) -> Result<Self> {
        Self::start_with_helpers(ask, None)
    }

    /// Starts a listener that optionally handles lead delegation calls.
    /// When `helpers` is `None`, any delegation message is refused even with a valid token.
    pub fn start_with_helpers(
        ask: impl Fn(Question) -> bool + Send + Sync + 'static,
        helpers: Option<HelperHandler>,
    ) -> Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = socket.local_addr()?;
        // Two random UUIDs: 244 bits, never written to disk or logs by Nagi.
        let token = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
        let expected = token.clone();
        let has_helpers = helpers.is_some();
        let ask = Arc::new(ask);
        std::thread::spawn(move || {
            for stream in socket.incoming().flatten() {
                let mut reader = BufReader::new(stream).take(MAX_LINE);
                let _ = reader
                    .get_ref()
                    .get_ref()
                    .set_read_timeout(Some(Duration::from_secs(5)));
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if v["token"] != expected.as_str() {
                    continue;
                }
                if v["stop"] == true {
                    break;
                }
                let mut stream = reader.into_inner().into_inner();
                let ask = ask.clone();
                let helpers = helpers.clone();
                std::thread::spawn(move || {
                    let kind = v["kind"].as_str().unwrap_or("approve");
                    let reply = match kind {
                        "approve" => {
                            let allow = ask(Question {
                                name: v["name"].as_str().unwrap_or("Unknown tool").into(),
                                input: v["input"].clone(),
                            });
                            json!({ "allow": allow })
                        }
                        "delegate" | "wait_for_helpers" | "take_changes" => {
                            handle_helper_request(kind, &v["input"], helpers.as_ref())
                        }
                        _ => json!({ "ok": false, "error": "Unknown request." }),
                    };
                    let _ = writeln!(stream, "{reply}");
                });
            }
        });
        Ok(Self {
            address,
            token,
            has_helpers,
            stopped: AtomicBool::new(false),
        })
    }

    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Ok(mut s) = TcpStream::connect_timeout(&self.address, Duration::from_secs(1)) {
            let _ = writeln!(s, "{}", json!({ "token": self.token, "stop": true }));
        }
    }

    /// Environment for the agent process. Its MCP child inherits it, which
    /// keeps the token off the command line.
    pub fn env(&self) -> [(&'static str, String); 3] {
        [
            (ADDRESS, self.address.to_string()),
            (TOKEN, self.token.clone()),
            (
                HELPERS,
                if self.has_helpers { "1" } else { "0" }.to_string(),
            ),
        ]
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop();
    }
}

fn handle_helper_request(kind: &str, input: &Value, handler: Option<&HelperHandler>) -> Value {
    let Some(handler) = handler else {
        return json!({ "ok": false, "error": "Delegation is not allowed for this run." });
    };
    let call = match kind {
        "delegate" => HelperCall::Delegate {
            title: input["title"].as_str().unwrap_or("").into(),
            task: input["task"].as_str().unwrap_or("").into(),
            include_my_changes: input["include_my_changes"].as_bool().unwrap_or(false),
        },
        "wait_for_helpers" => {
            let task_ids = input["task_ids"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            HelperCall::WaitForHelpers { task_ids }
        }
        "take_changes" => HelperCall::TakeChanges {
            task_id: input["task_id"].as_str().unwrap_or("").into(),
        },
        _ => return json!({ "ok": false, "error": "Unknown helper call." }),
    };
    match handler(call) {
        Ok(text) => json!({ "ok": true, "text": text }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

pub fn mcp_config(exe: &str) -> String {
    json!({ "mcpServers": { "nagi": { "type": "stdio", "command": exe, "args": [FLAG] } } })
        .to_string()
}

fn relay(address: &str, token: &str, name: &str, input: &Value) -> Option<bool> {
    let mut stream = TcpStream::connect(address).ok()?;
    writeln!(
        stream,
        "{}",
        json!({ "token": token, "kind": "approve", "name": name, "input": input })
    )
    .ok()?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).ok()?;
    serde_json::from_str::<Value>(&line).ok()?["allow"].as_bool()
}

pub(crate) fn relay_helper(
    address: &str,
    token: &str,
    kind: &str,
    input: &Value,
) -> std::result::Result<String, String> {
    let mut stream = TcpStream::connect(address)
        .map_err(|_| "Could not reach Nagi.".to_string())?;
    writeln!(
        stream,
        "{}",
        json!({ "token": token, "kind": kind, "input": input })
    )
    .map_err(|_| "Could not send request to Nagi.".to_string())?;
    let mut line = String::new();
    BufReader::new(stream)
        .read_line(&mut line)
        .map_err(|_| "Nagi closed the connection.".to_string())?;
    let v = serde_json::from_str::<Value>(&line)
        .map_err(|_| "Nagi returned an unreadable reply.".to_string())?;
    if v["ok"] == true {
        Ok(v["text"].as_str().unwrap_or("").into())
    } else {
        Err(v["error"]
            .as_str()
            .unwrap_or("The request was refused.")
            .into())
    }
}

fn tool_list(helpers: bool) -> Value {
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
    if helpers {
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
            "description": "Wait for helpers to finish and return each helper's state, report, changed files and diff.",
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
    helpers: bool,
    ask: &(dyn Fn(&str, &Value) -> bool + Send + Sync),
    helper: &(dyn Fn(&str, &Value) -> std::result::Result<String, String> + Send + Sync),
) -> Option<Value> {
    let id = message.get("id")?.clone();
    let result = match message["method"].as_str().unwrap_or("") {
        "initialize" => json!({
            "protocolVersion": message["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "nagi", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => tool_list(helpers),
        "tools/call" => {
            let tool = message["params"]["name"].as_str().unwrap_or("approve");
            let args = &message["params"]["arguments"];
            match tool {
                "approve" => {
                    let name = args["tool_name"].as_str().unwrap_or("Unknown tool");
                    let decision = if ask(name, &args["input"]) {
                        json!({ "behavior": "allow", "updatedInput": args["input"] })
                    } else {
                        json!({ "behavior": "deny", "message": "The person using Nagi refused this." })
                    };
                    json!({ "content": [{ "type": "text", "text": decision.to_string() }] })
                }
                "delegate" | "wait_for_helpers" | "take_changes" => {
                    if !helpers {
                        json!({
                            "content": [{ "type": "text", "text": "Delegation is not allowed for this run." }],
                            "isError": true
                        })
                    } else {
                        match helper(tool, args) {
                            Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
                            Err(err) => json!({
                                "content": [{ "type": "text", "text": err }],
                                "isError": true
                            }),
                        }
                    }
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
    let helpers = std::env::var(HELPERS).ok().as_deref() == Some("1");
    run_bridge_io(
        std::io::stdin().lock(),
        std::io::stdout(),
        address,
        token,
        helpers,
    );
}

pub(crate) fn run_bridge_io<R: BufRead, W: Write + Send + 'static>(
    reader: R,
    writer: W,
    address: String,
    token: String,
    helpers: bool,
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
                relay(&address, &token, name, input).unwrap_or(false)
            };
            let helper = |kind: &str, input: &Value| relay_helper(&address, &token, kind, input);
            if let Some(reply) = answer(&message, helpers, &ask, &helper) {
                let mut w = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = writeln!(w, "{reply}").and_then(|_| w.flush());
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

    fn call(ask: &(dyn Fn(&str, &Value) -> bool + Send + Sync)) -> Value {
        let message = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "approve",
            "arguments": { "tool_name": "Bash", "input": { "command": "npm test" } }
        }});
        let no_helper = |_: &str, _: &Value| Err("no".into());
        let reply = answer(&message, false, ask, &no_helper).unwrap();
        let text = reply["result"]["content"][0]["text"].as_str().unwrap();
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn a_persons_answer_reaches_the_agent() {
        let l = Listener::start(|q| q.name == "Bash" && q.input["command"] == "npm test").unwrap();
        let address = l.address.to_string();
        let yes = call(&|n, i| relay(&address, &l.token, n, i).unwrap_or(false));
        assert_eq!(yes["behavior"], "allow");
        assert_eq!(yes["updatedInput"]["command"], "npm test");
        let no = call(&|_, i| relay(&address, &l.token, "Write", i).unwrap_or(false));
        assert_eq!(no["behavior"], "deny");
        l.stop();
    }

    #[test]
    fn a_wrong_token_or_missing_app_is_a_refusal() {
        let l = Listener::start(|_| true).unwrap();
        let input = json!({});
        assert_eq!(relay(&l.address.to_string(), "guess", "Bash", &input), None);
        l.stop();
        assert_eq!(relay("127.0.0.1:1", "x", "Bash", &input), None);
    }

    #[test]
    fn dropping_a_listener_stops_it() {
        let l = Listener::start(|_| true).unwrap();
        let address = l.address.to_string();
        let token = l.token.clone();
        drop(l);
        let input = json!({});
        assert_eq!(relay(&address, &token, "Bash", &input), None);
    }

    #[test]
    fn notifications_get_no_reply() {
        let n = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        let no_helper = |_: &str, _: &Value| Err("no".into());
        assert!(answer(&n, false, &|_, _| true, &no_helper).is_none());
    }

    #[test]
    fn listener_without_helpers_refuses_delegation_even_with_valid_token() {
        let l = Listener::start(|_| true).unwrap();
        let address = l.address.to_string();
        for (kind, input) in [
            ("delegate", json!({ "title": "sub", "task": "do work" })),
            ("wait_for_helpers", json!({ "task_ids": [] })),
            ("take_changes", json!({ "task_id": "x" })),
        ] {
            let res = relay_helper(&address, &l.token, kind, &input);
            assert!(res.is_err(), "{kind} should be refused without helpers");
        }
        let list = tool_list(false);
        assert_eq!(list["tools"].as_array().unwrap().len(), 1);
        let list_with = tool_list(true);
        assert_eq!(list_with["tools"].as_array().unwrap().len(), 4);
        l.stop();
    }

    #[test]
    fn run_bridge_io_answers_concurrent_calls_without_blocking() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let rx = Arc::new(Mutex::new(rx));
        let tx = Arc::new(Mutex::new(tx));
        let helper_rx = rx.clone();
        let handler: HelperHandler = Arc::new(move |call| match call {
            HelperCall::WaitForHelpers { .. } => {
                let _ = helper_rx
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5));
                Ok("waited".into())
            }
            _ => Err("unexpected".into()),
        });
        let ask_tx = tx.clone();
        let l = Listener::start_with_helpers(
            move |_| {
                let _ = ask_tx.lock().unwrap().send(());
                true
            },
            Some(handler),
        )
        .unwrap();

        // Send wait_for_helpers (id 1) BEFORE approve (id 2) over one bridge stream.
        // Call 1 blocks until call 2 runs, proving run_bridge handles calls concurrently.
        let req1 = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "wait_for_helpers", "arguments": {} }
        });
        let req2 = json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": { "name": "approve", "arguments": { "tool_name": "Bash", "input": { "command": "ok" } } }
        });
        let input = format!("{req1}\n{req2}\n");
        let buf = Arc::new(Mutex::new(Vec::<u8>::new()));
        struct SharedBuf(Arc<Mutex<Vec<u8>>>);
        impl Write for SharedBuf {
            fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(data);
                Ok(data.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        run_bridge_io(
            std::io::Cursor::new(input),
            SharedBuf(buf.clone()),
            l.address.to_string(),
            l.token.clone(),
            true,
        );
        l.stop();
        let output = String::from_utf8(buf.lock().unwrap().clone()).unwrap();
        let replies: Vec<Value> = output
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(replies.len(), 2);
        assert!(replies.iter().any(|r| r["id"] == 1
            && r["result"]["content"][0]["text"] == "waited"));
        assert!(replies.iter().any(|r| r["id"] == 2
            && r["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("\"allow\"")));
    }

    #[test]
    fn listener_handles_approval_while_wait_for_helpers_blocks() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let rx = Arc::new(Mutex::new(rx));
        let tx = Arc::new(Mutex::new(tx));
        let helper_rx = rx.clone();
        let handler: HelperHandler = Arc::new(move |call| match call {
            HelperCall::WaitForHelpers { .. } => {
                let _ = helper_rx
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5));
                Ok("done".into())
            }
            _ => Err("unexpected".into()),
        });
        let ask_tx = tx.clone();
        let l = Listener::start_with_helpers(
            move |_| {
                let _ = ask_tx.lock().unwrap().send(());
                true
            },
            Some(handler),
        )
        .unwrap();
        let addr1 = l.address.to_string();
        let tok1 = l.token.clone();
        let waiting = std::thread::spawn(move || {
            relay_helper(&addr1, &tok1, "wait_for_helpers", &json!({}))
        });
        // While wait_for_helpers is blocked on the listener, an approval call still succeeds and unblocks it.
        assert_eq!(
            relay(&l.address.to_string(), &l.token, "Bash", &json!({})),
            Some(true)
        );
        assert_eq!(waiting.join().unwrap(), Ok("done".into()));
        l.stop();
    }
}
