-- Folders for bookmarks, which those brought over from another browser come with. The names
-- from the outermost in, joined by the unit separator. Empty for a bookmark in no folder.
ALTER TABLE bookmarks ADD COLUMN folder TEXT NOT NULL DEFAULT '';
CREATE INDEX bookmarks_by_workspace ON bookmarks(workspace_id, created_at DESC);
