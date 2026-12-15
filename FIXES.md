# Fixes

Each ticket has a failing test commit followed by a fix commit. Run `git log --oneline` to find both.

Tickets are in the order I worked them, by business risk.

---

## LP-106: transaction history readable across accounts

**Root cause.** `GET /wallet/transactions` accepted a `walletId` query parameter and used it instead of the signed-in user's wallet. The `sort` parameter was also interpolated into a raw `ORDER BY`.

**Why this fix.** Removing the parameter is the only option that closes the hole for every client. Checking that `walletId` belongs to the caller would keep an unused parameter alive and still trust client input. The mobile contract only uses `page` and `limit`, so removing `walletId` does not break it. `sort` is now limited to `asc` or `desc` and passed to Knex's `orderBy`, so user input never reaches the SQL text.

**Corrupted data.** None. This is a read path. Repair: search the API request logs for `/wallet/transactions?walletId=` where the `walletId` belongs to a different user from the token, and tell those customers if any exist. Note that pino-http logs the full URL.

---

## LP-101: wallet balances are NGN 18,450.00 above the ledger

**Root cause.** In `createTransfer`, the receiver was credited with `creditWallet(receiver.id, amount)` without the transaction handle, so the credit committed on its own. A failure later in the same request (ledger insert, transfer insert) rolled back the ledger rows but kept the credit. The fee was also not rounded before it was added to the sender's debit, so a sub-kobo fee could drift from the ledger.

**Why this fix.** The credit now runs inside the same transaction as the ledger rows, so both commit or neither does. The obvious alternatives were (a) recalculating balances from the ledger on every read, which is slow and hides the cause, and (b) a nightly job that overwrites balances, which hides the drift without stopping it. Balances stay as a cached column, and the write path keeps them equal to the ledger.

**Corrupted data.** Nine wallets, total NGN 18,450.00 on the seeded data. `sql/lp-101-affected-wallets.sql` lists each wallet with its `off_by` amount. The first query returns the affected wallets and the second returns the total.

Repair, once finance agrees the amounts: for each listed wallet, check `transfers` and `funding_events` for an event that explains the extra money. If none exists, post a balancing ledger debit for `off_by` inside one transaction, with a reference such as `LP101-ADJ-<walletId>`, and record it in a finance sheet. Do not set the balance to the ledger sum by hand, because that leaves no audit trail. If a real funding event is missing from the ledger, post a credit instead.

---

