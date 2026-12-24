//! Lead-to-helper delegation (`delegate`, `wait_for_helpers`, `take_changes`)
//! and manual `agent_delegate`.
use crate::{
    agent::{
        approval::{HelperCall, HelperHandler},
        protocol::{Item, Provider},
        schedule::{Agents, Emit, Lane, ThreadChangedEmit},
        start_build_internal,
        threads::{self, ContextAttachment},
        BuildRequest, StoreRef, MAX_PROMPT,
    },
    error::{AppError, Result},
    git::{self, Sandbox},
    store::new_id,
};
use rusqlite::{params, OptionalExtension};
use serde_json::json;
use std::{
    path::PathBuf,
    sync::Arc,
};

pub const MAX_HELPERS_PER_LEAD: usize = 6;
pub const MAX_HELPER_DIFF_CHARS: usize = 60_000;
pub const MAX_HELPER_REPORT_CHARS: usize = 8_000;

/// Single-line prompt without parentheses so Windows `.cmd` installs pass it cleanly.
pub const LEAD_HELPERS_PROMPT: &str = "You have helper tools mcp__nagi__delegate, mcp__nagi__wait_for_helpers, and mcp__nagi__take_changes for independent subtasks. Use helpers only when a task splits cleanly into parallel pieces. Each helper runs in its own separate copy of the project and does not see your conversation, so state everything it needs in the task. Wait for your helpers, pull in any changes you want with take_changes, and give a single clear summary at the end.";

pub const HELPER_PREAMBLE: &str = "You are a helper working on one focused task in your own copy of the project. Work only on the task below. You cannot delegate work to other helpers. When you finish, write a short report of what you changed and checked.";

pub fn clip_helper_diff(diff: &str) -> String {
    let mut chars = diff.chars();
    let head: String = chars.by_ref().take(MAX_HELPER_DIFF_CHARS).collect();
    if chars.next().is_some() {
        format!("{head}\n[Diff truncated at 60,000 characters.]\n")
    } else {
        head
    }
}

pub fn clip_helper_report(report: &str) -> String {
    let trimmed = report.trim();
    let mut chars = trimmed.chars();
    let head: String = chars.by_ref().take(MAX_HELPER_REPORT_CHARS).collect();
    if chars.next().is_some() {
        format!("{head}\n[Report truncated at 8,000 characters.]\n")
    } else {
        head
    }
}

/// Builds the helper's full prompt and context attachments. When the lead shared
/// its current edits, puts a clipped diff in the prompt and keeps the fuller
/// diff in the `file` attachment.
pub fn build_helper_prompt(task: &str, shared_diff: &str) -> (String, Vec<ContextAttachment>) {
    if shared_diff.trim().is_empty() {
        let prompt = format!("{HELPER_PREAMBLE}\n\nTask:\n{task}");
        return (prompt, Vec::new());
    }
    let prompt_diff = clip_helper_diff(shared_diff);
    let prompt = format!(
        "{HELPER_PREAMBLE}\n\n\
         Your copy already starts with these changes from the lead:\n\n\
         ```diff\n{prompt_diff}\n```\n\n\
         Task:\n{task}"
    );
    let context = vec![ContextAttachment::File {
        id: new_id(),
        title: "Changes from the lead".into(),
        path: String::new(),
        content: shared_diff.into(),
    }];
    (prompt, context)
}

#[derive(Clone)]
pub(crate) struct LeadContext {
    pub store: StoreRef,
    pub agents: Agents,
    pub lead_run_id: String,
    pub lead_thread_id: String,
    pub workspace_id: String,
    pub project_root: PathBuf,
    pub provider: Provider,
    pub model: Option<String>,
    pub program: PathBuf,
    pub own_exe: PathBuf,
    pub emit: Emit,
    pub on_thread_changed: ThreadChangedEmit,
}

pub(crate) fn make_helper_handler(ctx: LeadContext) -> HelperHandler {
    Arc::new(move |call| match call {
        HelperCall::Delegate {
            title,
            task,
            include_my_changes,
        } => handle_delegate(&ctx, &title, &task, include_my_changes),
        HelperCall::WaitForHelpers { task_ids } => handle_wait(&ctx, &task_ids),
        HelperCall::TakeChanges { task_id } => handle_take_changes(&ctx, &task_id),
    })
}

