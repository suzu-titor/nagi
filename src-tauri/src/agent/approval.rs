//! Permission prompts. Claude Code asks an MCP tool whether it may do
//! something. Nagi starts a second copy of itself as that MCP server
//! (`nagi --approval-bridge`). The copy only relays the question over a
//! loopback socket to the running app, where a person answers it. Anything
//! that goes wrong is a refusal.
use crate::error::Result;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub const FLAG: &str = "--approval-bridge";
pub const TOOL: &str = "mcp__nagi__approve";
const ADDRESS: &str = "NAGI_APPROVAL_ADDRESS";
const TOKEN: &str = "NAGI_APPROVAL_TOKEN";
const MAX_LINE: u64 = 2 * 1024 * 1024;

#[derive(Debug)]
pub struct Question {
    pub name: String,
    pub input: Value,
}

/// Listens for one run. Dropping it stops the listener thread automatically.
pub struct Listener {
    pub address: SocketAddr,
    pub token: String,
    stopped: AtomicBool,
}

impl Listener {
    /// `ask` blocks until the person answers and returns whether to allow.
    pub fn start(ask: impl Fn(Question) -> bool + Send + Sync + 'static) -> Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = socket.local_addr()?;
        // Two random UUIDs: 244 bits, never written to disk or logs by Nagi.
        let token = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
        let expected = token.clone();
        let ask = std::sync::Arc::new(ask);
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
                std::thread::spawn(move || {
                    let allow = ask(Question {
                        name: v["name"].as_str().unwrap_or("Unknown tool").into(),
                        input: v["input"].clone(),
                    });
                    let _ = writeln!(stream, "{}", json!({ "allow": allow }));
                });
            }
        });
        Ok(Self {
            address,
            token,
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
    pub fn env(&self) -> [(&'static str, String); 2] {
        [
            (ADDRESS, self.address.to_string()),
            (TOKEN, self.token.clone()),
        ]
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop();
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
        json!({ "token": token, "name": name, "input": input })
    )
    .ok()?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).ok()?;
    serde_json::from_str::<Value>(&line).ok()?["allow"].as_bool()
}

/// Answers one MCP message, or None for notifications.
fn answer(message: &Value, ask: &dyn Fn(&str, &Value) -> bool) -> Option<Value> {
    let id = message.get("id")?.clone();
    let result = match message["method"].as_str().unwrap_or("") {
        "initialize" => json!({
            "protocolVersion": message["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "nagi", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": [{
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
        }]}),
        "tools/call" => {
            let args = &message["params"]["arguments"];
            let name = args["tool_name"].as_str().unwrap_or("Unknown tool");
            let decision = if ask(name, &args["input"]) {
                json!({ "behavior": "allow", "updatedInput": args["input"] })
            } else {
                json!({ "behavior": "deny", "message": "The person using Nagi refused this." })
            };
            json!({ "content": [{ "type": "text", "text": decision.to_string() }] })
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
pub fn run_bridge() {
    let address = std::env::var(ADDRESS).unwrap_or_default();
    let token = std::env::var(TOKEN).unwrap_or_default();
    let ask = |name: &str, input: &Value| relay(&address, &token, name, input).unwrap_or(false);
    let mut out = std::io::stdout();
    for line in std::io::stdin().lock().lines().map_while(|l| l.ok()) {
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(reply) = answer(&message, &ask) {
            if writeln!(out, "{reply}").and_then(|_| out.flush()).is_err() {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(ask: &dyn Fn(&str, &Value) -> bool) -> Value {
        let message = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "approve",
            "arguments": { "tool_name": "Bash", "input": { "command": "npm test" } }
        }});
        let reply = answer(&message, ask).unwrap();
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
        assert!(answer(&n, &|_, _| true).is_none());
    }
}
