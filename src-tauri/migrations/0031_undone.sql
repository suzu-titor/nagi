-- The files of a message were put back to how they were before it. The conversation stays.
ALTER TABLE agent_runs ADD COLUMN undone INTEGER NOT NULL DEFAULT 0;
