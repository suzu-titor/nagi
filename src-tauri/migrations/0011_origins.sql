-- Which place of Nagi a conversation belongs to: where it was made, or where the
-- person filed it. Null is a conversation from before this, which nobody filed yet.
ALTER TABLE threads ADD COLUMN origin TEXT CHECK (origin IN ('browse', 'research', 'build'));
-- The conversation that a copy was made from, while that one exists.
ALTER TABLE threads ADD COLUMN branched_from TEXT REFERENCES threads(id) ON DELETE SET NULL;
CREATE INDEX threads_by_branched_from ON threads(branched_from);

-- Only what is certain. That something was built in a conversation proves nothing.
UPDATE threads SET origin = 'research'
WHERE parent_thread_id IS NULL AND id IN (SELECT thread_id FROM research);
UPDATE threads SET origin = (SELECT lead.origin FROM threads lead WHERE lead.id = threads.parent_thread_id)
WHERE parent_thread_id IS NOT NULL;

-- Each place now remembers its own last conversation. The one that was open goes to the
-- place it belongs to, or else to the place that showed it last.
UPDATE sessions SET state = json_remove(
  json_set(state, '$.talks', json_object(
    COALESCE(
      (SELECT t.origin FROM threads t WHERE t.id = json_extract(state, '$.threadId')),
      CASE WHEN json_extract(state, '$.layout') IN ('browse', 'research', 'build')
        THEN json_extract(state, '$.layout') ELSE 'browse' END),
    json_object('threadId', json_extract(state, '$.threadId')))),
  '$.threadId')
WHERE json_valid(state) = 1 AND json_type(state, '$.threadId') = 'text';
