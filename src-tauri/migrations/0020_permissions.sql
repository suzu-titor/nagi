-- What a build may do without asking: "all" asks about everything, "edits" lets changes to files
-- in its copy through, and "auto" asks about nothing. Null follows the settings.
ALTER TABLE agent_runs ADD COLUMN permission TEXT;
-- What the person said along with a no.
ALTER TABLE approvals ADD COLUMN said TEXT;

-- There is no limit to how many helpers work at once unless somebody sets one. Five was the
-- most there could be, so whoever had it gets no limit. A smaller number stays.
UPDATE settings SET value = json_remove(value, '$.ai.helpersAtOnce')
WHERE key = 'preferences'
  AND CASE WHEN json_valid(value) THEN json_extract(value, '$.ai.helpersAtOnce') = 5 ELSE 0 END;
