//! Answers from Codex and Kimi Code with every tool taken away. Both are spoken to in messages.
//! Codex has a kind of conversation for it, "without built-in tools", and Kimi Code an agent whose
//! list of tools is empty. Whether the installed version really does that is looked at first,
//! before anything of the person goes to it, and a step that is no answer ends it at once.
use super::{
    acp::{self, Failed},
    ask, codex,
    process::Tree,
    protocol::{clip, Provider},
    quiet,
    session::Pipe,
};
use crate::{
    error::{AppError, Result},
    files::plain,
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    path::Path,
    process::Command,
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant, SystemTime},
};

pub(super) struct Question<'a> {
    pub provider: Provider,
    pub program: &'a Path,
    /// Empty, and only for this.
    pub folder: &'a Path,
    pub rules: &'a str,
    pub words: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
}

/// Whether this one is asked here, and not by its command line.
pub(super) fn speaks(provider: Provider) -> bool {
    matches!(provider, Provider::Codex | Provider::Kimi)
}

/// Asks, and passes on the words as they come. `started` may stop it before it begins, `hear`
/// while it answers. An error is the reason why there is no whole answer.
pub(super) fn reply(
    q: &Question,
    started: impl FnOnce(Arc<Tree>) -> bool,
    hear: impl FnMut(&str) -> bool,
) -> Result<()> {
    let stopped = || AppError::Unavailable("This was stopped.".into());
    let mut command = quiet(q.program);
    match q.provider {
        Provider::Codex => {
            command.args(["app-server", "--stdio", "--forced-login-method", "chatgpt"]);
            command
                .env_remove("OPENAI_API_KEY")
                .env_remove("CODEX_API_KEY");
        }
        _ => {
            if !kimi_is_closed(q.program, q.folder) {
                return Err(not_off(q.provider));
            }
            kimi_agent(q.folder, q.rules)?;
            acp::without_keys(&mut command).args(acp::args(q.provider));
        }
    }
    let pipe = Pipe::start(command, q.folder)?;
    if !started(pipe.tree.clone()) {
        return Err(stopped());
    }
    let replied = match q.provider {
        Provider::Codex => ask_codex(q, &pipe, hear),
        _ => ask_kimi(q, &pipe, hear),
    };
    // Whatever it was about to do, it does no more.
    pipe.tree.kill();
    replied
}

fn not_off(provider: Provider) -> AppError {
    AppError::Unavailable(ask::tools_not_off(provider))
}

/* Codex --------------------------------------------------------------------- */

const LOOK: u64 = 2;
const OPEN: u64 = 3;
const TURN: u64 = 4;

fn ask_codex(q: &Question, pipe: &Pipe, mut hear: impl FnMut(&str) -> bool) -> Result<()> {
    codex::initialize(pipe)?;
    let mut params = json!({
        "isolatedDynamicTools":true,"dynamicTools":[],"environments":[],"ephemeral":true,
        "cwd":plain(q.folder),"sandbox":"read-only","approvalPolicy":"untrusted","model":q.model
    });
    // A version that knows this kind of conversation refuses one without instructions. An older
    // one would open it, with all of its tools.
    pipe.send(json!({"id":LOOK,"method":"thread/start","params":params}))?;
    if codex::reply(pipe, LOOK).is_ok() {
        return Err(not_off(Provider::Codex));
    }
    params["baseInstructions"] = json!(q.rules);
    params["developerInstructions"] = json!("There are no tools in this conversation.");
    pipe.send(json!({"id":OPEN,"method":"thread/start","params":params}))?;
    let native = codex::reply(pipe, OPEN)?["thread"]["id"].clone();
    // The effort in the person's settings is for work, and may be the highest.
    let effort = q.effort.unwrap_or("medium");
    let turn = json!({"threadId":native,"input":codex::input(q.words, &[]),"effort":effort});
    pipe.send(json!({"id":TURN,"method":"turn/start","params":turn}))?;
    let (mut streamed, mut said) = (String::new(), false);
    loop {
        let line = pipe.next().map_err(|e| codex::fail(&e))?;
        let frame: Value = serde_json::from_str(&line).unwrap_or_default();
        let p = &frame["params"];
        let method = frame["method"].as_str().unwrap_or_default();
        let words = match method {
            // It would only ask for something that it is not to do.
            _ if !method.is_empty() && !frame["id"].is_null() => {
                return Err(not_off(Provider::Codex))
            }
            "" if frame["id"] == TURN && frame["error"].is_object() => {
                return Err(codex::fail(
                    frame["error"]["message"].as_str().unwrap_or_default(),
                ))
            }
            "item/agentMessage/delta" => {
                let item = p["itemId"].as_str().unwrap_or_default();
                let next = item != streamed;
                item.clone_into(&mut streamed);
                part(next && said, p["delta"].as_str())
            }
            "item/started" | "item/completed" => match p["item"]["type"].as_str() {
                Some("agentMessage") => {
                    let whole = method == "item/completed" && p["item"]["id"] != *streamed;
                    part(said, p["item"]["text"].as_str().filter(|_| whole))
                }
                Some("userMessage" | "reasoning" | "contextCompaction") => String::new(),
                _ => return Err(not_off(Provider::Codex)),
            },
            "turn/completed" => {
                let turn = &p["turn"];
                return match turn["status"].as_str() {
                    Some("completed") => Ok(()),
                    _ => Err(codex::fail(
                        turn["error"]["message"].as_str().unwrap_or_default(),
                    )),
                };
            }
            _ => String::new(),
        };
        said |= !words.is_empty();
        if !words.is_empty() && !hear(&words) {
            return Err(AppError::Unavailable("This was stopped.".into()));
        }
    }
}

