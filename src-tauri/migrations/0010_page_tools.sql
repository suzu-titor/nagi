-- How large the pages of a site are shown, where the person changed it, and the apps that
-- were in windows of their own.

CREATE TABLE site_zoom (
  -- The host, with its port when the address names one.
  site TEXT PRIMARY KEY,
  factor REAL NOT NULL,
  changed_at INTEGER NOT NULL
) STRICT;

CREATE TABLE app_windows (
  app_id TEXT PRIMARY KEY,
  -- In the screens' own pixels: the frame's corner, and the size inside the frame.
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  maximized INTEGER NOT NULL DEFAULT 0
) STRICT;
