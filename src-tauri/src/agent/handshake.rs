//! Asks a tool server what it can do, the way an agent would when a build starts: it greets
//! the server and has it list its tools. No tool is used.
use super::{
    quiet,
    session::Pipe,
    tools::{Ready, Start},
};
use crate::error::{AppError, Result};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// A first start may have to download the server.
const PATIENCE: Duration = Duration::from_secs(if cfg!(test) { 5 } else { 45 });
const VERSION: &str = "2025-06-18";
const MOST_BYTES: usize = 4 * 1024 * 1024;
const MOST_TOOLS: usize = 500;

fn failed(why: impl Into<String>) -> AppError {
    AppError::Unavailable(why.into())
}
fn silent() -> AppError {
    failed("It did not answer in time. Check that this is a tool server, then test it again.")
}

fn hello() -> Value {
    let client = json!({"name":"nagi","title":"Nagi","version":env!("CARGO_PKG_VERSION")});
    json!({"jsonrpc":"2.0","id":1,"method":"initialize",
        "params":{"protocolVersion":VERSION,"capabilities":{},"clientInfo":client}})
}
fn begun() -> Value {
    json!({"jsonrpc":"2.0","method":"notifications/initialized"})
}
fn list() -> Value {
    json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
}

/// What it answered to the request with this number. An error of its own is said as it is.
fn answer(frame: &Value, id: u64) -> Option<Result<Value>> {
    if frame["id"] != id || frame["method"].is_string() {
        return None;
    }
    if frame["error"].is_object() {
        let said = frame["error"]["message"].as_str().unwrap_or("an error");
        return Some(Err(failed(format!(
            "It answered: {}",
            super::protocol::clip(said)
        ))));
    }
    Some(Ok(frame["result"].clone()))
}

fn names(said: &Value) -> Vec<String> {
    let tools = said["tools"].as_array().into_iter().flatten();
    let names = tools.filter_map(|t| t["name"].as_str());
    names.take(MOST_TOOLS).map(super::protocol::clip).collect()
}

/// The names of the tools it offers.
pub(super) async fn tools_of(server: Ready, folder: PathBuf) -> Result<Vec<String>> {
    match &server.start {
        Start::Command(..) => {
            let asked = move || through_pipe(&server, &folder);
            tauri::async_runtime::spawn_blocking(asked)
                .await
                .map_err(|_| silent())?
        }
        Start::Address(url) => over_network(url, &server).await,
    }
}

/* A program ---------------------------------------------------------------- */

fn through_pipe(server: &Ready, folder: &Path) -> Result<Vec<String>> {
    let Start::Command(program, args) = &server.start else {
        return Err(silent());
    };
    let mut command = quiet(program);
    command.args(args).envs(&server.values);
    let pipe = Pipe::start(command, folder)
        .map_err(|e| failed(format!("It could not be started: {e}")))?;
    let end = Instant::now() + PATIENCE;
    let wait = |id: u64| loop {
        let left = end
            .checked_duration_since(Instant::now())
            .ok_or_else(silent)?;
        let line = match pipe.next_within(left) {
            None => return Err(silent()),
            Some(Ok(line)) => line,
            Some(Err(said)) if said.trim().is_empty() => {
                return Err(failed("It stopped right after it was started."))
            }
            Some(Err(said)) => {
                return Err(failed(format!(
                    "It stopped right after it was started and said: {}",
                    super::protocol::clip(said.trim())
                )))
            }
        };
        let frame: Value = serde_json::from_str(&line).unwrap_or_default();
        if let Some(said) = answer(&frame, id) {
            return said;
        }
    };
    pipe.send(hello())?;
    wait(1)?;
    pipe.send(begun())?;
    pipe.send(list())?;
    Ok(names(&wait(2)?))
}

/* An address ---------------------------------------------------------------- */

struct Line<'a> {
    client: reqwest::Client,
    url: &'a str,
    server: &'a Ready,
    /// The server may give one with its first answer.
    session: Option<String>,
}

impl Line<'_> {
    async fn send(&mut self, frame: &Value) -> Result<reqwest::Response> {
        let mut request = self
            .client
            .post(self.url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", VERSION);
        for (name, value) in &self.server.values {
            request = request.header(name, value);
        }
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", session);
        }
        let sent = request.body(frame.to_string()).send().await;
        let said = sent.map_err(|e| {
            if e.is_timeout() {
                silent()
            } else {
                failed("Nagi can't reach that address. Check it, and that the server is running.")
            }
        })?;
        if let Some(session) = said.headers().get("mcp-session-id") {
            self.session = session.to_str().ok().map(Into::into);
        }
        match said.status().as_u16() {
            200..=299 => Ok(said),
            300..=399 => Err(failed(
                "That address leads to another one. Enter the final address.",
            )),
            401 | 403 => Err(failed(
                "It wants to know who you are. Add a header with your key, such as Authorization.",
            )),
            404 | 405 => Err(failed("There is no tool server at that address.")),
            code => Err(failed(format!("It answered with error {code}."))),
        }
    }

    /// The answer comes as it is, or as an event among others.
    async fn ask(&mut self, frame: &Value, id: u64) -> Result<Value> {
        let mut said = self.send(frame).await?;
        let kind = said.headers().get("content-type");
        let events = kind
            .and_then(|k| k.to_str().ok())
            .is_some_and(|k| k.starts_with("text/event-stream"));
        let mut bytes = Vec::new();
        while let Some(part) = said.chunk().await.map_err(|_| silent())? {
            bytes.extend_from_slice(&part);
            if bytes.len() > MOST_BYTES {
                return Err(failed("Its answer is too long."));
            }
            if events {
                if let Some(found) = in_events(&bytes, id) {
                    return found;
                }
            }
        }
        let whole = if events {
            in_events(&bytes, id)
        } else {
            answer(&serde_json::from_slice(&bytes).unwrap_or_default(), id)
        };
        whole.unwrap_or_else(|| Err(failed("There is no tool server at that address.")))
    }
}

