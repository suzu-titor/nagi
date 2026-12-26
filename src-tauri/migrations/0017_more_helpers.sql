-- Two helpers at once was where everyone began, whether or not they ever looked at it.
-- Taking that number out lets the new usual one count. Any other choice stays.
UPDATE settings SET value = json_remove(value, '$.ai.helpersAtOnce')
WHERE key = 'preferences'
  AND CASE WHEN json_valid(value) THEN json_extract(value, '$.ai.helpersAtOnce') = 2 ELSE 0 END;
