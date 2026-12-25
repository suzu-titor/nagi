-- Sites where ads and trackers are not blocked. The global switch lives in settings.

CREATE TABLE shield_sites_off (
  origin TEXT PRIMARY KEY,
  updated_at INTEGER NOT NULL
) STRICT;
