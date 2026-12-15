-- LP-108: borrowers holding more than one loan that is not fully repaid.
SELECT
  l.user_id,
  COUNT(*)                         AS open_loans,
  SUM(l.total_repayable - l.amount_paid) AS outstanding,
  GROUP_CONCAT(l.reference ORDER BY l.disbursed_at) AS loan_references,
  MIN(l.disbursed_at)              AS first_disbursed_at,
  MAX(l.disbursed_at)              AS last_disbursed_at
FROM loans l
WHERE l.status IN ('active', 'overdue')
GROUP BY l.user_id
HAVING COUNT(*) > 1
ORDER BY l.user_id;
