CREATE TABLE recovered_records (
  kind TEXT NOT NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  original BLOB NOT NULL,
  recovered_at INTEGER NOT NULL
) STRICT;
