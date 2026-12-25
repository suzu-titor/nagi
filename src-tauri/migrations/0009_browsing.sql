-- Browsing history, downloads, site permissions, and FTS5 search indexes.

CREATE TABLE history (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  visited_at INTEGER NOT NULL,
  visit_count INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX history_by_time ON history(visited_at DESC, id);
CREATE INDEX history_by_count ON history(visit_count DESC, visited_at DESC);

CREATE VIRTUAL TABLE history_fts USING fts5(
  url,
  title,
  content='history',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TRIGGER history_fts_ai AFTER INSERT ON history BEGIN
  INSERT INTO history_fts(rowid, url, title) VALUES (new.rowid, new.url, new.title);
END;

CREATE TRIGGER history_fts_ad AFTER DELETE ON history BEGIN
  INSERT INTO history_fts(history_fts, rowid, url, title)
  VALUES ('delete', old.rowid, old.url, old.title);
END;

CREATE TRIGGER history_fts_au AFTER UPDATE OF url, title ON history BEGIN
  INSERT INTO history_fts(history_fts, rowid, url, title)
  VALUES ('delete', old.rowid, old.url, old.title);
  INSERT INTO history_fts(rowid, url, title) VALUES (new.rowid, new.url, new.title);
END;

CREATE TABLE downloads (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  file_name TEXT NOT NULL,
  path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  bytes_received INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER,
  state TEXT NOT NULL,
  can_resume INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;
CREATE INDEX downloads_by_time ON downloads(started_at DESC, id);

CREATE TABLE site_permissions (
  origin TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (origin, kind)
) STRICT;

-- FTS5 trigram indexes for notebook pages and their captured sources.
-- Stores Turkish i-variants folded so ASCII trigram queries find them directly.
CREATE VIRTUAL TABLE notes_fts USING fts5(
  title,
  body,
  tokenize='trigram'
);

INSERT INTO notes_fts(rowid, title, body)
SELECT
  rowid,
  replace(replace(title, 'ı', 'i'), 'İ', 'i'),
  replace(replace(body, 'ı', 'i'), 'İ', 'i')
FROM notes;

CREATE TRIGGER notes_fts_ai AFTER INSERT ON notes BEGIN
  DELETE FROM notes_fts WHERE rowid = new.rowid;
  INSERT INTO notes_fts(rowid, title, body)
  VALUES (
    new.rowid,
    replace(replace(new.title, 'ı', 'i'), 'İ', 'i'),
    replace(replace(new.body, 'ı', 'i'), 'İ', 'i')
  );
END;

CREATE TRIGGER notes_fts_ad AFTER DELETE ON notes BEGIN
  DELETE FROM notes_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER notes_fts_au AFTER UPDATE OF title, body ON notes BEGIN
  DELETE FROM notes_fts WHERE rowid = old.rowid;
  INSERT INTO notes_fts(rowid, title, body)
  VALUES (
    new.rowid,
    replace(replace(new.title, 'ı', 'i'), 'İ', 'i'),
    replace(replace(new.body, 'ı', 'i'), 'İ', 'i')
  );
END;

CREATE VIRTUAL TABLE note_sources_fts USING fts5(
  title,
  excerpt,
  tokenize='trigram'
);

INSERT INTO note_sources_fts(rowid, title, excerpt)
SELECT
  rowid,
  replace(replace(title, 'ı', 'i'), 'İ', 'i'),
  replace(replace(COALESCE(excerpt, ''), 'ı', 'i'), 'İ', 'i')
FROM note_sources;

CREATE TRIGGER note_sources_fts_ai AFTER INSERT ON note_sources BEGIN
  DELETE FROM note_sources_fts WHERE rowid = new.rowid;
  INSERT INTO note_sources_fts(rowid, title, excerpt)
  VALUES (
    new.rowid,
    replace(replace(new.title, 'ı', 'i'), 'İ', 'i'),
    replace(replace(COALESCE(new.excerpt, ''), 'ı', 'i'), 'İ', 'i')
  );
END;

CREATE TRIGGER note_sources_fts_ad AFTER DELETE ON note_sources BEGIN
  DELETE FROM note_sources_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER note_sources_fts_au AFTER UPDATE OF title, excerpt ON note_sources BEGIN
  DELETE FROM note_sources_fts WHERE rowid = old.rowid;
  INSERT INTO note_sources_fts(rowid, title, excerpt)
  VALUES (
    new.rowid,
    replace(replace(new.title, 'ı', 'i'), 'İ', 'i'),
    replace(replace(COALESCE(new.excerpt, ''), 'ı', 'i'), 'İ', 'i')
  );
END;
