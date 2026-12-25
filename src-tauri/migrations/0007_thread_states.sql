-- Conversations that are pinned, settled, archived or have something new in them.
ALTER TABLE threads ADD COLUMN pinned_at INTEGER;
ALTER TABLE threads ADD COLUMN settled_at INTEGER;
ALTER TABLE threads ADD COLUMN archived_at INTEGER;
-- When it was last taken back. It is not settled by itself soon after that.
ALTER TABLE threads ADD COLUMN restored_at INTEGER;
-- Whatever ended after this is new to the person.
ALTER TABLE threads ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0;

ALTER TABLE agent_runs ADD COLUMN effort TEXT;
-- The branch the project was on when a build began.
ALTER TABLE agent_runs ADD COLUMN branch TEXT;
-- A build that ended with a question to the person.
ALTER TABLE agent_runs ADD COLUMN asks INTEGER NOT NULL DEFAULT 0;

-- Nothing from before this counts as new.
UPDATE threads SET seen_at = max(updated_at, COALESCE(
  (SELECT max(COALESCE(r.ended_at, r.queued_at)) FROM agent_runs r WHERE r.thread_id = threads.id), 0));

-- How a project looks in the list. Its picture is a file in the folder `logos`.
CREATE TABLE project_looks (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  logo INTEGER NOT NULL DEFAULT 0,
  folded INTEGER NOT NULL DEFAULT 0
) STRICT;
