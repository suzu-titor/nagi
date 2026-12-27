//! The only folders a build may use are the trusted project, its registered
//! worktrees and copies made here. A path supplied by the interface is never authority.
use super::{
    runs::{BuildRequest, Core},
    schedule::UsualPlace,
    threads::{self, Origin, Thread},
    Agents, StoreRef,
};
use crate::{
    checkpoint,
    commits::WorkPlace,
    error::{AppError, Result},
    files::{plain, require_trusted},
    git::{self, Sandbox},
    store::Store,
    worktree,
};
use rusqlite::params;
use std::path::{Path, PathBuf};
use tauri::State;

fn registered(store: &Store, workspace: &str, path: &str) -> Result<PathBuf> {
    let want = std::fs::canonicalize(path)?;
    for tree in worktree::list(store, workspace)? {
        if std::fs::canonicalize(&tree.path).ok().as_ref() == Some(&want) {
            return Ok(PathBuf::from(tree.path));
        }
    }
    Err(AppError::Invalid(
        "That worktree no longer belongs to this project.".into(),
    ))
}

fn record(db: &rusqlite::Connection, id: &str, place: Option<&WorkPlace>) -> Result<()> {
    let path = match place {
        Some(WorkPlace::Worktree { path, .. }) => path.as_ref(),
        _ => None,
    };
    db.execute(
        "UPDATE threads SET place=?2,work_path=?3 WHERE id=?1",
        params![id, place.map(serde_json::to_string).transpose()?, path],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn thread_set_place(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    thread_id: String,
    mut place: Option<WorkPlace>,
) -> Result<Thread> {
    let thread = threads::get_thread(&store, &thread_id)?;
    require_trusted(&store, &thread.workspace_id)?;
    if let Some(WorkPlace::Worktree {
        path: Some(path),
        branch,
        ..
    }) = &mut place
    {
        let root = registered(&store, &thread.workspace_id, path)?;
        *path = root.to_string_lossy().into_owned();
        *branch = git::branch_name(&root);
    }
    let db = store.conn();
    threads::require_quiet(&db, &agents, &thread_id)?;
    if thread.parent_thread_id.is_some() || threads::find(&db,&thread_id)?.workspace_id!=thread.workspace_id ||
        db.query_row("SELECT EXISTS(SELECT 1 FROM agent_runs WHERE thread_id=?1 AND mode='build' AND review!='elsewhere')",[&thread_id],|r|r.get::<_,bool>(0))? {
        return Err(AppError::Invalid("Choose where to work before the first build.".into()));
    }
    record(&db, &thread_id, place.as_ref())?;
    let thread = threads::find(&db, &thread_id)?;
    agents.changed(&thread.workspace_id, &thread_id);
    Ok(thread)
}

/// Whether something from the web or a research came into this conversation before. Then a
/// build starts in Nagi's copy, unless the person chose another place.
fn heard_from_outside(store: &Store, thread: &Thread) -> Result<bool> {
    let db = store.conn();
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM handoffs WHERE thread_id=?1)",
        [&thread.id],
        |r| r.get(0),
    )? {
        return Ok(true);
    }
    let mut asked =
        db.prepare("SELECT context FROM agent_runs WHERE thread_id=?1 AND mode='ask'")?;
    let mut rows = asked.query([&thread.id])?;
    while let Some(row) = rows.next()? {
        let context: Vec<threads::ContextAttachment> =
            serde_json::from_str(&row.get::<_, String>(0)?).unwrap_or_default();
        if context.iter().any(|a| a.from_outside()) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn resolve(store: &Store, req: &BuildRequest, usual: UsualPlace) -> Result<WorkPlace> {
    if req.place.parent_thread_id.is_some() || req.continue_run_id.is_some() {
        return Ok(WorkPlace::Copy);
    }
    let thread = threads::get_thread(store, &req.place.thread_id)?;
    if let Some(place) = thread.place {
        return Ok(place);
    }
    if thread.origin != Some(Origin::Build)
        || req.message.context.iter().any(|a| a.from_outside())
        || heard_from_outside(store, &thread)?
    {
        return Ok(WorkPlace::Copy);
    }
    Ok(match usual {
        UsualPlace::Project => WorkPlace::Project,
        UsualPlace::Copy => WorkPlace::Copy,
        UsualPlace::Worktree => WorkPlace::Worktree {
            branch: None,
            base: None,
            path: None,
        },
    })
}

pub fn save(db: &rusqlite::Connection, thread: &Thread, id: &str, place: &WorkPlace) -> Result<()> {
    if thread.place.as_ref().is_some_and(|p| p != place) {
        return Err(AppError::Invalid(
            "The working folder changed. Open the conversation again.".into(),
        ));
    }
    record(db, &thread.id, Some(place))?;
    db.execute(
        "UPDATE agent_runs SET place=?2 WHERE id=?1",
        params![id, serde_json::to_string(place)?],
    )?;
    Ok(())
}

pub(super) struct Working<'a> {
    folder: PathBuf,
    id: &'a str,
}
impl Drop for Working<'_> {
    fn drop(&mut self) {
        checkpoint::mark_idle(&self.folder, self.id)
    }
}
impl<'a> Working<'a> {
    pub fn begin(
        store: &Store,
        agents: &Agents,
        req: &BuildRequest,
        id: &'a str,
        copy: Option<&Sandbox>,
    ) -> Result<(Self, Sandbox)> {
        let thread = &req.place.thread_id;
        let mut setup = false;
        let root = if let Some(copy) = copy {
            copy.root.clone()
        } else {
            match threads::get_thread(store, thread)?.place {
                Some(WorkPlace::Project) => req.project_root.clone(),
                Some(WorkPlace::Worktree {
                    path: Some(path),
                    branch,
                    ..
                }) => {
                    if let (false, Some(branch)) = (Path::new(&path).exists(), branch) {
                        worktree::bring_back(&req.project_root, Path::new(&path), &branch)?;
                        setup = true;
                    }
                    registered(store, &req.place.workspace_id, &path)?
                }
                Some(WorkPlace::Worktree {
                    path: None,
                    branch,
                    base,
                }) => {
                    let (root, name) = worktree::create(
                        &req.project_root,
                        &req.message.text,
                        branch.as_deref(),
                        base.as_deref(),
                    )?;
                    let place = WorkPlace::Worktree {
                        path: Some(plain(&root).to_string_lossy().into_owned()),
                        branch: Some(name),
                        base,
                    };
                    let mut db = store.conn();
                    let tx = db.transaction()?;
                    record(&tx, thread, Some(&place))?;
                    tx.execute(
                        "UPDATE agent_runs SET place=?2 WHERE id=?1",
                        params![id, serde_json::to_string(&place)?],
                    )?;
                    tx.commit()?;
                    setup = true;
                    root
                }
                _ => return Err(AppError::Invalid("Choose a working folder first.".into())),
            }
        };
        let guard = Self {
            folder: root.clone(),
            id,
        };
        if let Some(copy) = copy {
            copy.check_link()?;
        }
        checkpoint::mark_working(&root, id);
        // Before the checkpoint, so that what it changes is not the agent's work.
        if setup {
            let hold = |script| agents.attach(id, script);
            worktree::run_setup(store, &req.place.workspace_id, &root, hold)?;
        }
        let kept = checkpoint::before_run(&root, id)?;
        let work = copy
            .cloned()
            .unwrap_or_else(|| Sandbox::working(root, kept.commit).without(kept.left_out));
        let branch = git::branch_name(if copy.is_some() {
            &req.project_root
        } else {
            &work.root
        });
        store.conn().execute(
            "UPDATE agent_runs SET checkpoint=1,branch=?2 WHERE id=?1",
            params![id, branch],
        )?;
        Ok((guard, work))
    }

    pub fn finish(self, core: &Core, workspace: &str, copy: Option<&Sandbox>) {
        if copy.is_some_and(|c| c.check_link().is_err()) {
            return;
        }
        if let Ok(files) = checkpoint::changed(&self.folder, self.id) {
            let _ = core.store.with(|s| {
                s.conn().execute(
                    "UPDATE agent_runs SET changed=?2 WHERE id=?1",
                    params![self.id, serde_json::to_string(&files).ok()],
                )
            });
        }
        match &core.store {
            #[cfg(test)]
            StoreRef::Direct(_) => (),
            StoreRef::App(app) => {
                crate::windowing::tell(
                    app,
                    "work:changed",
                    serde_json::json!({"workspaceId":workspace,"path":plain(&self.folder)}),
                );
            }
        }
    }
}
