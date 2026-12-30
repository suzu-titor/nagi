-- The Bag: pin, manual order and archive for notebooks.
ALTER TABLE notebooks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
ALTER TABLE notebooks ADD COLUMN position INTEGER;
ALTER TABLE notebooks ADD COLUMN archived_at INTEGER;

-- Existing favourites become pinned notebooks in the bag.
UPDATE notebooks SET pinned = 1 WHERE favorite = 1;

CREATE INDEX notebooks_bag_order
  ON notebooks(workspace_id, deleted_at, archived_at, pinned DESC, position, updated_at DESC);
