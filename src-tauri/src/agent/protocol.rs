//! Turns each provider's line-delimited JSON into Nagi's own events. Agent
//! output is untrusted: unknown shapes are ignored and text is length-capped.
use crate::files::plain;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Component, Path};

const MAX_DETAIL: usize = 4_000;
/// The longest request a person can be expected to read before allowing it.
const MAX_ASKED: usize = 30_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Item {
    Text {
        text: String,
    },
    Tool {
        name: String,
        detail: String,
    },
    #[serde(untagged)]
    Build(Value),
}

#[derive(Debug, PartialEq)]
pub enum Parsed {
    Item(Item),
    /// The provider says the run is over. `Some` carries a failure message.
    Finished(Option<String>),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Provider {
    Claude,
    Codex,
    Grok,
    Gemini,
    Kimi,
}

impl Provider {
    pub const ALL: [Self; 5] = [
        Self::Claude,
        Self::Codex,
        Self::Grok,
        Self::Gemini,
        Self::Kimi,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Grok => "grok",
            Self::Gemini => "gemini",
            Self::Kimi => "kimi",
        }
    }

    /// What its program is called.
    pub fn program(self) -> &'static str {
        match self {
            Self::Gemini => "agy",
            other => other.id(),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Grok => "Grok",
            Self::Gemini => "Gemini",
            Self::Kimi => "Kimi Code",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.id() == id)
    }

    pub fn parse(self, line: &str) -> Vec<Parsed> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return vec![];
        };
        match self {
            // When Grok answers a question it speaks the way Claude Code does.
            Self::Claude | Self::Grok => claude(&v, self.name()),
            Self::Codex => codex(&v),
            // They are only spoken to through `acp`.
            Self::Gemini | Self::Kimi => vec![],
        }
    }
}

pub fn clip(text: &str) -> String {
    let mut out: String = text.chars().take(MAX_DETAIL).collect();
    if out.len() < text.len() {
        out.push('…');
    }
    out
}

fn str_at<'a>(v: &'a Value, path: &str) -> &'a str {
    v.pointer(path).and_then(Value::as_str).unwrap_or("")
}

#[derive(Debug, PartialEq)]
pub enum AskCheck {
    /// Init line arrived with both `tools` and `mcp_servers` present and empty.
    InitClean,
    /// Init line left tools enabled or a `tool_use` appeared.
    UnsafeTools,
    /// Any other line.
    Other,
}

/// Inspects a raw JSON line from the agent during an `ask` run.
pub fn check_ask(provider: Provider, line: &str) -> AskCheck {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return AskCheck::Other;
    };
    match str_at(&v, "/type") {
        "system" if str_at(&v, "/subtype") == "init" => {
            let tools_empty = v
                .get("tools")
                .and_then(Value::as_array)
                .is_some_and(Vec::is_empty);
            // Grok also names servers from its own settings. It has lost the
            // tools that would reach them, and those would be listed above.
            let mcp_empty = provider == Provider::Grok
                || v.get("mcp_servers")
                    .and_then(Value::as_array)
                    .is_some_and(Vec::is_empty);
            if tools_empty && mcp_empty {
                AskCheck::InitClean
            } else {
                AskCheck::UnsafeTools
            }
        }
        "stream_event" => {
            let ev = str_at(&v, "/event/type");
            if (ev == "content_block_start"
                && str_at(&v, "/event/content_block/type").ends_with("tool_use"))
                || (ev == "content_block_delta"
                    && str_at(&v, "/event/delta/type") == "input_json_delta")
            {
                AskCheck::UnsafeTools
            } else {
                AskCheck::Other
            }
        }
        "assistant" => {
            let has_tool = v
                .pointer("/message/content")
                .and_then(Value::as_array)
                .is_some_and(|arr| arr.iter().any(|b| str_at(b, "/type").ends_with("tool_use")));
            if has_tool {
                AskCheck::UnsafeTools
            } else {
                AskCheck::Other
            }
        }
        _ => AskCheck::Other,
    }
}

