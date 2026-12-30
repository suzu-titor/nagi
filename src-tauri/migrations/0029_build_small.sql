-- Thread groups with name and icon, plus project icon/emoji choice.
CREATE TABLE thread_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'folder',
    collapsed INTEGER NOT NULL DEFAULT 0,
    sort_order REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

ALTER TABLE threads ADD COLUMN group_id TEXT REFERENCES thread_groups(id) ON DELETE SET NULL;
CREATE INDEX idx_threads_group_id ON threads(group_id);

ALTER TABLE project_looks ADD COLUMN icon TEXT;