/// Two answers in one turn are two paragraphs.
fn part(another: bool, words: Option<&str>) -> String {
    match words {
        Some(words) if another && !words.is_empty() => format!("\n\n{words}"),
        words => words.unwrap_or_default().into(),
    }
}

/* Kimi Code ----------------------------------------------------------------- */

/// The agent of a project takes the place of its own one. A folder is a project when it has a
/// `.git`, and one inside of another project would count as part of that.
fn kimi_agent(folder: &Path, rules: &str) -> Result<()> {
    std::fs::create_dir_all(folder.join(".git"))?;
    let agents = folder.join(".kimi-code").join("agents");
    std::fs::create_dir_all(&agents)?;
    let head =
        "name: agent\ndescription: Answers questions\noverride: true\ntools: []\nsubagents: []";
    std::fs::write(
        agents.join("agent.md"),
        format!("---\n{head}\n---\n{rules}\n"),
    )?;
    Ok(())
}

fn ask_kimi(q: &Question, pipe: &Pipe, mut hear: impl FnMut(&str) -> bool) -> Result<()> {
    let name = q.provider.name();
    let failed = |Failed(why): Failed| AppError::Unavailable(why);
    let (native, offered) = acp::open_plain(name, pipe, q.folder).map_err(failed)?;
    acp::settle((q.provider, q.model, q.effort), pipe, &native, &offered).map_err(failed)?;
    let prompt = json!([{"type":"text","text":q.words}]);
    let params = json!({"sessionId":native,"prompt":prompt});
    let ask = json!({"id":TURN,"method":"session/prompt","params":params});
    acp::tell(name, pipe, ask).map_err(failed)?;
    loop {
        let frame = acp::next(name, pipe).map_err(failed)?;
        let update = &frame["params"]["update"];
        match (frame["method"].as_str(), frame["id"].is_null()) {
            (Some("session/update"), true) => match update["sessionUpdate"].as_str() {
                Some("agent_message_chunk") => {
                    let words = update["content"]["text"].as_str().unwrap_or_default();
                    if !words.is_empty() && !hear(words) {
                        return Err(AppError::Unavailable("This was stopped.".into()));
                    }
                }
                Some("tool_call" | "tool_call_update") => return Err(not_off(q.provider)),
                _ => {}
            },
            (Some(_), false) => return Err(not_off(q.provider)),
            (None, _) if frame["id"] == TURN => {
                if frame["error"].is_object() {
                    let why = frame["error"]["message"].as_str().unwrap_or_default();
                    return Err(failed(acp::fail(name, why)));
                }
                // Else it would stand among the person's own conversations there.
                let gone =
                    json!({"id":OPEN,"method":"session/delete","params":{"sessionId":native}});
                let _ = acp::tell(name, pipe, gone);
                let _ = pipe.next_within(Duration::from_secs(2));
                return Ok(());
            }
            _ => {}
        }
    }
}

/// Lets this version ask a stand-in for its model on this PC, and looks at which tools it speaks
/// of. That takes a few seconds, once for each version, and costs nothing.
fn kimi_is_closed(program: &Path, folder: &Path) -> bool {
    static KNOWN: Mutex<Vec<(u64, Option<SystemTime>, bool)>> = Mutex::new(Vec::new());
    let Ok(file) = std::fs::metadata(program) else {
        return false;
    };
    let mark = (file.len(), file.modified().ok());
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(found) = known.iter().find(|k| (k.0, k.1) == mark) {
        return found.2;
    }
    let trial = folder.with_extension("trial");
    let tools = tools_told(program, &trial);
    let _ = std::fs::remove_dir_all(&trial);
    // Without an answer it is looked at again the next time.
    let Ok(tools) = tools else { return false };
    known.push((mark.0, mark.1, tools == 0));
    tools == 0
}

