-- Where an imported page came from, so that the same pages are not brought over twice unasked.
ALTER TABLE notes ADD COLUMN brought_from TEXT;
CREATE INDEX notes_brought_from ON notes(brought_from) WHERE brought_from IS NOT NULL;
