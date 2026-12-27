-- Keep the actual place of a run even if its thread moves later.
ALTER TABLE agent_runs ADD COLUMN place TEXT;
ALTER TABLE agent_runs ADD COLUMN checkpoint INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_runs ADD COLUMN changed TEXT;
UPDATE threads SET place = '{"kind":"copy"}'
WHERE EXISTS (SELECT 1 FROM agent_runs WHERE thread_id=threads.id AND mode='build');
ALTER TABLE agent_runs ADD COLUMN session_id TEXT;
ALTER TABLE agent_runs ADD COLUMN session_folder TEXT;

ALTER TABLE threads ADD COLUMN queue_held INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN send_after TEXT;
CREATE TABLE waiting_messages(
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    context TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('build','ask')),
    queued_at INTEGER NOT NULL,
    options TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX messages_by_thread ON waiting_messages(thread_id,priority DESC);

ALTER TABLE agent_runs ADD COLUMN tokens TEXT;
ALTER TABLE agent_runs ADD COLUMN choices TEXT;
ALTER TABLE agent_runs ADD COLUMN choice_history TEXT NOT NULL DEFAULT '[]';

-- Pictures and files added to messages. The bytes lie in the folder "uploads".
CREATE TABLE uploads(
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;
