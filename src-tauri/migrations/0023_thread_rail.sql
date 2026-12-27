-- Snooze, manual order, automatic settling opt-out, and per-project defaults.
ALTER TABLE threads ADD COLUMN snoozed_until INTEGER;
ALTER TABLE threads ADD COLUMN woke_at INTEGER;
ALTER TABLE threads ADD COLUMN sort_order REAL;
ALTER TABLE threads ADD COLUMN auto_settle INTEGER NOT NULL DEFAULT 1;

ALTER TABLE project_looks ADD COLUMN default_place TEXT;
ALTER TABLE project_looks ADD COLUMN default_provider TEXT;
ALTER TABLE project_looks ADD COLUMN default_model TEXT;
ALTER TABLE project_looks ADD COLUMN default_permission TEXT;
