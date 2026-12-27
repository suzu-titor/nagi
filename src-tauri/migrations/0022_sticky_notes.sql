-- Sticky notes are pages of a notebook of their own, one in each project, that is shown as a wall
-- of notes and not among the others. Moved to another notebook, a note is an ordinary page.
ALTER TABLE notebooks ADD COLUMN sticky INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX notebooks_sticky ON notebooks(workspace_id) WHERE sticky = 1;

ALTER TABLE notes ADD COLUMN tint TEXT NOT NULL DEFAULT '';
ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
