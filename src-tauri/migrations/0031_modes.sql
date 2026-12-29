-- Spaces are called modes from here on, and each remembers the place it was left at. One that
-- is put away or removed keeps everything it has until it is brought back.
ALTER TABLE spaces ADD COLUMN last_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE spaces ADD COLUMN archived_at INTEGER;
ALTER TABLE spaces ADD COLUMN removed_at INTEGER;

-- How a project looks in the sidebar, and where it stands there.
ALTER TABLE space_projects ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE space_projects ADD COLUMN icon TEXT NOT NULL DEFAULT 'folder';
ALTER TABLE space_projects ADD COLUMN tint TEXT NOT NULL DEFAULT 'slate';
ALTER TABLE space_projects ADD COLUMN folded INTEGER NOT NULL DEFAULT 1;
ALTER TABLE space_projects ADD COLUMN archived_at INTEGER;

-- You Time was browsing without a project, so its tabs and notes are there already. The project
-- it was started from is the one that Work comes back to, or else the one used last.
UPDATE spaces SET last_id = COALESCE(
    (SELECT w.id FROM sessions s JOIN workspaces w
     ON w.id = CASE WHEN json_valid(s.state) THEN json_extract(s.state, '$.youTime.from') END
     WHERE w.path IS NOT NULL ORDER BY s.updated_at DESC LIMIT 1),
    (SELECT id FROM workspaces WHERE path IS NOT NULL ORDER BY last_opened_at DESC LIMIT 1)
) WHERE id = 'work';
UPDATE sessions SET state = json_remove(state, '$.youTime')
WHERE CASE WHEN json_valid(state) THEN json_type(state, '$.youTime') END IS NOT NULL;
