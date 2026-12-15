-- LP-101: wallets whose stored balance differs from the sum of their ledger entries.
-- off_by > 0 means the wallet holds money with no ledger entry behind it.
SELECT
  w.id AS wallet_id,
  w.balance AS stored_balance,
  COALESCE(SUM(CASE le.direction WHEN 'credit' THEN le.amount ELSE -le.amount END), 0) AS ledger_balance,
  ROUND(w.balance - COALESCE(SUM(CASE le.direction WHEN 'credit' THEN le.amount ELSE -le.amount END), 0), 2) AS off_by
FROM wallets w
LEFT JOIN ledger_entries le ON le.wallet_id = w.id
GROUP BY w.id, w.balance
HAVING ROUND(w.balance - COALESCE(SUM(CASE le.direction WHEN 'credit' THEN le.amount ELSE -le.amount END), 0), 2) <> 0
ORDER BY w.id;

-- Total the month-end report should match: NGN 18,450.00 on the seeded data.
SELECT ROUND(SUM(off_by), 2) AS total_off_by
FROM (
  SELECT w.balance - COALESCE(SUM(CASE le.direction WHEN 'credit' THEN le.amount ELSE -le.amount END), 0) AS off_by
  FROM wallets w
  LEFT JOIN ledger_entries le ON le.wallet_id = w.id
  GROUP BY w.id, w.balance
) per_wallet;
