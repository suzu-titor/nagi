-- A notebook that the assistants are not to see. Visible unless the person says otherwise.
ALTER TABLE notebooks ADD COLUMN hidden_from_ai INTEGER NOT NULL DEFAULT 0
  CHECK (hidden_from_ai IN (0, 1));
