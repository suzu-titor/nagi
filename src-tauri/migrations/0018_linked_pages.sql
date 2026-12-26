-- What a page is besides its text: values for the fields of its notebook, whether new pages
-- begin from it, and the day a daily page is about.
ALTER TABLE notes ADD COLUMN props TEXT NOT NULL DEFAULT '{}';
ALTER TABLE notes ADD COLUMN template INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notes ADD COLUMN day TEXT;
CREATE INDEX notes_by_day ON notes(workspace_id, day) WHERE day IS NOT NULL;

-- The fields every page of a notebook has, how its pages are shown, and whether it is the
-- one with the daily pages.
ALTER TABLE notebooks ADD COLUMN fields TEXT NOT NULL DEFAULT '[]';
ALTER TABLE notebooks ADD COLUMN arrangement TEXT NOT NULL DEFAULT '{}';
ALTER TABLE notebooks ADD COLUMN daily INTEGER NOT NULL DEFAULT 0;