/// Looks through the events that arrived whole.
fn in_events(bytes: &[u8], id: u64) -> Option<Result<Value>> {
    let text = String::from_utf8_lossy(bytes).replace("\r\n", "\n");
    let whole = text.rfind("\n\n").map(|end| &text[..end])?;
    whole.split("\n\n").find_map(|event| {
        let data: Vec<&str> = event
            .lines()
            .filter_map(|l| l.strip_prefix("data:"))
            .map(|l| l.strip_prefix(' ').unwrap_or(l))
            .collect();
        let frame = serde_json::from_str(&data.join("\n")).unwrap_or_default();
        answer(&frame, id)
    })
}

async fn over_network(url: &str, server: &Ready) -> Result<Vec<String>> {
    let client = reqwest::Client::builder()
        .user_agent("Nagi")
        // A key must not follow to another place.
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(PATIENCE)
        .build()
        .map_err(|_| silent())?;
    let mut line = Line {
        client,
        url,
        server,
        session: None,
    };
    line.ask(&hello(), 1).await?;
    line.send(&begun()).await?;
    Ok(names(&line.ask(&list(), 2).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };

    fn at(start: Start) -> Ready {
        Ready {
            name: "tide".into(),
            start,
            values: [("X-Key".to_string(), "secret".to_string())].into(),
        }
    }

    /// Answers each request in turn, and gives back what it was sent.
    fn serve(answers: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let served = std::thread::spawn(move || {
            let answers = answers.into_iter();
            answers
                .map(|said| {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let (mut head, mut long) = (String::new(), 0);
                    loop {
                        let mut line = String::new();
                        reader.read_line(&mut line).unwrap();
                        let lower = line.to_lowercase();
                        if let Some(n) = lower.strip_prefix("content-length:") {
                            long = n.trim().parse().unwrap();
                        }
                        if line.trim().is_empty() {
                            break;
                        }
                        head += &lower;
                    }
                    let mut body = vec![0; long];
                    reader.read_exact(&mut body).unwrap();
                    stream.write_all(said.as_bytes()).unwrap();
                    head + &String::from_utf8(body).unwrap()
                })
                .collect()
        });
        (url, served)
    }

    fn ok(kind: &str, more: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\n{more}Connection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
    }

    fn ask(server: Ready) -> Result<Vec<String>> {
        tauri::async_runtime::block_on(tools_of(server, std::env::temp_dir()))
    }

    #[test]
    fn a_server_at_an_address_lists_its_tools() {
        let first = json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":VERSION}});
        let last =
            json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"look"},{"name":"go"}]}});
        let (url, served) = serve(vec![
            ok(
                "application/json",
                "Mcp-Session-Id: abc\r\n",
                &first.to_string(),
            ),
            "HTTP/1.1 202 Accepted\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".into(),
            ok(
                "text/event-stream",
                "",
                &format!("event: message\ndata: {{\"method\":\"log\"}}\n\ndata: {last}\n\n"),
            ),
        ]);
        assert_eq!(ask(at(Start::Address(url))).unwrap(), ["look", "go"]);
        let heard = served.join().unwrap();
        assert!(heard.iter().all(|h| h.contains("x-key: secret")));
        assert!(heard[2].contains("mcp-session-id: abc") && heard[2].contains("tools/list"));
    }

    #[test]
    fn a_server_that_refuses_says_what_to_do() {
        let no = "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let (url, _) = serve(vec![no.into()]);
        let why = ask(at(Start::Address(url))).unwrap_err().to_string();
        assert!(why.contains("Add a header"), "{why}");
        // A key does not follow to another place.
        let on = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let (url, _) = serve(vec![on.into()]);
        let why = ask(at(Start::Address(url))).unwrap_err().to_string();
        assert!(why.contains("leads to another"), "{why}");
    }

    #[test]
    fn a_program_that_is_no_server_is_told() {
        let git = super::super::find_program("git", std::env::var_os("PATH")).unwrap();
        let start = Start::Command(git, vec!["no-such-thing".into()]);
        let why = ask(at(start)).unwrap_err().to_string();
        assert!(why.contains("stopped right after"), "{why}");
        assert!(!why.contains("secret"));
    }
}
