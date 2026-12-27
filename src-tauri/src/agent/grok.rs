//! Grok. Questions go to it with every tool taken away. Builds speak the Agent
//! Client Protocol with it, because that is the only way it asks the person
//! before it changes a file or runs a command.
use super::{
    approval::{instead, Answer, Question},
    ask,
    protocol::{self, Item, Parsed},
};
use crate::files::{plain, resolve};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::{mpsc::Sender, Arc, Mutex},
};

/// Its tools have to be named one by one. If a newer version brings another, its
/// first line lists it, and Nagi stops the question there.
const TOOLS: &str = "run_terminal_command,read_file,search_replace,write,list_dir,grep,\
kill_command_or_subagent,get_command_or_subagent_output,todo_write,monitor,\
scheduler_create,scheduler_delete,scheduler_list,search_tool,use_tool,workflow,\
enter_plan_mode,exit_plan_mode,ask_user_question,send_feedback,\
image_gen,image_edit,image_to_video,reference_to_video,web_search,web_fetch";

/// Kept out of both kinds of run: they would act where Nagi cannot see it.
const NEVER: [&str; 4] = [
    "--no-subagents",
    "--no-memory",
    "--disable-web-search",
    "--no-auto-update",
];

const UNASKED: &str = "Grok changed a file without asking first, so Nagi stopped it. A rule in Grok's own settings may allow that.";
const REFUSED: &str =
    "Grok stops when you refuse something. Send another message to go on without it.";

fn choice(args: &mut Vec<OsString>, model: Option<&str>, effort: Option<&str>) {
    for (flag, value) in [("--model", model), ("--reasoning-effort", effort)] {
        if let Some(value) = value {
            args.extend([flag.into(), value.into()]);
        }
    }
}

pub fn ask_args(model: Option<&str>, effort: Option<&str>) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "--output-format",
        "streaming-messages-json",
        "--include-partial-messages",
        // Without a tool that exists here, Grok would keep all of them.
        "--tools",
        "todo_write",
        "--disallowed-tools",
        TOOLS,
        "--permission-mode",
        "dontAsk",
        "--no-plan",
        "--verbatim",
        "--system-prompt-override",
        ask::ASK_RULES,
    ]
    .map(Into::into)
    .into();
    args.extend(NEVER.map(Into::into));
    choice(&mut args, model, effort);
    // Last, so that it reads the message from its input.
    args.push("-p".into());
    args
}

pub fn build_args(model: Option<&str>, effort: Option<&str>) -> Vec<OsString> {
    // Asks before every change and command, whatever its own settings say.
    let mut args: Vec<OsString> = ["--permission-mode", "default"].map(Into::into).into();
    args.extend(NEVER.map(Into::into));
    args.extend(["agent", "--no-leader"].map(Into::into));
    choice(&mut args, model, effort);
    args.push("stdio".into());
    args
}

/// In the folder of a trusted project it may use everything the person has set up for it.
/// It still asks before every change and command.
pub fn direct_args(model: Option<&str>, effort: Option<&str>) -> Vec<OsString> {
    let mut args = build_args(model, effort);
    args.retain(|a| a == "--no-auto-update" || !NEVER.iter().any(|n| a == n));
    args
}

/// Grok puts the content of a file into the message wherever it finds `@` and a
/// path, also in the text of a page and also for files outside its folder. An
/// invisible mark after the `@` keeps it from finding those. Names such as
/// `@scope/package` stay as they are.
pub fn harmless(prompt: &str) -> String {
    let mut out = String::with_capacity(prompt.len());
    // A message that starts with a slash would be a command for Grok itself.
    if prompt.trim_start().starts_with('/') {
        out.push('\u{2060}');
    }
    for (at, c) in prompt.char_indices() {
        out.push(c);
        if c != '@' {
            continue;
        }
        let word = prompt[at + 1..].split(char::is_whitespace).next();
        let word = word.unwrap_or_default();
        let path =
            word.trim_start_matches(|c: char| c.is_ascii_punctuation() && !"/\\~.".contains(c));
        if path.starts_with(['/', '\\', '~']) || word.contains(':') || word.contains("..") {
            out.push('\u{2060}');
        }
    }
    out
}

