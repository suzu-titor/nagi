-- Builds that start at a time the person chose, while Nagi is open.
CREATE TABLE scheduled_tasks(
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    text TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT,
    effort TEXT,
    -- Null leaves the speed to the assistant's own set-up.
    fast INTEGER,
    -- Null follows the settings, as for a build started by hand.
    permission TEXT,
    place TEXT,
    times TEXT NOT NULL,
    same_thread INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER,
    -- The latest time that passed while Nagi was closed, until the person decided about it.
    missed_at INTEGER,
    -- The provider's limit is used up until then.
    waits_until INTEGER,
    -- What it last did, and in which conversation.
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    last_at INTEGER,
    last_text TEXT,
    problem TEXT,
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX scheduled_tasks_by_time ON scheduled_tasks(next_at);

-- Tool servers for builds. The values of their variables and headers are sealed for this
-- Windows account, and `names` says what they are called.
CREATE TABLE tool_servers(
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    command TEXT,
    args TEXT NOT NULL DEFAULT '[]',
    url TEXT,
    names TEXT NOT NULL DEFAULT '[]',
    sealed BLOB,
    -- Whether projects have it that say nothing else.
    everywhere INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE tool_server_projects(
    server_id TEXT NOT NULL REFERENCES tool_servers(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    used INTEGER NOT NULL,
    PRIMARY KEY(server_id, workspace_id)
) STRICT;

ALTER TABLE agent_runs ADD COLUMN fast INTEGER;
