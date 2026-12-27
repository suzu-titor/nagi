-- Where a conversation's builds work, and the folder of a worktree once it exists.
ALTER TABLE threads ADD COLUMN place TEXT;
ALTER TABLE threads ADD COLUMN work_path TEXT;
