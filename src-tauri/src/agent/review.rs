//! Changes that wait for a decision, and the one guarded way to decide.
//!
//! Adding, discarding, taking over by a lead, and carrying on all go through
//! `Decision`. It holds one lock for the whole app, so exactly one of them wins.
use super::{
    schedule::Agents,
    threads::{AgentProposal, ProposalFile},
};
use crate::{
    error::{AppError, Result},
    files::project_root,
    git::{self, Sandbox},
    store::Store,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::MutexGuard,
    time::Duration,
};

const HANDLED: &str = "These changes were already handled.";
const GONE: &str = "The copy that held these changes is gone. Discard them to finish.";

/// A run whose changes wait for a decision.
pub(crate) struct Open {
    pub run_id: String,
    pub workspace_id: String,
    pub thread_id: String,
    pub parent_thread_id: Option<String>,
    pub copy: Sandbox,
}

pub(crate) fn find_open(store: &Store, agents: &Agents, run_id: &str) -> Result<Open> {
    if agents.is_active(run_id) {
        return Err(AppError::Invalid(
            "Wait for the agent to finish, or stop it first.".into(),
        ));
    }
    let found = store
        .conn()
        .query_row(
            "SELECT r.workspace_id, r.thread_id, t.parent_thread_id, r.sandbox, r.base,
                    r.left_out, r.review, w.path
             FROM agent_runs r
             JOIN threads t ON t.id = r.thread_id
             JOIN workspaces w ON w.id = r.workspace_id
             WHERE r.id = ?1",
            [run_id],
            |r| {
                let project: Option<String> = r.get(7)?;
                let left_out: String = r.get(5)?;
                let copy = Sandbox::at(
                    Path::new(&project.unwrap_or_default()),
                    r.get::<_, String>(3)?.into(),
                    r.get(4)?,
                )
                .without(serde_json::from_str(&left_out).unwrap_or_default());
                let open = Open {
                    run_id: run_id.into(),
                    workspace_id: r.get(0)?,
                    thread_id: r.get(1)?,
                    parent_thread_id: r.get(2)?,
                    copy,
                };
                Ok((open, r.get::<_, String>(6)?))
            },
        )
        .optional()?;
    match found {
        Some((open, review)) if review == "open" && !open.copy.root.as_os_str().is_empty() => {
            Ok(open)
        }
        Some(_) => Err(AppError::Invalid(HANDLED.into())),
        None => Err(AppError::NotFound("That run no longer exists.".into())),
    }
}

/// The right to decide about one run's changes. Nobody else can meanwhile.
pub(crate) struct Decision<'a> {
    pub open: Open,
    agents: &'a Agents,
    _only: MutexGuard<'a, ()>,
}

impl<'a> Decision<'a> {
    pub fn begin(store: &Store, agents: &'a Agents, run_id: &str) -> Result<Self> {
        let only = agents.deciding();
        Ok(Self {
            open: find_open(store, agents, run_id)?,
            agents,
            _only: only,
        })
    }

    /// Records the decision. Nothing else sets these states.
    pub fn settle(&self, conn: &Connection, review: &str, accepted: &[String]) -> Result<()> {
        let changed = conn.execute(
            "UPDATE agent_runs SET review = ?2, accepted_paths = ?3
             WHERE id = ?1 AND review = 'open'",
            params![self.open.run_id, review, serde_json::to_string(accepted)?],
        )?;
        if changed == 1 {
            Ok(())
        } else {
            Err(AppError::Invalid(HANDLED.into()))
        }
    }

    /// Records the decision, then removes the copy and whatever still runs from it.
    pub fn close(self, store: &Store, review: &str, accepted: &[String]) -> Result<Open> {
        self.agents.previews().stop_run(&self.open.run_id);
        self.settle(&store.conn(), review, accepted)?;
        let root = project_root(store, &self.open.workspace_id).ok();
        remove_copy(store, root.as_deref(), &self.open.copy);
        Ok(self.open)
    }
}

/// Removes a copy as far as possible. What another program still holds open is
/// removed when Nagi starts again.
pub(crate) fn remove_copy(store: &Store, project: Option<&Path>, copy: &Sandbox) {
    if project.is_some_and(|root| git::discard(root, copy).is_ok()) {
        return;
    }
    // Git cannot help without the project, but the folder is Nagi's own.
    if copy.root.parent() != Some(&store.1.join("runs")) {
        return;
    }
    for wait in [0, 200, 500, 1000] {
        std::thread::sleep(Duration::from_millis(wait));
        if std::fs::remove_dir_all(&copy.root).is_ok() || !copy.root.exists() {
            break;
        }
    }
    if let Some(root) = project {
        let _ = git::discard(root, copy);
    }
}

