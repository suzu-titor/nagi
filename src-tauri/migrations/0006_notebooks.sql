-- Notebooks hold pages. Each workspace that already has notes gets one
-- "Notes" notebook, and each old single source becomes one note_sources row.

CREATE TABLE notebooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  color TEXT NOT NULL,
  symbol TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE INDEX notebooks_by_workspace ON notebooks(workspace_id, deleted_at, updated_at DESC);

INSERT INTO notebooks (id, workspace_id, title, color, symbol, created_at, updated_at, deleted_at)
SELECT
  lower(hex(randomblob(16))),
  workspace_id,
  'Notes',
  'sand',
  'book',
  MIN(created_at),
  MAX(updated_at),
  NULL
FROM notes
GROUP BY workspace_id;

CREATE TABLE notes_migrated (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;

INSERT INTO notes_migrated (
  id, workspace_id, notebook_id, title, body, position, created_at, updated_at, deleted_at
)
SELECT
  n.id,
  n.workspace_id,
  b.id,
  n.title,
  n.body,
  ROW_NUMBER() OVER (PARTITION BY n.workspace_id ORDER BY n.created_at, n.id) - 1,
  n.created_at,
  n.updated_at,
  n.deleted_at
FROM notes n
JOIN notebooks b ON b.workspace_id = n.workspace_id;

CREATE TABLE note_sources (
  note_id TEXT NOT NULL REFERENCES notes_migrated(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  excerpt TEXT,
  position INTEGER NOT NULL,
  PRIMARY KEY (note_id, id)
) STRICT;

INSERT INTO note_sources (note_id, id, url, title, captured_at, excerpt, position)
SELECT
  id,
  'source1',
  source_url,
  COALESCE(source_title, ''),
  COALESCE(captured_at, 0),
  NULL,
  0
FROM notes
WHERE source_url IS NOT NULL;

DROP TABLE notes;
ALTER TABLE notes_migrated RENAME TO notes;

CREATE INDEX notes_by_workspace ON notes(workspace_id, deleted_at, updated_at DESC);
CREATE INDEX notes_by_notebook ON notes(notebook_id, deleted_at, position);

-- Live pages numbered from 0, still ordered by created_at.
UPDATE notes
SET position = (
  SELECT COUNT(*)
  FROM notes AS earlier
  WHERE earlier.notebook_id = notes.notebook_id
    AND earlier.deleted_at IS NULL
    AND (
      earlier.created_at < notes.created_at
      OR (earlier.created_at = notes.created_at AND earlier.id < notes.id)
    )
)
WHERE deleted_at IS NULL;
