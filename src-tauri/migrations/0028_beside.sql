-- A small conversation beside another one. It goes when that one is deleted.
ALTER TABLE threads ADD COLUMN side_of TEXT REFERENCES threads(id) ON DELETE CASCADE;
CREATE INDEX threads_by_side ON threads(side_of);
-- Conversations that were given the same task share a name for it.
ALTER TABLE threads ADD COLUMN job TEXT;
CREATE INDEX threads_by_job ON threads(job);