const TRIAL: Duration = Duration::from_secs(25);

/// How many tools it names to its model.
fn tools_told(program: &Path, folder: &Path) -> Result<usize> {
    std::fs::create_dir_all(folder)?;
    kimi_agent(folder, "You answer questions.")?;
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let home = folder.join("home");
    std::fs::create_dir_all(&home)?;
    std::fs::write(
        home.join("config.toml"),
        format!(
            "default_model = \"trial/trial\"\n[providers.trial]\ntype = \"openai\"\n\
             base_url = \"http://127.0.0.1:{port}/v1\"\napi_key = \"none\"\n\
             [models.\"trial/trial\"]\nprovider = \"trial\"\nmodel = \"trial\"\n\
             max_context_size = 100000\ncapabilities = [\"tool_use\"]\n"
        ),
    )?;
    let (tell, hear) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tell.send(first_request(&listener));
    });
    let mut command: Command = quiet(program);
    acp::without_keys(&mut command)
        .args(acp::args(Provider::Kimi))
        .env("KIMI_CODE_HOME", plain(&home));
    let pipe = Pipe::start(command, folder)?;
    // One that says nothing would keep the person waiting for ever.
    let (tree, end) = (pipe.tree.clone(), Instant::now() + TRIAL);
    let (over, waits) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        if waits.recv_timeout(TRIAL) == Err(mpsc::RecvTimeoutError::Timeout) {
            tree.kill();
        }
    });
    let failed = |Failed(why): Failed| AppError::Unavailable(clip(&why));
    let name = Provider::Kimi.name();
    let (native, _) = acp::open_plain(name, &pipe, folder).map_err(failed)?;
    let params = json!({"sessionId":native,"prompt":[{"type":"text","text":"Hello"}]});
    let ask = json!({"id":TURN,"method":"session/prompt","params":params});
    acp::tell(name, &pipe, ask).map_err(failed)?;
    let left = end.saturating_duration_since(Instant::now());
    let told = hear.recv_timeout(left).ok().flatten();
    drop(over);
    pipe.tree.kill();
    told.ok_or_else(|| AppError::Unavailable("It did not ask its model.".into()))
}

/// Reads one request as a model's service would get it, and counts the tools in it.
fn first_request(listener: &TcpListener) -> Option<usize> {
    const MOST: usize = 4 << 20;
    let (mut from, _) = listener.accept().ok()?;
    from.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut all = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    loop {
        if let Some(tools) = tools_in(&all) {
            let _ = from.write_all(b"HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n");
            return Some(tools);
        }
        let n = from.read(&mut buf).ok().filter(|n| *n > 0)?;
        all.extend_from_slice(&buf[..n]);
        if all.len() > MOST {
            return None;
        }
    }
}

/// None until the whole request is there.
fn tools_in(request: &[u8]) -> Option<usize> {
    let start = request.windows(4).position(|w| w == b"\r\n\r\n")? + 4;
    // A body in pieces has their sizes between them, so only what is between the outer brackets
    // of a whole one reads as JSON.
    let body: Value = serde_json::from_slice(&request[start..]).ok()?;
    body["messages"].is_array().then_some(())?;
    Some(body["tools"].as_array().map_or(0, Vec::len))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_the_tools_of_a_whole_request_only() {
        let head = "POST /v1/chat/completions HTTP/1.1\r\ncontent-length: 9\r\n\r\n";
        assert_eq!(tools_in(b"POST /v1"), None);
        assert_eq!(tools_in(format!("{head}{{\"messages\":[").as_bytes()), None);
        let none = format!("{head}{}", json!({"messages":[]}));
        assert_eq!(tools_in(none.as_bytes()), Some(0));
        let two = format!("{head}{}", json!({"messages":[],"tools":[{},{}]}));
        assert_eq!(tools_in(two.as_bytes()), Some(2));
    }

    #[test]
    fn a_second_answer_is_a_paragraph_of_its_own() {
        assert_eq!(part(false, Some("One")), "One");
        assert_eq!(part(true, Some("Two")), "\n\nTwo");
        assert_eq!(part(true, None), "");
    }

    /// With the programs of this PC and without a question to a real model.
    #[test]
    #[ignore = "looks at the Kimi Code that is installed here"]
    fn the_installed_kimi_has_no_tools_here() {
        let dir = tempfile::tempdir().unwrap();
        let kimi = super::super::locate(Provider::Kimi).expect("Kimi Code");
        assert_eq!(tools_told(&kimi, &dir.path().join("trial")).unwrap(), 0);
    }
}
