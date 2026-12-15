# Fixes

Each ticket has a failing test commit followed by a fix commit. Run `git log --oneline` to find both.

Tickets are in the order I worked them, by business risk.

---

## LP-106: transaction history readable across accounts

**Root cause.** `GET /wallet/transactions` accepted a `walletId` query parameter and used it instead of the signed-in user's wallet. The `sort` parameter was also interpolated into a raw `ORDER BY`.

**Why this fix.** Removing the parameter is the only option that closes the hole for every client. Checking that `walletId` belongs to the caller would keep an unused parameter alive and still trust client input. The mobile contract only uses `page` and `limit`, so removing `walletId` does not break it. `sort` is now limited to `asc` or `desc` and passed to Knex's `orderBy`, so user input never reaches the SQL text.

**Corrupted data.** None. This is a read path. Repair: search the API request logs for `/wallet/transactions?walletId=` where the `walletId` belongs to a different user from the token, and tell those customers if any exist. Note that pino-http logs the full URL.

---
