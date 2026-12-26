-- How many requests Mist stopped on each day, by the site they went to. The page they came from
-- is never written down. An empty tracker stands for ads that a site serves from its own address,
-- because naming that address would name the site.
CREATE TABLE shield_days (
  day TEXT NOT NULL,
  tracker TEXT NOT NULL,
  stopped INTEGER NOT NULL,
  PRIMARY KEY (day, tracker)
) STRICT, WITHOUT ROWID;
