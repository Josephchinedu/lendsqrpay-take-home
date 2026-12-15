-- LP-103: loans whose instalments do not add up to the loan totals.
-- amount_gap and principal_gap are what the last instalment is short by.
SELECT
  l.id,
  l.reference,
  l.status,
  l.principal,
  l.total_repayable,
  s.sum_principal,
  s.sum_amount,
  ROUND(l.principal - s.sum_principal, 2)       AS principal_gap,
  ROUND(l.total_repayable - s.sum_amount, 2)    AS amount_gap,
  JSON_EXTRACT(l.schedule, CONCAT('$[', JSON_LENGTH(l.schedule) - 1, '].status')) AS last_instalment_status
FROM loans l
JOIN (
  SELECT
    loan.id,
    SUM(JSON_EXTRACT(item.value, '$.principal')) AS sum_principal,
    SUM(JSON_EXTRACT(item.value, '$.amount'))    AS sum_amount
  FROM loans loan
  JOIN JSON_TABLE(loan.schedule, '$[*]' COLUMNS (value JSON PATH '$')) item
  GROUP BY loan.id
) s ON s.id = l.id
WHERE ROUND(l.principal - s.sum_principal, 2) <> 0
   OR ROUND(l.total_repayable - s.sum_amount, 2) <> 0
ORDER BY l.id;
