-- What the start screen offers: places for one kind of thing each, which hold projects.
-- 'internet' is browsing as usual, and has no home here: its place is the workspace without
-- a folder that is nobody's home, where conversations go when Nagi closes.
CREATE TABLE spaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL,
    tint TEXT NOT NULL,
    position INTEGER NOT NULL,
    home_id TEXT UNIQUE REFERENCES workspaces(id) ON DELETE SET NULL
);
INSERT INTO spaces VALUES
    ('internet', 'Internet', 'globe', 'mist', 0, NULL),
    ('study', 'Study', 'book', 'lamp', 1, NULL),
    ('work', 'Work', 'briefcase', 'dusk', 2, NULL);

-- A project that is not listed is in 'work', so every project has a place.
CREATE TABLE space_projects (
    project_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX idx_space_projects_space ON space_projects(space_id);

UPDATE workspaces SET name = 'Internet' WHERE path IS NULL AND name = 'Browsing';
