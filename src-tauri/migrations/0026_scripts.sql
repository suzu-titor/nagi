-- Project scripts that stand ready in Build.
CREATE TABLE IF NOT EXISTS project_scripts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  command TEXT NOT NULL,
  on_worktree INTEGER NOT NULL DEFAULT 0,
  url TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_project_scripts_workspace
  ON project_scripts(workspace_id, position);