pub(crate) fn proposal(store: &Store, agents: &Agents, run_id: &str) -> Result<AgentProposal> {
    let open = find_open(store, agents, run_id)?;
    let root = project_root(store, &open.workspace_id)?;
    if !open.copy.root.is_dir() {
        return Err(AppError::Unavailable(GONE.into()));
    }
    let (changed, diff) = git::proposal(&open.copy, None)?;
    let others = others(store, agents, &open, &root)?;
    let paths: Vec<String> = changed.iter().map(|f| f.path.clone()).collect();
    let fits = git::check_fits(&root, &open.copy, &paths)?;
    let files = changed
        .into_iter()
        .zip(fits)
        .map(|(file, fit)| ProposalFile {
            also_in: others
                .iter()
                .filter(|(_, paths)| paths.contains(&file.path))
                .map(|(id, _)| id.clone())
                .collect(),
            path: file.path,
            status: file.status,
            fit,
        })
        .collect();
    Ok(AgentProposal {
        run_id: run_id.into(),
        files,
        diff,
    })
}

/// What other undecided runs in the same project changed.
fn others(
    store: &Store,
    agents: &Agents,
    open: &Open,
    root: &Path,
) -> Result<Vec<(String, HashSet<String>)>> {
    let copies: Vec<(String, Sandbox)> = {
        let conn = store.conn();
        let mut query = conn.prepare(
            "SELECT id, sandbox, base FROM agent_runs
             WHERE workspace_id = ?1 AND id != ?2 AND review = 'open' AND sandbox != ''
             ORDER BY queued_at, rowid",
        )?;
        let rows = query.query_map([&open.workspace_id, &open.run_id], |r| {
            let at: String = r.get(1)?;
            Ok((r.get(0)?, Sandbox::at(root, at.into(), r.get(2)?)))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    Ok(copies
        .into_iter()
        .filter(|(id, copy)| !agents.is_active(id) && copy.root.is_dir())
        .filter_map(|(id, copy)| Some((id, git::changed_paths_readonly(&copy).ok()?)))
        .collect())
}

pub(crate) fn accept(
    store: &Store,
    agents: &Agents,
    run_id: &str,
    paths: &[String],
) -> Result<Open> {
    let decision = Decision::begin(store, agents, run_id)?;
    if agents.any(|_, about| about.parent_run_id.as_deref() == Some(run_id)) {
        return Err(AppError::Invalid(
            "Wait for this run's helpers to finish, or stop them first.".into(),
        ));
    }
    if !decision.open.copy.root.is_dir() {
        return Err(AppError::Unavailable(GONE.into()));
    }
    let root = project_root(store, &decision.open.workspace_id)?;
    git::accept(&git::Project::at(&root), &decision.open.copy, paths)?;
    decision.close(store, "accepted", paths).map_err(|e| {
        // Adding the same files again does nothing but record it.
        AppError::Unavailable(format!(
            "The files are in your project, but Nagi could not save that. Add them once more. {e}"
        ))
    })
}

pub(crate) fn reject(store: &Store, agents: &Agents, run_id: &str) -> Result<Open> {
    Decision::begin(store, agents, run_id)?.close(store, "rejected", &[])
}

/// Hands a run's undecided changes to a new helper as a commit to start from.
pub(crate) fn share(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
    run_id: &str,
    index: &Path,
) -> Result<git::Shared> {
    let decision = Decision::begin(store, agents, run_id)?;
    if decision.open.workspace_id != workspace_id {
        return Err(AppError::Invalid(
            "That run belongs to a different project.".into(),
        ));
    }
    if !decision.open.copy.root.is_dir() {
        return Err(AppError::Unavailable(GONE.into()));
    }
    let mut shared = git::snapshot_sandbox(&decision.open.copy, index)?;
    shared
        .left_out
        .extend(decision.open.copy.left_out.iter().cloned());
    Ok(shared)
}

/// The folder a preview of a run's proposed files is served from. `serve` runs
/// while nobody can decide about them, so the preview is known before the copy
/// can go away.
pub(crate) fn with_copy<T>(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
    run_id: &str,
    serve: impl FnOnce(PathBuf) -> Result<T>,
) -> Result<T> {
    let decision = Decision::begin(store, agents, run_id)?;
    if decision.open.workspace_id != workspace_id {
        return Err(AppError::Invalid(
            "That run belongs to a different project.".into(),
        ));
    }
    let root = std::fs::canonicalize(&decision.open.copy.root)
        .map_err(|_| AppError::Unavailable(GONE.into()))?;
    serve(root)
}
