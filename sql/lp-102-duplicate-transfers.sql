-- LP-102: transfers that were charged a second time under the same Idempotency-Key.
-- The first row of each key is the transfer the customer meant to make. The archived
-- rows are the repeats that were debited as well.
SELECT
  a.user_id                                              AS sender_user_id,
  a.idempotency_key,
  JSON_UNQUOTE(JSON_EXTRACT(a.response_body, '$.data.reference')) AS duplicate_reference,
  t.sender_wallet_id,
  t.receiver_wallet_id,
  t.amount,
  t.fee,
  t.amount + t.fee                                       AS amount_debited_again,
  a.created_at                                           AS duplicate_received_at
FROM idempotency_keys_archived_duplicates a
JOIN transfers t
  ON t.reference = JSON_UNQUOTE(JSON_EXTRACT(a.response_body, '$.data.reference'))
ORDER BY a.user_id, a.created_at;
