-- Sites where ads and trackers are not blocked. The global switch is stored
-- beside them so a later settings save cannot turn blocking back on.

CREATE TABLE shield_sites_off (
  origin TEXT PRIMARY KEY,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE shield_switch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  on_flag INTEGER NOT NULL
) STRICT;

INSERT INTO shield_switch (id, on_flag) VALUES (1, 1);
