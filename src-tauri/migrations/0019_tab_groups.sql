-- Tabs of a project that belong together, under a name and a colour. A tab that is closed keeps
-- its group, so that it goes back there when it is opened again.
CREATE TABLE tab_groups (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL,
  collapsed INTEGER NOT NULL DEFAULT 0
) STRICT;
ALTER TABLE tabs ADD COLUMN group_id TEXT REFERENCES tab_groups(id) ON DELETE SET NULL;
CREATE INDEX tabs_by_group ON tabs(group_id) WHERE group_id IS NOT NULL;

-- How loud a tab is, in hundredths of what its page asks for.
ALTER TABLE tabs ADD COLUMN volume INTEGER NOT NULL DEFAULT 100;
ALTER TABLE tabs ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
