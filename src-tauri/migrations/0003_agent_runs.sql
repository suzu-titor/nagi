CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  prompt TEXT NOT NULL,
  state TEXT NOT NULL,
  message TEXT,
  transcript TEXT NOT NULL DEFAULT '[]',
  review TEXT NOT NULL,
  sandbox TEXT NOT NULL,
  base TEXT NOT NULL,
  started_at INTEGER NOT NULL
) STRICT;
CREATE INDEX agent_runs_by_workspace ON agent_runs(workspace_id, started_at);
