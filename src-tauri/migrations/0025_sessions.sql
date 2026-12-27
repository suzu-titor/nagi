-- Keep the actual place of a run even if its thread moves later.
ALTER TABLE agent_runs ADD COLUMN place TEXT;
ALTER TABLE agent_runs ADD COLUMN checkpoint INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_runs ADD COLUMN changed TEXT;
UPDATE threads SET place = '{"kind":"copy"}'
WHERE EXISTS (SELECT 1 FROM agent_runs WHERE thread_id=threads.id AND mode='build');
ALTER TABLE agent_runs ADD COLUMN session_id TEXT;
ALTER TABLE agent_runs ADD COLUMN session_folder TEXT;
