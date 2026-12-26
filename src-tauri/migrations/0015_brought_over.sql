-- A conversation that was brought over from another program: which one, and its name there,
-- such as "t3:" and T3 Code's own id. It keeps the same one from coming twice.
ALTER TABLE threads ADD COLUMN brought_from TEXT;
CREATE UNIQUE INDEX threads_by_brought_from ON threads(brought_from) WHERE brought_from IS NOT NULL;
