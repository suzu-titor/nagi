-- Preview pages belong to a running preview. They are never listed, reopened
-- or restored, and are removed when Nagi starts.
ALTER TABLE tabs ADD COLUMN preview INTEGER NOT NULL DEFAULT 0;