/// What a line of Grok's meant.
pub enum Heard {
    Said(Vec<Parsed>),
    Asks(Asked),
    /// It did something that it should have asked about.
    Stop(&'static str),
}

/// Something the person has to decide, unless they let edits through.
pub struct Asked {
    pub question: Question,
    pub reply: Reply,
}

pub struct Reply {
    say: Sender<String>,
    id: Value,
    allow: Option<String>,
    refuse: Option<String>,
    words: Words,
}

/// What the person said along with a no. A refusal has no room for words here, so they follow
/// as a message once Grok has stopped.
type Words = Arc<Mutex<Vec<String>>>;

impl Reply {
    /// Only ever for this one time.
    pub fn send(self, answer: Answer) {
        let option = match answer {
            Answer::Allow => self.allow,
            Answer::Updated(_) => return,
            Answer::Refuse(said) => {
                let mut words = self.words.lock().unwrap_or_else(|e| e.into_inner());
                words.extend(said.map(|said| instead(&said)));
                self.refuse
            }
        };
        let outcome = match option {
            Some(option) => json!({ "outcome": "selected", "optionId": option }),
            None => json!({ "outcome": "cancelled" }),
        };
        tell(
            &self.say,
            json!({ "id": self.id, "result": { "outcome": outcome } }),
        );
    }
}

fn tell(say: &Sender<String>, mut message: Value) {
    message["jsonrpc"] = json!("2.0");
    let _ = say.send(format!("{message}\n"));
}

const HELLO: u64 = 1;
const SESSION: u64 = 2;
const PROMPT: u64 = 3;

/// One build, from the first word to the last.
pub struct Talk {
    say: Sender<String>,
    folder: PathBuf,
    rules: String,
    prompt: String,
    /// Changes to files that Grok asked about.
    asked: HashSet<String>,
    edits: HashSet<String>,
    session: Value,
    words: Words,
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// The names that Claude Code uses, so that a step reads the same everywhere.
pub(super) fn plain_name(tool: &str) -> &str {
    match tool {
        "run_terminal_command" => "Bash",
        "read_file" => "Read",
        "search_replace" => "Edit",
        "write" => "Write",
        "grep" => "Grep",
        "list_dir" => "List",
        other => other,
    }
}

pub(super) fn tool_of(call: &Value) -> &str {
    match text(&call["_meta"]["x.ai/tool"]["name"]) {
        "" => text(&call["title"]),
        name => name,
    }
}

/// Its input as Claude Code would have worded it.
pub(super) fn input_of(call: &Value) -> Value {
    let mut input = call["rawInput"].clone();
    if let Some(fields) = input.as_object_mut() {
        fields.remove("variant");
        for name in ["target_file", "target_directory", "path"] {
            if let Some(path) = fields.remove(name) {
                fields.entry("file_path").or_insert(path);
            }
        }
    }
    input
}

pub(super) fn describe(name: &str, input: &Value) -> String {
    match text(&input["file_path"]) {
        "" => protocol::describe(name, input),
        path => protocol::clip(path),
    }
}

impl Talk {
    pub fn start(say: Sender<String>, folder: &Path, rules: String, prompt: String) -> Self {
        // Without these Grok works in the folder by itself, and asks first.
        let able =
            json!({ "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false });
        tell(
            &say,
            json!({
                "id": HELLO,
                "method": "initialize",
                "params": { "protocolVersion": 1, "clientCapabilities": able }
            }),
        );
        Self {
            say,
            folder: plain(folder),
            rules,
            prompt,
            asked: HashSet::new(),
            edits: HashSet::new(),
            session: Value::Null,
            words: Words::default(),
        }
    }

    pub fn line(&mut self, line: &str) -> Heard {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Heard::Said(vec![]);
        };
        match (v["method"].as_str(), v.get("id")) {
            (Some("session/request_permission"), Some(id)) => self.wants(id, &v["params"]),
            (Some(_), Some(id)) => {
                let error = json!({ "code": -32601, "message": "Nagi does not do that." });
                tell(&self.say, json!({ "id": id, "error": error }));
                Heard::Said(vec![])
            }
            (Some("session/update"), None) => self.update(&v["params"]["update"]),
            (Some(_), None) | (None, None) => Heard::Said(vec![]),
            (None, Some(id)) => Heard::Said(self.answered(id.as_u64(), &v)),
        }
    }

    fn answered(&mut self, id: Option<u64>, v: &Value) -> Vec<Parsed> {
        if let Some(error) = v.get("error") {
            let said = match text(&error["message"]) {
                "" => "Grok stopped before finishing.",
                said => said,
            };
            return vec![Parsed::Finished(Some(protocol::clip(said)))];
        }
        let result = &v["result"];
        match id {
            Some(HELLO) => {
                tell(
                    &self.say,
                    json!({
                        "id": SESSION,
                        "method": "session/new",
                        "params": {
                            "cwd": self.folder.to_string_lossy(),
                            "mcpServers": [],
                            "_meta": { "rules": self.rules, "yoloMode": false, "autoMode": false }
                        }
                    }),
                );
                vec![]
            }
            Some(SESSION) => {
                self.session = result["sessionId"].clone();
                self.say_to_it(&self.prompt);
                vec![]
            }
            Some(PROMPT) => {
                let words =
                    std::mem::take(&mut *self.words.lock().unwrap_or_else(|e| e.into_inner()));
                if words.is_empty() {
                    return vec![Parsed::Finished(ending("Grok", result))];
                }
                self.say_to_it(&harmless(&words.join("\n\n")));
                vec![]
            }
            _ => vec![],
        }
    }

    fn say_to_it(&self, words: &str) {
        let prompt = [json!({ "type": "text", "text": words })];
        tell(
            &self.say,
            json!({
                "id": PROMPT,
                "method": "session/prompt",
                "params": { "sessionId": self.session, "prompt": prompt }
            }),
        );
    }

    fn update(&mut self, update: &Value) -> Heard {
        let call = text(&update["toolCallId"]);
        if update["kind"] == "edit" || update["_meta"]["x.ai/tool"]["kind"] == "edit" {
            self.edits.insert(call.into());
        }
        Heard::Said(match text(&update["sessionUpdate"]) {
            "agent_message_chunk" => match text(&update["content"]["text"]) {
                "" => vec![],
                said => vec![Parsed::Item(Item::Text { text: said.into() })],
            },
            "tool_call" => {
                let name = plain_name(tool_of(update));
                vec![Parsed::Item(Item::Tool {
                    name: name.into(),
                    detail: describe(name, &input_of(update)),
                })]
            }
            "tool_call_update"
                if update["status"] == "completed"
                    && self.edits.contains(call)
                    && !self.asked.contains(call) =>
            {
                return Heard::Stop(UNASKED);
            }
            _ => vec![],
        })
    }

    fn wants(&mut self, id: &Value, params: &Value) -> Heard {
        let call = &params["toolCall"];
        self.asked.insert(text(&call["toolCallId"]).into());
        let option = |kind: &str| {
            let options = params["options"].as_array()?;
            let found = options.iter().find(|o| o["kind"] == kind)?;
            found["optionId"].as_str().map(String::from)
        };
        let input = input_of(call);
        Heard::Asks(Asked {
            question: Question {
                name: plain_name(tool_of(call)).into(),
                input,
            },
            reply: Reply {
                say: self.say.clone(),
                id: id.clone(),
                allow: option("allow_once"),
                refuse: option("reject_once"),
                words: self.words.clone(),
            },
        })
    }
}

/// Why it failed, or None if it went well.
pub(super) fn ending(name: &str, result: &Value) -> Option<String> {
    let why = match text(&result["stopReason"]) {
        "end_turn" => return None,
        "cancelled" if result["_meta"]["cancellationCategory"] == "PermissionRejected" => {
            return Some(REFUSED.into())
        }
        "max_tokens" | "max_turn_requests" => "reached its limit before finishing.",
        "refusal" => "declined to do this.",
        _ => "stopped before finishing.",
    };
    Some(format!("{name} {why}"))
}

/// Whether a file is part of the copy, and not one of Git's own.
pub fn is_inside(copy: &Path, path: &str) -> bool {
    let path = Path::new(path);
    let relative = if path.is_absolute() {
        path.strip_prefix(plain(copy)).ok()
    } else {
        Some(path)
    };
    let Ok(root) = std::fs::canonicalize(copy) else {
        return false;
    };
    // A linked copy has a file named `.git`, which says where Git's data is.
    relative.is_some_and(|p| resolve(&root, &p.to_string_lossy()).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_page_cannot_make_grok_attach_a_file() {
        for (text, sent) in [
            ("see @C:/Users/me/key", "see @\u{2060}C:/Users/me/key"),
            ("(@\"C:\\my key\")", "(@\u{2060}\"C:\\my key\")"),
            (
                "@!~/.ssh/id @/etc/x @\\\\pc\\x",
                "@\u{2060}!~/.ssh/id @\u{2060}/etc/x @\u{2060}\\\\pc\\x",
            ),
            (
                "@../secret and @a/../../b",
                "@\u{2060}../secret and @\u{2060}a/../../b",
            ),
            ("/always-approve", "\u{2060}/always-approve"),
        ] {
            assert_eq!(harmless(text), sent);
        }
        for same in ["me@example.com", "@types/node and @app.get", "a / b", "@"] {
            assert_eq!(harmless(same), same);
        }
    }

    #[test]
    fn a_question_leaves_grok_no_tool() {
        let args = ask_args(Some("grok-4.7"), Some("low"));
        let args: Vec<_> = args.iter().map(|a| a.to_string_lossy()).collect();
        let after = |flag: &str| &*args[args.iter().position(|a| a == flag).unwrap() + 1];
        assert!(after("--disallowed-tools")
            .split(',')
            .any(|t| t == after("--tools")));
        assert!(!after("--disallowed-tools").contains(' '));
        assert_eq!(after("--permission-mode"), "dontAsk");
        assert_eq!(
            (after("--model"), after("--reasoning-effort")),
            ("grok-4.7", "low")
        );
        assert_eq!(args.last().unwrap(), "-p");
    }

    #[test]
    fn a_build_always_asks() {
        let args = build_args(None, None);
        let args: Vec<_> = args.iter().map(|a| a.to_string_lossy()).collect();
        assert_eq!(args[..2], ["--permission-mode", "default"]);
        assert!(!args
            .iter()
            .any(|a| a.contains("approve") || a.contains("yolo")));
        assert_eq!(args.last().unwrap(), "stdio");
    }

    fn said(heard: Heard) -> Vec<Parsed> {
        match heard {
            Heard::Said(items) => items,
            _ => panic!("nothing was only said"),
        }
    }

    #[test]
    fn a_build_goes_from_hello_to_its_end() {
        let (say, input) = mpsc::channel();
        let mut talk = Talk::start(say, Path::new("C:/copy"), "Rules".into(), "Work".into());
        let next = || serde_json::from_str::<Value>(&input.try_recv().unwrap()).unwrap();
        assert_eq!(next()["method"], "initialize");
        said(talk.line(r#"{"id":1,"result":{}}"#));
        let session = next();
        assert_eq!(session["params"]["_meta"]["rules"], "Rules");
        assert_eq!(session["params"]["_meta"]["yoloMode"], false);
        said(talk.line(r#"{"id":2,"result":{"sessionId":"s"}}"#));
        let prompt = next();
        assert_eq!(prompt["params"]["sessionId"], "s");
        assert_eq!(prompt["params"]["prompt"][0]["text"], "Work");

        let hi = r#"{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hi"}}}}"#;
        assert_eq!(
            said(talk.line(hi)),
            [Parsed::Item(Item::Text { text: "Hi".into() })]
        );
        let step = r#"{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"c","title":"run_terminal_command","rawInput":{"command":"npm test"}}}}"#;
        let tool = Item::Tool {
            name: "Bash".into(),
            detail: "npm test".into(),
        };
        assert_eq!(said(talk.line(step)), [Parsed::Item(tool)]);
        said(talk.line(r#"{"id":7,"method":"fs/read_text_file","params":{}}"#));
        assert_eq!(next()["error"]["code"], -32601);

        let end = |talk: &mut Talk, result: &str| {
            let line = format!(r#"{{"id":3,"result":{result}}}"#);
            said(talk.line(&line)).pop()
        };
        assert_eq!(
            end(&mut talk, r#"{"stopReason":"end_turn"}"#),
            Some(Parsed::Finished(None))
        );
        let refused =
            r#"{"stopReason":"cancelled","_meta":{"cancellationCategory":"PermissionRejected"}}"#;
        assert_eq!(
            end(&mut talk, refused),
            Some(Parsed::Finished(Some(REFUSED.into())))
        );
        let failed = said(talk.line(r#"{"id":3,"error":{"message":"Sign in first"}}"#));
        assert_eq!(failed, [Parsed::Finished(Some("Sign in first".into()))]);
    }

    const EDIT: &str = r#"{"toolCallId":"e","kind":"edit","title":"Edit","rawInput":{"variant":"SearchReplace","file_path":"a.txt","old_string":"","new_string":"hi"},"_meta":{"x.ai/tool":{"name":"search_replace","kind":"edit"}}"#;

    #[test]
    fn a_change_is_asked_about_and_allowed_only_once() {
        let (say, input) = mpsc::channel();
        let mut talk = Talk::start(say, Path::new("C:/copy"), String::new(), String::new());
        input.try_recv().unwrap();
        for (answer, option) in [(Answer::Allow, "once"), (Answer::Refuse(None), "no")] {
            let ask = format!(
                r#"{{"id":0,"method":"session/request_permission","params":{{"toolCall":{EDIT}}},"options":[{{"optionId":"always","kind":"allow_always"}},{{"optionId":"once","kind":"allow_once"}},{{"optionId":"no","kind":"reject_once"}}]}}}}"#
            );
            let Heard::Asks(asked) = talk.line(&ask) else {
                panic!("it asks")
            };
            assert_eq!(asked.question.input["file_path"], "a.txt");
            assert_eq!(asked.question.name, "Edit");
            assert!(asked.question.input.get("variant").is_none());
            asked.reply.send(answer);
            let told: Value = serde_json::from_str(&input.try_recv().unwrap()).unwrap();
            assert_eq!(told["result"]["outcome"]["optionId"], option);
        }
    }

    #[test]
    fn what_the_person_says_instead_is_grok_s_next_message() {
        let (say, input) = mpsc::channel();
        let mut talk = Talk::start(say, Path::new("C:/copy"), String::new(), String::new());
        let next = || serde_json::from_str::<Value>(&input.try_recv().unwrap()).unwrap();
        next();
        said(talk.line(r#"{"id":2,"result":{"sessionId":"s"}}"#));
        next();
        let ask = format!(
            r#"{{"id":0,"method":"session/request_permission","params":{{"toolCall":{EDIT}}},"options":[{{"optionId":"no","kind":"reject_once"}}]}}}}"#
        );
        let Heard::Asks(asked) = talk.line(&ask) else {
            panic!("it asks")
        };
        asked
            .reply
            .send(Answer::Refuse(Some("Keep a.txt as it is".into())));
        assert_eq!(next()["result"]["outcome"]["optionId"], "no");
        let refused = r#"{"id":3,"result":{"stopReason":"cancelled","_meta":{"cancellationCategory":"PermissionRejected"}}}"#;
        assert_eq!(said(talk.line(refused)), []);
        let more = next();
        assert_eq!(more["params"]["sessionId"], "s");
        let words = more["params"]["prompt"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(words.ends_with("They say: Keep a.txt as it is"), "{words}");
        let done = said(talk.line(r#"{"id":3,"result":{"stopReason":"end_turn"}}"#));
        assert_eq!(done, [Parsed::Finished(None)]);
    }

    #[test]
    fn a_change_nobody_was_asked_about_stops_the_build() {
        let (say, _input) = mpsc::channel();
        let mut talk = Talk::start(say, Path::new("C:/copy"), String::new(), String::new());
        let done = format!(
            r#"{{"method":"session/update","params":{{"update":{EDIT},"sessionUpdate":"tool_call_update","status":"completed"}}}}}}"#
        );
        assert!(matches!(talk.line(&done), Heard::Stop(_)));
    }

    #[test]
    fn only_files_of_the_copy_count_as_inside() {
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("copy");
        std::fs::create_dir(&copy).unwrap();
        let at = |name: &str| copy.join(name).to_string_lossy().into_owned();
        for yes in [
            at("a.txt"),
            at("new/b.txt"),
            at("a.txt").replace('\\', "/"),
            "a.txt".into(),
        ] {
            assert!(is_inside(&copy, &yes), "{yes}");
        }
        let beside = dir.path().join("x.txt").to_string_lossy().into_owned();
        for no in [at("../x.txt"), at(".git"), beside, "../x.txt".into()] {
            assert!(!is_inside(&copy, &no), "{no}");
        }
    }
}