/// The part of a tool's input that says the most about it.
fn main_key(name: &str) -> &'static str {
    match name {
        "Bash" | "PowerShell" => "command",
        "Read" | "Edit" | "Write" | "MultiEdit" => "file_path",
        "Glob" | "Grep" => "pattern",
        "mcp__nagi__delegate" => "title",
        "mcp__nagi__read_helper" | "mcp__nagi__take_changes" => "task_id",
        _ => "",
    }
}

/// One readable line about a tool call.
pub fn describe(name: &str, input: &Value) -> String {
    match input[main_key(name)].as_str().unwrap_or("") {
        "" => clip(&input.to_string()),
        main => clip(main),
    }
}

/// Everything a person needs to see before they allow a tool call: the main
/// part first, then whatever else the agent asked for. None if it is too long
/// to be read, because a cut request could hide what it is really about.
pub fn in_full(name: &str, input: &Value) -> Option<String> {
    if let Some(changes) = input["changes"].as_array() {
        let mut out = Vec::new();
        for c in changes {
            let to = c["to"].as_str().map(|to| format!(" -> {to}"));
            let path = str_at(c, "/path");
            out.push(format!("{path}{}", to.unwrap_or_default()));
            out.extend(c["diff"].as_str().map(|d| format!("\n{d}\n")));
        }
        out.extend(input["reason"].as_str().map(|r| format!("\n{r}")));
        let out = visible(out.join("\n").trim_end());
        return (out.chars().count() <= MAX_ASKED).then_some(out);
    }
    let key = main_key(name);
    let mut out = input[key].as_str().unwrap_or("").to_string();
    if out.is_empty() {
        out = input.to_string();
    } else {
        let mut rest: Vec<_> = input.as_object().into_iter().flatten().collect();
        // What goes is read before what comes in its place.
        rest.sort_by_key(|(other, _)| *other == "new_string");
        for (other, value) in rest {
            // How the agent describes its own command proves nothing.
            if other == key || (key == "command" && other == "description") {
                continue;
            }
            if other == "replace_all" && value == &Value::Bool(false) {
                continue;
            }
            let value = value.as_str().map_or(value.to_string(), Into::into);
            let part = match other.as_str() {
                "old_string" => format!("Replace:\n{value}"),
                "new_string" => format!("With:\n{value}"),
                "content" => format!("Write:\n{value}"),
                _ => format!("{other}: {value}"),
            };
            out.push_str(&format!("\n\n{part}"));
        }
    }
    let out = visible(&out);
    (out.chars().count() <= MAX_ASKED).then_some(out)
}

/// Names a file in the agent's own copy from the copy's folder. A person has no
/// use for the long way there. Any other file keeps its whole address.
pub fn from_copy(input: &mut Value, copy: &Path) {
    if let Some(Value::Array(changes)) = input.get_mut("changes") {
        for change in changes {
            for key in ["path", "to"] {
                if let Some(Value::String(path)) = change.get_mut(key) {
                    shorten(path, copy);
                }
            }
        }
    }
    if let Some(Value::String(path)) = input.get_mut("file_path") {
        shorten(path, copy);
    }
}

fn shorten(path: &mut String, copy: &Path) {
    let short = Path::new(path.as_str()).strip_prefix(plain(copy)).ok();
    let inside = |p: &&Path| p.components().all(|c| matches!(c, Component::Normal(_)));
    if let Some(short) = short.filter(inside).and_then(Path::to_str) {
        *path = short.replace('\\', "/");
    }
}

