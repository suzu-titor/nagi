-- Research projects, their sources and highlights.

-- Existing covers stay cloth, without a picture.
ALTER TABLE notebooks ADD COLUMN texture TEXT NOT NULL DEFAULT 'cloth';
-- The name of a file in the covers folder, never a path.
ALTER TABLE notebooks ADD COLUMN picture TEXT;

CREATE TABLE research (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  question TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ongoing' CHECK (status IN ('ongoing', 'done')),
  -- Both can go away on their own. The research stays.
  notebook_id TEXT REFERENCES notebooks(id) ON DELETE SET NULL,
  thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  archived_at INTEGER,
  deleted_at INTEGER
) STRICT;
CREATE INDEX research_by_workspace ON research(workspace_id, deleted_at, opened_at DESC);
CREATE INDEX research_by_notebook ON research(notebook_id);
CREATE INDEX research_by_thread ON research(thread_id);

CREATE TABLE research_folders (
  id TEXT PRIMARY KEY,
  research_id TEXT NOT NULL REFERENCES research(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE INDEX research_folders_by_research ON research_folders(research_id, deleted_at, position);

CREATE TABLE research_sources (
  id TEXT PRIMARY KEY,
  research_id TEXT NOT NULL REFERENCES research(id) ON DELETE CASCADE,
  -- A deleted folder can come back with its sources, so they still name it.
  folder_id TEXT REFERENCES research_folders(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'selection', 'file', 'note')),
  -- One of these three, by kind.
  url TEXT,
  path TEXT,
  note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  characters INTEGER NOT NULL,
  omitted TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL,
  read_at INTEGER,
  opened_at INTEGER,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE INDEX research_sources_by_research ON research_sources(research_id, deleted_at, position);
CREATE INDEX research_sources_by_folder ON research_sources(folder_id);
CREATE INDEX research_sources_by_note ON research_sources(note_id);

-- Apart from the rest, so that a list of sources never reads their texts.
CREATE TABLE research_texts (
  source_id TEXT PRIMARY KEY REFERENCES research_sources(id) ON DELETE CASCADE,
  blocks TEXT NOT NULL
) STRICT;

-- Offsets count UTF-16 units, as the interface does. A passage that is no
-- longer in the kept text has no block, and keeps its words.
CREATE TABLE research_highlights (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES research_sources(id) ON DELETE CASCADE,
  block_id TEXT,
  start_at INTEGER NOT NULL,
  end_block_id TEXT,
  end_at INTEGER NOT NULL,
  color TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE INDEX research_highlights_by_source ON research_highlights(source_id, deleted_at);