fn handle_delegate(
    ctx: &LeadContext,
    title: &str,
    task: &str,
    include_my_changes: bool,
) -> std::result::Result<String, String> {
    let task = task.trim();
    if task.is_empty() {
        return Err("Provide a non-empty task for the helper.".into());
    }
    if task.len() > MAX_PROMPT {
        return Err("That helper task is too large.".into());
    }
    ctx.store
        .with(|s| crate::files::require_trusted(s, &ctx.workspace_id))
        .map_err(|e| e.to_string())?;
    let lead_sandbox = ctx
        .agents
        .sandbox_of(&ctx.lead_run_id)
        .ok_or_else(|| "The lead run is no longer active.".to_string())?;
    let (base_commit, shared_diff) = if include_my_changes {
        let index = ctx.store.with(|s| {
            let folder = s.1.join("runs");
            let _ = std::fs::create_dir_all(&folder);
            folder.join(format!("share-{}.index", new_id()))
        });
        git::snapshot_sandbox(&lead_sandbox, &index).map_err(|e| e.to_string())?
    } else {
        (lead_sandbox.base.clone(), String::new())
    };
    let clean_title = if title.trim().is_empty() {
        threads::auto_title(task).unwrap_or_else(|| "Helper task".into())
    } else {
        title.trim().to_string()
    };
    let (prompt, context) = build_helper_prompt(task, &shared_diff);
    let helper_thread = ctx
        .store
        .with(|s| {
            threads::create_helper_thread(
                s,
                &ctx.workspace_id,
                &ctx.lead_thread_id,
                Some(&ctx.lead_run_id),
                &clean_title,
            )
        })
        .map_err(|e| e.to_string())?;
    let started = start_build_internal(
        ctx.store.clone(),
        ctx.agents.clone(),
        BuildRequest {
            thread_id: helper_thread.id.clone(),
            workspace_id: ctx.workspace_id.clone(),
            parent_thread_id: Some(ctx.lead_thread_id.clone()),
            parent_run_id: Some(ctx.lead_run_id.clone()),
            lane: Lane::Helper,
            provider: ctx.provider,
            model: ctx.model.clone(),
            text: task.to_string(),
            prompt,
            context,
            continue_run_id: None,
            fixed_base_commit: Some(base_commit),
            helpers: false,
            program: ctx.program.clone(),
            own_exe: ctx.own_exe.clone(),
            project_root: ctx.project_root.clone(),
            emit: ctx.emit.clone(),
            on_thread_changed: ctx.on_thread_changed.clone(),
        },
    );
    match started {
        Ok(helper_run_id) => {
            (ctx.on_thread_changed)(&ctx.workspace_id, &ctx.lead_thread_id);
            Ok(json!({ "task_id": helper_run_id }).to_string())
        }
        Err(e) => {
            let _ = ctx.store.with(|s| {
                s.conn()
                    .execute("DELETE FROM threads WHERE id = ?1", [&helper_thread.id])
            });
            Err(e.to_string())
        }
    }
}