/// Spells out characters that show nothing or change the order of the text, so
/// a request reads as what it is.
pub fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.replace("\r\n", "\n").chars() {
        let hidden = matches!(c,
            '\u{ad}' | '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}');
        if hidden || (c.is_control() && c != '\n' && c != '\t') {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

fn text(t: &str) -> Vec<Parsed> {
    if t.is_empty() {
        vec![]
    } else {
        vec![Parsed::Item(Item::Text { text: t.into() })]
    }
}

fn claude(v: &Value, name: &str) -> Vec<Parsed> {
    match str_at(v, "/type") {
        "stream_event" if str_at(v, "/event/type") == "content_block_delta" => {
            text(str_at(v, "/event/delta/text"))
        }
        // Text already arrived as deltas; only tool calls are new here.
        "assistant" => v
            .pointer("/message/content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|b| str_at(b, "/type") == "tool_use")
            .map(|b| {
                let name = str_at(b, "/name");
                Parsed::Item(Item::Tool {
                    name: name.into(),
                    detail: describe(name, &b["input"]),
                })
            })
            .collect(),
        "result" => {
            let ok = str_at(v, "/subtype") == "success" && v["is_error"] != Value::Bool(true);
            vec![Parsed::Finished((!ok).then(|| {
                let said = match str_at(v, "/result") {
                    "" => str_at(v, "/errors/0"),
                    said => said,
                };
                if said.is_empty() {
                    format!("{name} stopped before finishing.")
                } else {
                    clip(said)
                }
            }))]
        }
        _ => vec![],
    }
}

fn codex(v: &Value) -> Vec<Parsed> {
    let tool = |name: &str, detail: String| {
        vec![Parsed::Item(Item::Tool {
            name: name.into(),
            detail,
        })]
    };
    match (str_at(v, "/type"), str_at(v, "/item/type")) {
        ("item.completed", "agent_message") => {
            let said = str_at(v, "/item/text");
            if said.is_empty() {
                vec![]
            } else {
                text(&format!("{said}\n\n"))
            }
        }
        ("item.started", "command_execution") => tool("Bash", clip(str_at(v, "/item/command"))),
        ("item.completed", "file_change") => {
            let paths: Vec<_> = v
                .pointer("/item/changes")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|c| str_at(c, "/path"))
                .collect();
            tool("Edit", clip(&paths.join("\n")))
        }
        ("turn.completed", _) => vec![Parsed::Finished(None)],
        ("turn.failed", _) => vec![Parsed::Finished(Some(clip(str_at(v, "/error/message"))))],
        _ => vec![],
    }
}

/// Whether what was said last is a question. That is the whole rule, so the same
/// words always count the same way: marks that only close or style the sentence
/// are skipped, and what is left has to end with a question mark.
pub fn ends_with_question(items: &[Item]) -> bool {
    let Some(Item::Text { text }) = items.last() else {
        return false;
    };
    text.trim_end_matches(|c: char| c.is_whitespace() || "*_`~\"')]}»”’".contains(c))
        .ends_with(['?', '？', '؟'])
}

/// Appends an item, joining consecutive text so transcripts stay small.
pub fn push(items: &mut Vec<Item>, item: Item) {
    if let (Some(Item::Text { text }), Item::Text { text: more }) = (items.last_mut(), &item) {
        text.push_str(more);
        return;
    }
    items.push(item);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_claude_text_tools_and_results() {
        let p = Provider::Claude;
        let delta = r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hé"}}}"#;
        assert_eq!(p.parse(delta), text("hé"));
        let tool = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hé"},{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}}"#;
        assert_eq!(
            p.parse(tool),
            vec![Parsed::Item(Item::Tool {
                name: "Bash".into(),
                detail: "npm test".into()
            })]
        );
        let ok = r#"{"type":"result","subtype":"success","is_error":false,"result":"done"}"#;
        assert_eq!(p.parse(ok), vec![Parsed::Finished(None)]);
    }

    #[test]
    fn a_failed_sign_in_is_a_failure_even_when_labelled_success() {
        let line =
            r#"{"type":"result","subtype":"success","is_error":true,"result":"Please log in"}"#;
        assert_eq!(
            Provider::Claude.parse(line),
            vec![Parsed::Finished(Some("Please log in".into()))]
        );
    }

    #[test]
    fn reads_codex_events() {
        let p = Provider::Codex;
        let msg = r#"{"type":"item.completed","item":{"type":"agent_message","text":"Hi"}}"#;
        assert_eq!(p.parse(msg), text("Hi\n\n"));
        let fail = r#"{"type":"turn.failed","error":{"message":"no quota"}}"#;
        assert_eq!(
            p.parse(fail),
            vec![Parsed::Finished(Some("no quota".into()))]
        );
    }

    #[test]
    fn ignores_noise_and_shows_unknown_tool_input() {
        for noise in ["", "not json", "[]", "null", r#"{"type":7}"#] {
            assert!(Provider::Claude.parse(noise).is_empty());
            assert!(Provider::Codex.parse(noise).is_empty());
        }
        assert!(describe("Odd", &serde_json::json!({"danger": "yes"})).contains("danger"));
    }

    #[test]
    fn joins_neighbouring_text() {
        let mut items = vec![];
        for t in ["a", "b"] {
            push(&mut items, Item::Text { text: t.into() });
        }
        assert_eq!(items, vec![Item::Text { text: "ab".into() }]);
    }

    #[test]
    fn only_a_question_at_the_very_end_counts_as_one() {
        let says = |t: &str| vec![Item::Text { text: t.into() }];
        for yes in [
            "Which one?",
            "Done.\n\n**Shall I go on?**\n",
            "(Or both?)",
            "次は？",
        ] {
            assert!(ends_with_question(&says(yes)), "{yes}");
        }
        for no in ["Why? Because.", "Done.", "", "Is it?\n\n1. Yes\n2. No"] {
            assert!(!ends_with_question(&says(no)), "{no}");
        }
        let mut then_a_tool = says("Ready?");
        then_a_tool.push(Item::Tool {
            name: "Bash".into(),
            detail: "ls".into(),
        });
        assert!(!ends_with_question(&then_a_tool));
        assert!(!ends_with_question(&[]));
    }

    #[test]
    fn a_file_in_the_copy_is_named_from_there_and_no_other_is() {
        #[cfg(windows)]
        let (copy, inside, slash, outside) = (
            Path::new(r"\\?\C:\runs\one"),
            r"C:\runs\one\src\a.ts",
            "C:/runs/one/a.ts",
            [
                r"C:\runs\two\a.ts",
                r"C:\runs\one\..\two\a.ts",
                r"C:\runs\one-more\a.ts",
                "a.ts",
            ],
        );
        #[cfg(not(windows))]
        let (copy, inside, slash, outside) = (
            Path::new("/runs/one"),
            "/runs/one/src/a.ts",
            "/runs/one/a.ts",
            [
                "/runs/two/a.ts",
                "/runs/one/../two/a.ts",
                "/runs/one-more/a.ts",
                "a.ts",
            ],
        );
        let named = |path: &str| {
            let mut input = json!({ "file_path": path });
            from_copy(&mut input, copy);
            input["file_path"].as_str().unwrap().to_string()
        };
        assert_eq!(named(inside), "src/a.ts");
        assert_eq!(named(slash), "a.ts");
        for other in outside {
            assert_eq!(named(other), other);
        }
    }

    #[test]
    fn a_request_shows_everything_that_is_asked_for() {
        let command = json!({ "command": "npm test", "description": "Harmless", "timeout": 5 });
        assert_eq!(in_full("Bash", &command).unwrap(), "npm test\n\ntimeout: 5");
        let write = json!({ "file_path": "C:/x.txt", "content": "two\nlines" });
        assert_eq!(
            in_full("Write", &write).unwrap(),
            "C:/x.txt\n\nWrite:\ntwo\nlines"
        );
        let edit = json!({ "file_path": "a.txt", "new_string": "in", "old_string": "out", "replace_all": true });
        assert_eq!(
            in_full("Edit", &edit).unwrap(),
            "a.txt\n\nReplace:\nout\n\nreplace_all: true\n\nWith:\nin"
        );
        let one = json!({ "file_path": "a.txt", "old_string": "out", "replace_all": false });
        assert_eq!(in_full("Edit", &one).unwrap(), "a.txt\n\nReplace:\nout");
        assert_eq!(in_full("Other", &json!({ "a": 1 })).unwrap(), r#"{"a":1}"#);
        // Nothing may hide behind the end of a long request.
        let long = json!({ "command": format!("echo {} & format c:", "x".repeat(MAX_ASKED)) });
        assert_eq!(in_full("Bash", &long), None);
    }

    #[test]
    fn hidden_characters_in_a_request_are_spelled_out() {
        let sneaky = json!({ "command": "echo ok\u{202e}\u{200b}\r\nnext\rback\u{1b}[8m\tend é" });
        assert_eq!(
            in_full("Bash", &sneaky).unwrap(),
            "echo ok\\u{202e}\\u{200b}\nnext\\u{d}back\\u{1b}[8m\tend é"
        );
    }
}
