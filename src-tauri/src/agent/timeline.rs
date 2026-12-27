//! Incremental Build output. Keep one bounded value per step even when tools
//! stream thousands of chunks. Old text and tool rows still deserialize as before.
use super::{
    protocol::{self, Item},
    runs::Core,
    Agents,
};
use crate::store::{new_id, now_ms};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

const OUTPUT: usize = 32 * 1024;

#[derive(Default)]
pub(super) struct Timeline {
    steps: HashMap<String, Value>,
    last: HashMap<String, Instant>,
    thinking: Option<String>,
    tasks: Vec<Value>,
    bytes: usize,
    context: Option<u64>,
}

pub(super) fn number(value: &Value) -> u64 {
    value.as_u64().unwrap_or(0)
}
pub(super) fn text(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}
fn blocks(v: &Value) -> String {
    if let Some(t) = v.as_str() {
        return t.to_owned();
    }
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn what(name: &str) -> &str {
    match name {
        "Bash" | "PowerShell" | "commandExecution" | "run_terminal_command" => "command",
        "Read" | "read_file" => "read",
        "Grep" | "Glob" | "grep" | "list_dir" => "search",
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "fileChange" | "search_replace"
        | "write" => "edit",
        "WebSearch" | "WebFetch" | "webSearch" => "web",
        own if super::pages::is_one(own.trim_start_matches("mcp__nagi__")) => "web",
        "Task" | "Agent" | "collabAgentToolCall" => "agent",
        "Thinking" | "reasoning" => "thinking",
        _ => "tool",
    }
}

pub(super) fn tokens(core: &Core, id: &str, usage: Value) {
    let _ = core.store.with(|s| {
        s.conn().execute(
            "UPDATE agent_runs SET tokens=?2 WHERE id=?1",
            rusqlite::params![id, usage.to_string()],
        )
    });
    core.agents
        .event(id, json!({"kind":"tokens","tokens":usage}));
}

pub(super) fn item(core: &Core, id: &str, value: Value) {
    core.agents.push(id, Item::Build(value));
}

/// What the person said while it worked, at the place where they said it.
pub(super) fn said(agents: &Agents, id: &str, words: &str) {
    let now = now_ms();
    let step = json!({"kind":"step","id":new_id(),"parent":null,"what":"tool","name":"You said","detail":protocol::clip(words),
        "state":"done","output":null,"cut":false,"exitCode":null,"files":[],"startedAt":now,"endedAt":now});
    agents.push(id, Item::Build(step));
}

impl Timeline {
    pub fn start(
        &mut self,
        core: &Core,
        id: &str,
        key: &str,
        name: &str,
        detail: &str,
        parent: &Value,
    ) {
        if key.is_empty()
            || key.len() > 512
            || self.steps.len() >= 500
            || self.steps.contains_key(key)
        {
            return;
        }
        let parent = parent.as_str().filter(|s| s.len() <= 512);
        let value = json!({"kind":"step","id":key,"parent":parent,"what":what(name),"name":protocol::clip(name),"detail":protocol::clip(detail),
            "state":"running","output":null,"cut":false,"exitCode":null,"files":[],"startedAt":now_ms(),"endedAt":null});
        self.steps.insert(key.into(), value.clone());
        item(core, id, value);
    }

    /// The files of a step that changes some, with how many lines come and go.
    pub fn files(&mut self, key: &str, changes: &Value) {
        let Some(step) = self.steps.get_mut(key) else {
            return;
        };
        let rows = changes.as_array().into_iter().flatten().take(200).map(|c| {
            let diff = text(&c["diff"]);
            let whole = diff.lines().count();
            let count = |mark: char, head: &str| {
                let line = |l: &&str| l.starts_with(mark) && !l.starts_with(head);
                diff.lines().filter(line).count()
            };
            // A file that comes or goes is given whole, without marks.
            let (added, removed) = match text(&c["kind"]["type"]) {
                "add" => (whole, 0),
                "delete" => (0, whole),
                _ => (count('+', "+++ "), count('-', "--- ")),
            };
            json!({"path":c["path"],"added":added,"removed":removed})
        });
        step["files"] = json!(rows.collect::<Vec<_>>());
    }

    pub fn output(&mut self, core: &Core, id: &str, key: &str, chunk: &str) {
        let Some(step) = self.steps.get_mut(key) else {
            return;
        };
        if step["cut"] == true || chunk.is_empty() {
            return;
        }
        let mut out = text(&step["output"]).to_string();
        let room = (OUTPUT - out.len()).min((2 * 1024 * 1024usize).saturating_sub(self.bytes));
        let mut end = room.min(chunk.len());
        while !chunk.is_char_boundary(end) {
            end -= 1
        }
        out.push_str(&chunk[..end]);
        self.bytes += end;
        step["cut"] = json!(chunk.len() > room);
        step["output"] = json!(out);
        if self
            .last
            .get(key)
            .is_none_or(|t| t.elapsed() > Duration::from_millis(120))
            || step["cut"] == true
        {
            item(core, id, step.clone());
            self.last.insert(key.into(), Instant::now());
        }
    }

    pub fn end(&mut self, core: &Core, id: &str, key: &str, failed: bool, code: Option<i64>) {
        let Some(mut step) = self.steps.remove(key) else {
            return;
        };
        self.last.remove(key);
        step["state"] = json!(if failed || code.is_some_and(|n| n != 0) {
            "failed"
        } else {
            "done"
        });
        step["exitCode"] = json!(code);
        step["endedAt"] = json!(now_ms());
        item(core, id, step);
    }
    pub fn finish(&mut self, core: &Core, id: &str, failed: bool) {
        for key in self.steps.keys().cloned().collect::<Vec<_>>() {
            self.end(core, id, &key, failed, None)
        }
    }

    fn task(&mut self, core: &Core, id: &str, name: &str, input: &Value) {
        if name == "TodoWrite" {
            self.tasks.clear();
        }
        let rows = if name == "TodoWrite" {
            input["todos"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default()
        } else {
            std::slice::from_ref(input)
        };
        for task in rows.iter().take(100) {
            let at = text(&task["taskId"])
                .parse::<usize>()
                .ok()
                .and_then(|i| i.checked_sub(1))
                .unwrap_or(self.tasks.len());
            if at > self.tasks.len() || at >= 100 {
                continue;
            }
            let title = task["subject"]
                .as_str()
                .or_else(|| task["content"].as_str())
                .or_else(|| self.tasks.get(at)?.get("text")?.as_str())
                .unwrap_or("");
            let state = match text(&task["status"]) {
                "completed" => "done",
                "in_progress" => "doing",
                _ => "open",
            };
            let row = json!({"text":protocol::clip(title),"state":state});
            if at == self.tasks.len() {
                self.tasks.push(row)
            } else {
                self.tasks[at] = row
            }
        }
        item(core, id, json!({"kind":"tasks","items":self.tasks}));
    }

    pub fn claude(&mut self, core: &Core, id: &str, v: &Value) {
        let parent = &v["parent_tool_use_id"];
        let u = &v["message"]["usage"];
        if parent.is_null() && u.is_object() {
            self.context = Some(
                [
                    "input_tokens",
                    "output_tokens",
                    "cache_read_input_tokens",
                    "cache_creation_input_tokens",
                ]
                .iter()
                .fold(0u64, |sum, key| sum.saturating_add(number(&u[*key]))),
            );
        }
        match text(&v["type"]) {
            "stream_event" => {
                let ev = &v["event"];
                if ev["delta"]["type"] == "thinking_delta" {
                    let key = self.thinking.get_or_insert_with(new_id).clone();
                    self.start(core, id, &key, "Thinking", "Thinking", parent);
                    self.output(core, id, &key, text(&ev["delta"]["thinking"]));
                } else if ev["type"] == "content_block_stop" {
                    if let Some(key) = self.thinking.take() {
                        self.end(core, id, &key, false, None)
                    }
                }
            }
            "assistant" | "user" => {
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    let name = text(&block["name"]);
                    let input = &block["input"];
                    match text(&block["type"]) {
                        "tool_use" => {
                            if matches!(name, "TodoWrite" | "TaskCreate" | "TaskUpdate") {
                                self.task(core, id, name, input)
                            }
                            if name == "ExitPlanMode" && input["plan"].is_string() {
                                item(
                                    core,
                                    id,
                                    json!({"kind":"plan","text":text(&input["plan"]).chars().take(64000).collect::<String>()}),
                                )
                            }
                            let key = block["id"]
                                .as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(new_id);
                            self.start(
                                core,
                                id,
                                &key,
                                name,
                                &protocol::describe(name, input),
                                parent,
                            );
                        }
                        "tool_result" => {
                            let key = text(&block["tool_use_id"]);
                            let result = &v["tool_use_result"];
                            let code = result["exitCode"]
                                .as_i64()
                                .or_else(|| result["exit_code"].as_i64());
                            self.output(core, id, key, &blocks(&block["content"]));
                            self.end(core, id, key, block["is_error"] == true, code);
                        }
                        _ => {}
                    }
                }
            }
            "system" if v["subtype"] == "compact_boundary" => {
                let m = &v["compact_metadata"];
                item(
                    core,
                    id,
                    json!({"kind":"compacted","before":m["pre_tokens"],"after":m["post_tokens"]}),
                );
            }
            "result" => {
                let u = &v["usage"];
                if u.is_object() {
                    let cached = number(&u["cache_read_input_tokens"]);
                    let input = number(&u["input_tokens"])
                        .saturating_add(number(&u["cache_creation_input_tokens"]));
                    let output = number(&u["output_tokens"]);
                    let limit = v["modelUsage"]
                        .as_object()
                        .and_then(|m| m.values().filter_map(|v| v["contextWindow"].as_u64()).max());
                    tokens(
                        core,
                        id,
                        json!({"input":input,"output":output,"cached":cached,"context":self.context,"contextLimit":limit}),
                    );
                }
            }
            _ => {}
        }
    }
}
