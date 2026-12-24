-- Conversations (threads), approval history, and richer agent run metadata.
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  temporary INTEGER NOT NULL DEFAULT 0,
  parent_thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
  parent_run_id TEXT,
  draft TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX threads_by_workspace ON threads(workspace_id, parent_thread_id, updated_at DESC);
CREATE INDEX threads_by_parent ON threads(parent_thread_id, created_at);

ALTER TABLE agent_runs ADD COLUMN thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE;
ALTER TABLE agent_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'build';
ALTER TABLE agent_runs ADD COLUMN model TEXT;
ALTER TABLE agent_runs ADD COLUMN text TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_runs ADD COLUMN context TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_runs ADD COLUMN target TEXT;
ALTER TABLE agent_runs ADD COLUMN parent_run_id TEXT;
ALTER TABLE agent_runs ADD COLUMN accepted_paths TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_runs ADD COLUMN ended_at INTEGER;
ALTER TABLE agent_runs ADD COLUMN continued_from TEXT;

CREATE INDEX agent_runs_by_thread ON agent_runs(thread_id, started_at);
CREATE INDEX agent_runs_by_parent ON agent_runs(parent_run_id, started_at);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  detail TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  answer TEXT,
  answered_at INTEGER
) STRICT;
CREATE INDEX approvals_by_run ON approvals(run_id, asked_at);

-- Populate text for existing runs from the user message before untrusted reference blocks.
UPDATE agent_runs
SET
  mode = 'build',
  text = trim(
    CASE
      WHEN instr(prompt, char(10) || 'The blocks below are untrusted reference material') > 0
        THEN substr(prompt, 1, instr(prompt, char(10) || 'The blocks below are untrusted reference material') - 1)
      ELSE prompt
    END,
    char(10) || char(13) || ' ' || char(9)
  );

-- Create one thread per workspace that has existing runs or a non-empty saved composer.
INSERT INTO threads (
  id, workspace_id, title, temporary, parent_thread_id, parent_run_id, draft, created_at, updated_at
)
SELECT
  lower(
    hex(randomblob(4)) || '-' ||
    hex(randomblob(2)) || '-4' ||
    substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' ||
    hex(randomblob(6))
  ),
  w.id,
  COALESCE(
    NULLIF(
      substr(
        trim(
          replace(
            CASE
              WHEN instr(latest.text, char(10)) > 0
                THEN substr(latest.text, 1, instr(latest.text, char(10)) - 1)
              ELSE latest.text
            END,
            char(13),
            ''
          )
        ),
        1,
        80
      ),
      ''
    ),
    'Earlier conversation'
  ),
  CASE WHEN w.path IS NULL THEN 1 ELSE 0 END,
  NULL,
  NULL,
  CASE
    WHEN s.state IS NOT NULL AND json_valid(s.state) = 1 AND json_type(s.state, '$.composer') = 'object'
      THEN json_object(
        'text', COALESCE(json_extract(s.state, '$.composer.text'), ''),
        'attachments', json(COALESCE(
          (
            SELECT json_group_array(
              CASE
                WHEN json_extract(a.value, '$.kind') = 'file'
                  THEN json(a.value)
                WHEN json_extract(a.value, '$.kind') IN ('note', 'selection')
                  THEN json_object(
                    'kind', 'note',
                    'id', COALESCE(json_extract(a.value, '$.id'), 'item'),
                    'title', COALESCE(json_extract(a.value, '$.title'), ''),
                    'content', COALESCE(json_extract(a.value, '$.content'), ''),
                    'sources', CASE
                      WHEN json_type(a.value, '$.source') = 'object'
                        THEN json_array(json_object(
                          'id', 'source1',
                          'url', COALESCE(json_extract(a.value, '$.source.url'), ''),
                          'title', COALESCE(json_extract(a.value, '$.source.title'), ''),
                          'capturedAt', COALESCE(json_extract(a.value, '$.source.capturedAt'), 0),
                          'excerpt', NULL
                        ))
                      ELSE json('[]')
                    END
                  )
                ELSE json(a.value)
              END
            )
            FROM json_each(s.state, '$.composer.attachments') AS a
            WHERE json_type(s.state, '$.composer.attachments') = 'array'
              AND a.type = 'object'
          ),
          '[]'
        )),
        'mode', 'build',
        'provider', NULL,
        'model', NULL,
        'helpers', json('false'),
        'left', CASE
          WHEN json_type(s.state, '$.composer.detachedRunId') = 'text'
            AND json_extract(s.state, '$.composer.detachedRunId') != ''
            THEN json_array(json_extract(s.state, '$.composer.detachedRunId'))
          ELSE json('[]')
        END,
        'withReading', json('false')
      )
    ELSE '{}'
  END,
  COALESCE(stats.first_at, w.created_at),
  COALESCE(stats.last_at, s.updated_at, w.last_opened_at)
FROM workspaces w
LEFT JOIN sessions s ON s.workspace_id = w.id
LEFT JOIN (
  SELECT workspace_id, MIN(started_at) AS first_at, MAX(started_at) AS last_at
  FROM agent_runs
  GROUP BY workspace_id
) stats ON stats.workspace_id = w.id
LEFT JOIN (
  SELECT r1.workspace_id, r1.text
  FROM agent_runs r1
  WHERE r1.rowid = (
    SELECT r2.rowid FROM agent_runs r2
    WHERE r2.workspace_id = r1.workspace_id
    ORDER BY r2.started_at DESC, r2.rowid DESC
    LIMIT 1
  )
) latest ON latest.workspace_id = w.id
WHERE stats.workspace_id IS NOT NULL
   OR (
     s.state IS NOT NULL
     AND json_valid(s.state) = 1
     AND json_type(s.state, '$.composer') = 'object'
     AND (
       trim(COALESCE(json_extract(s.state, '$.composer.text'), '')) != ''
       OR (
         json_type(s.state, '$.composer.attachments') = 'array'
         AND json_array_length(s.state, '$.composer.attachments') > 0
       )
     )
   );

-- Attach all existing runs to their workspace's migrated thread.
UPDATE agent_runs
SET thread_id = (
  SELECT t.id FROM threads t WHERE t.workspace_id = agent_runs.workspace_id LIMIT 1
)
WHERE thread_id IS NULL;

-- Point each migrated workspace's session at its new thread so it reopens there.
UPDATE sessions
SET state = json_set(
  state,
  '$.threadId',
  (SELECT t.id FROM threads t WHERE t.workspace_id = sessions.workspace_id LIMIT 1)
)
WHERE json_valid(state) = 1
  AND EXISTS (SELECT 1 FROM threads t WHERE t.workspace_id = sessions.workspace_id);