fn handle_wait(ctx: &LeadContext, requested: &[String]) -> std::result::Result<String, String> {
    let known: Vec<String> = ctx
        .store
        .with(|s| -> Result<Vec<String>> {
            let conn = s.conn();
            let mut q = conn.prepare(
                "SELECT id FROM agent_runs WHERE parent_run_id = ?1 ORDER BY started_at ASC, rowid ASC",
            )?;
            let rows = q.query_map([&ctx.lead_run_id], |r| r.get::<_, String>(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(|e| e.to_string())?;
    let targets: Vec<String> = if requested.is_empty() {
        known
    } else {
        for id in requested {
            if !known.contains(id) {
                return Err(format!("Unknown helper task id: {id}"));
            }
        }
        requested.to_vec()
    };
    if targets.is_empty() {
        return Ok("[]".into());
    }
    if !ctx.agents.wait_for_helpers(&ctx.lead_run_id, &targets) {
        return Err("Cancelled.".into());
    }
    struct HelperWaitRow {
        state: String,
        message: Option<String>,
        transcript: String,
        sandbox: String,
        base: String,
        review: String,
        title: String,
    }
    let mut results = Vec::new();
    for tid in targets {
        let row = ctx
            .store
            .with(|s| -> Result<Option<HelperWaitRow>> {
                Ok(s.conn()
                    .query_row(
                        "SELECT r.state, r.message, r.transcript, r.sandbox, r.base, r.review, t.title
                         FROM agent_runs r
                         JOIN threads t ON t.id = r.thread_id
                         WHERE r.id = ?1",
                        [&tid],
                        |r| {
                            Ok(HelperWaitRow {
                                state: r.get(0)?,
                                message: r.get(1)?,
                                transcript: r.get(2)?,
                                sandbox: r.get(3)?,
                                base: r.get(4)?,
                                review: r.get(5)?,
                                title: r.get(6)?,
                            })
                        },
                    )
                    .optional()?)
            })
            .map_err(|e| e.to_string())?;
        let Some(HelperWaitRow {
            state,
            message,
            transcript: transcript_raw,
            sandbox: sandbox_path,
            base,
            review,
            title,
        }) = row
        else {
            continue;
        };
        let items: Vec<Item> = serde_json::from_str(&transcript_raw).unwrap_or_default();
        // Return only the helper's final text block, clipped so lead context stays bounded.
        let report = items
            .into_iter()
            .rev()
            .find_map(|i| match i {
                Item::Text { text } if !text.trim().is_empty() => Some(clip_helper_report(&text)),
                _ => None,
            })
            .unwrap_or_default();
        let (files, diff) = if review == "open" && !sandbox_path.is_empty() {
            let sb = Sandbox {
                root: PathBuf::from(&sandbox_path),
                base,
            };
            match git::proposal(&sb) {
                Ok((f, d)) => (f, clip_helper_diff(&d)),
                Err(_) => (Vec::new(), String::new()),
            }
        } else {
            (Vec::new(), String::new())
        };
        results.push(json!({
            "task_id": tid,
            "title": title,
            "state": state,
            "message": message,
            "report": report,
            "files": files,
            "diff": diff,
        }));
    }
    Ok(serde_json::Value::Array(results).to_string())
}

fn handle_take_changes(ctx: &LeadContext, task_id: &str) -> std::result::Result<String, String> {
    if task_id.trim().is_empty() {
        return Err("Provide a helper task_id.".into());
    }
    // Serialize with other take_changes, accept, reject, and continue calls.
    let _guard = ctx.agents.accept_guard();
    let lead_sandbox = ctx
        .agents
        .sandbox_of(&ctx.lead_run_id)
        .ok_or_else(|| "The lead run is no longer active.".to_string())?;
    if ctx.agents.is_active(task_id) {
        return Err("Wait for that helper to finish before taking its changes.".into());
    }
    struct HelperTakeRow {
        sandbox: String,
        base: String,
        review: String,
        parent_run_id: Option<String>,
    }
    let row = ctx
        .store
        .with(|s| -> Result<Option<HelperTakeRow>> {
            Ok(s.conn()
                .query_row(
                    "SELECT sandbox, base, review, parent_run_id FROM agent_runs WHERE id = ?1",
                    [task_id],
                    |r| {
                        Ok(HelperTakeRow {
                            sandbox: r.get(0)?,
                            base: r.get(1)?,
                            review: r.get(2)?,
                            parent_run_id: r.get(3)?,
                        })
                    },
                )
                .optional()?)
        })
        .map_err(|e| e.to_string())?;
    let Some(HelperTakeRow {
        sandbox: sandbox_path,
        base,
        review,
        parent_run_id,
    }) = row
    else {
        return Err("That helper task does not exist.".into());
    };
    if parent_run_id.as_deref() != Some(ctx.lead_run_id.as_str()) {
        return Err("That helper does not belong to this run.".into());
    }
    if review == "none" {
        return Err("That helper made no changes.".into());
    }
    if review != "open" {
        return Err("That helper's changes were already handled.".into());
    }
    let helper_sandbox = Sandbox {
        root: PathBuf::from(&sandbox_path),
        base,
    };
    let files = git::proposal_files(&helper_sandbox).map_err(|e| e.to_string())?;
    if files.is_empty() {
        return Err("That helper made no changes.".into());
    }
    let paths: Vec<String> = files.into_iter().map(|f| f.path).collect();
    // Canonicalize lead sandbox root so `files::resolve` matches paths on Windows.
    let lead_root = std::fs::canonicalize(&lead_sandbox.root).map_err(|e| e.to_string())?;
    git::accept(&lead_root, &helper_sandbox, &paths).map_err(|e| e.to_string())?;
    let updated = ctx
        .store
        .with(|s| -> Result<usize> {
            Ok(s.conn().execute(
                "UPDATE agent_runs SET review = 'merged' WHERE id = ?1 AND review = 'open'",
                params![task_id],
            )?)
        })
        .map_err(|e| e.to_string())?;
    if updated == 0 {
        return Err("That helper's changes were already handled.".into());
    }
    let _ = git::discard(&ctx.project_root, &helper_sandbox);
    (ctx.on_thread_changed)(&ctx.workspace_id, &ctx.lead_thread_id);
    Ok(json!({ "merged": paths }).to_string())
}

/// Validates a `shareRunId` for manual `agent_delegate` and snapshots its open copy.
pub(crate) fn snapshot_shared_run(
    store: &crate::store::Store,
    agents: &Agents,
    workspace_id: &str,
    share_run_id: &str,
) -> Result<(String, String)> {
    if agents.is_active(share_run_id) {
        return Err(AppError::Invalid(
            "Wait for that run to finish before sharing its changes.".into(),
        ));
    }
    let row: Option<(String, String, String, String)> = store
        .conn()
        .query_row(
            "SELECT workspace_id, sandbox, base, review FROM agent_runs WHERE id = ?1",
            [share_run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((ws, root, base, review)) = row else {
        return Err(AppError::NotFound("That run no longer exists.".into()));
    };
    if ws != workspace_id {
        return Err(AppError::Invalid(
            "That run belongs to a different project.".into(),
        ));
    }
    if review != "open" || root.is_empty() {
        return Err(AppError::Invalid(
            "That run has no open changes to share.".into(),
        ));
    }
    let sandbox = Sandbox {
        root: PathBuf::from(root),
        base,
    };
    let folder = store.1.join("runs");
    std::fs::create_dir_all(&folder)?;
    let index = folder.join(format!("share-{}.index", new_id()));
    git::snapshot_sandbox(&sandbox, &index)
}
