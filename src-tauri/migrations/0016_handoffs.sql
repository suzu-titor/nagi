-- Work that a conversation handed on: a research that looks things up, or a build.
CREATE TABLE handoffs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('research', 'build')),
  -- Where the person asked for it. Null for one begun on the home of Research.
  from_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
  -- Where it went.
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  research_id TEXT REFERENCES research(id) ON DELETE CASCADE,
  -- What the person wrote.
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('working', 'done', 'failed', 'stopped')),
  -- What it looked for, found and read, for the interface.
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX handoffs_by_from ON handoffs(from_thread_id);
CREATE INDEX handoffs_by_research ON handoffs(research_id);
