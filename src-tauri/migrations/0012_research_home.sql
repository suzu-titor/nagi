-- The home of Research: favourites, previews of notebooks and the question being written.

ALTER TABLE notebooks ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));
ALTER TABLE research ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));

-- Finds the page of a notebook that changed last without reading any text.
CREATE INDEX notes_by_change ON notes(notebook_id, deleted_at, updated_at DESC);

-- A question that was not asked yet, with the texts that go along.
CREATE TABLE research_drafts (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
