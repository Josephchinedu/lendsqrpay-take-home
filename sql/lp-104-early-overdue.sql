-- LP-104: loans marked overdue while their due date is still today or later in Africa/Lagos.
SELECT id, reference, status, next_due_date, updated_at
FROM loans
WHERE status = 'overdue'
  AND next_due_date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00'))
ORDER BY next_due_date;

-- Repair, run once after the deploy, in a transaction:
-- UPDATE loans SET status = 'active'
-- WHERE status = 'overdue'
--   AND next_due_date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00'));
