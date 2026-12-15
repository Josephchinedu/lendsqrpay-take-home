-- LP-104: loans marked overdue while their due date is still today or later in Africa/Lagos.
-- Run with the Lagos date of the morning you check, e.g. '2026-12-15'.
SELECT id, reference, status, next_due_date, updated_at
FROM loans
WHERE status = 'overdue'
  AND next_due_date >= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00') - INTERVAL 0 DAY
  AND DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00')) <= next_due_date
ORDER BY next_due_date;

-- Repair, run once after the deploy, in a transaction:
-- UPDATE loans SET status = 'active', updated_at = updated_at
-- WHERE status = 'overdue'
--   AND next_due_date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00'));
