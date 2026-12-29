-- A build works in a conversation of the Build service, which is not among Nagi's own.
CREATE TABLE handoffs_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('research', 'build')),
  from_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- Null when it works in the Build service. Its detail names the conversation there.
  thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
  research_id TEXT REFERENCES research(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('working', 'done', 'failed', 'stopped')),
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (thread_id IS NOT NULL OR kind = 'build')
) STRICT;
INSERT INTO handoffs_new
  SELECT id, kind, from_thread_id, workspace_id, thread_id, research_id, text, state, detail,
    created_at, updated_at FROM handoffs ORDER BY rowid;
DROP TABLE handoffs;
ALTER TABLE handoffs_new RENAME TO handoffs;
CREATE INDEX handoffs_by_from ON handoffs(from_thread_id);
CREATE INDEX handoffs_by_research ON handoffs(research_id);
