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

## LP-102: customer debited twice after a bad-network retry

**Root cause.** The idempotency check read the stored response, then ran the transfer, then stored the response, all outside one lock. Two identical requests sent together both found no stored response and both moved money. Nothing in the database stopped a second row with the same key, because the index on `(user_id, idempotency_key)` was not unique.

**Why this fix.** The key is claimed with a unique insert before any money moves. The debit and the completed response are written in the same transaction, so a crash cannot leave money moved with no record, or a record with no money moved. A repeat that arrives while the first request is running gets `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`, as the README contract says. The obvious alternative was a Redis lock. That adds a second source of truth that can expire while the transfer is still committing, and it still does not stop a duplicate row. The database unique index is the one guarantee that holds across API instances.

The migration `20261215100000_harden_idempotency_keys` archives duplicate key rows to `idempotency_keys_archived_duplicates` before it adds the unique index, so it runs on the production data as it is. It removes nothing else.

**Corrupted data.** Twelve customers were debited twice, with a combined extra debit of NGN 1,126,200.00 (the 12 transfers of NGN 1,125,000.00 plus a NGN 100.00 fee each). `sql/lp-102-duplicate-transfers.sql` lists them with the second reference, the wallets and the amount debited again. Repair, once finance agrees: for each row, post a reversal in one transaction. Credit the sender `amount + fee`, debit the receiver `amount`, and write both ledger rows with a reversal reference. This needs a ledger category for reversals, which the current enum does not have. Add it in an expand migration before running the reversal, so the repair is recorded in the ledger and not hidden in a balance edit.

---

## LP-108: borrower with two active loans

**Root cause.** `applyForLoan` checked for an open loan before it took the wallet lock. Two applications that arrived together both passed the check and both disbursed.

**Why this fix.** The wallet is locked first and the open-loan check is a locking read, so applications for the same borrower run one after another. The obvious alternative, a unique constraint on open loans per user, does not work here because a closed loan and an open loan share the same column values, and MySQL has no partial unique index. A serialized check is the right fit.

**Corrupted data.** Four borrowers hold two open loans on the seeded data. `sql/lp-108-double-open-loans.sql` lists them. Repair is a risk decision, not a script. Each second loan has already been disbursed to the wallet, so cancelling it would mean a debit the borrower may not be able to cover. Recommended: risk reviews each pair, keeps the older loan, and either restructures the newer one or agrees a repayment plan. Do not close loans automatically.

---

## LP-110: manual repayments fail with 500 around 08:00

**Root cause.** Two money paths took the same two locks in opposite order. A funding webhook from a salary credit locked the wallet, then the overdue loan. A manual repayment locked the loan, then the wallet. When both ran on the same borrower in the morning, MySQL picked one as a deadlock victim and the API answered 500 (`ER_LOCK_DEADLOCK`). A retry usually worked because the other transaction had finished.

**Why this fix.** Every money path now locks the wallet first, then the loan. Transfers had the same problem between two wallets (A to B against B to A), so they lock both wallets in id order. This removes the cycle instead of retrying around it. The obvious alternative, retrying on deadlock, hides the problem and still returns errors when retries run out. Retrying can stay as a second layer later, but it should not be the fix.

**Corrupted data.** None. The failed transactions rolled back in full, so no balance or ledger row was half written. Repair: none needed. Ops can count `ER_LOCK_DEADLOCK` in the database logs to confirm the rate went down after the deploy.

---

## LP-103: instalments do not add up to the total repayable

**Root cause.** `buildRepaymentSchedule` divided principal and total by the tenure and rounded each instalment, so the rounding was never added back. For a NGN 100,000 loan at 5% over 3 months, the instalments total NGN 114,999.99 against NGN 115,000.00 repayable.

**Why this fix.** Principal and interest are each split into kobo, and the last instalment takes the remainder. Each instalment is then its own principal plus interest, so the three totals always match the loan. The obvious alternative, rounding the total instead and computing the last amount from it, still lets the principal column drift from the principal on the loan.

**Corrupted data.** 1,488 loans on the seed have a schedule that is short of the loan totals, by up to NGN 0.02 each. `sql/lp-103-schedule-mismatch.sql` lists them with the gap. Repair, for open loans only: change the last instalment's `amount`, `principal` and `interest` by the gap, so the schedule matches `total_repayable` and `principal`. Skip loans where the last instalment is already paid, since changing it would change what the customer has settled. Do it in one transaction per loan, and report the count of closed loans separately, because their gap is presentation only.

---

## LP-104: Lagos borrowers marked overdue on their due date

**Root cause.** Due dates are stored as dates, and the code turned them into midnight UTC. Midnight UTC is 01:00 in Lagos, so an instalment counted as overdue from 01:00 on its due day. The overdue job compared the due date with the database's `NOW()`, which has the same effect. Both broke the README rule that business logic uses the Lagos calendar day and the business clock.

**Why this fix.** One helper, `lagosDate()`, gives the Lagos calendar date of an instant, and both `isPastDue` and the overdue job compare dates, not times. An instalment is overdue from the start of the day after it is due. The job takes the clock as an argument, so the worker and tests use the same time. The obvious alternative, shifting due dates to 23:00 UTC, would have fixed Lagos but broken the date for any future region, and it still used the database clock.

**Corrupted data.** Loans that were marked overdue during their due day. `sql/lp-104-early-overdue.sql` lists loans that are overdue while their due date is still today or later. The repair statement moves them back to `active`. The next run of the overdue job marks them correctly after the due day has ended. Run it once after the deploy.

---

## LP-109: signup hangs when Karma is slow, and memory climbs

**Root cause.** The Karma client had no request timeout, so a slow or hung Adjutor call held the signup request for as long as the upstream kept the socket open. The client also kept every lookup in an unbounded `Map` with no expiry, so memory grew with every new identity. That same cache let lending reuse a result older than the one-hour limit in the README.

**Why this fix.** A 3-second timeout puts a ceiling on the wait, so signup answers inside the 5-second rule. When Karma cannot answer, signup and loan applications return `503 KARMA_UNAVAILABLE` and fail closed, because a borrower we cannot screen must not be onboarded or lent to. The cache now expires entries after one hour, measured on the business clock, and holds at most 10,000 entries. The obvious alternative, letting signup skip the check when Karma is down, would onboard identities that were never screened. Moving the cache to Redis would share it across instances, but it would not fix the timeout, and the README rule is about age, not location.

**Corrupted data.** None in the database. The Karma result is not stored with a loan, so loans granted while the cache held an old result cannot be traced from the data alone. Repair: re-run the Karma check for every active and overdue loan's borrower, and send any blacklisted borrower to risk. Going forward, store the `checkedAt` time on each loan so this audit is a query.

---

## Found while working: funding webhook accepted unsigned events

Not on the ticket list. The README says every call to `POST /webhooks/funding` carries `X-Provider-Signature: sha512=<hex>`, an HMAC-SHA512 of the raw body. The route never checked it, so anyone who could reach the endpoint could credit any account number. Fixed: the raw body is kept when JSON is parsed, and the signature is compared in constant time. Missing or wrong signatures get `401`, and the secret must be set or every call is refused.

**Corrupted data.** Check the payment provider's dashboard and our `funding_events` table for credits with no matching provider reference. Any credit that does not match a provider payment should be reversed. Also rotate `PROVIDER_WEBHOOK_SECRET` if anyone outside the team could have seen the endpoint.

---

## LP-105: transaction history takes 4 to 9 seconds for older accounts

**Root cause.** `ledger_entries` had no index that starts with `wallet_id`. Every history page scanned the whole table, sorted it, and then applied the page offset, and the count query scanned it again. Older accounts have more rows, so they were slowest, and the dashboard timed out.

**Why this fix.** A composite index on `(wallet_id, created_at, id)` lets MySQL read one wallet's rows already in the sort order, and the count reads only that wallet's rows. The migration uses `ALGORITHM=INPLACE, LOCK=NONE`, so it builds the index without blocking writes on the large table. The obvious alternatives were a cache for the first page, which goes stale after every transfer, and a summary table of counts, which adds a write to every money path.

**Measured locally (seed, 50,000 ledger rows, one heavy wallet).** The page query went from a full scan (`type ALL`, `Using filesort`) to an index read (`ref idx_ledger_wallet_created`, backward index scan), and from 0.07 s to 0.01 s. The seed is far smaller than production, so the gain on production will be larger.

**Corrupted data.** None. Repair: none. Watch the index build in production and its disk use before the deploy.

---

## LP-107: dashboard shows the old balance after a repayment, and sometimes another loan's data

**Root cause.** The loan detail query used the key `['loan']` with no loan id, so opening a second loan showed the cached data of the first until the refetch finished. The repayment mutation did not invalidate any query, so the wallet, loan list and transactions kept their old values until the page was hard-refreshed (the query client's 60-second stale time kept them).

**Why this fix.** The loan key now includes the loan id, so each loan has its own cache entry. A successful repayment invalidates the wallet, loan list, that loan and the transaction list, which is the same set a transfer already refreshes. The transaction request also stopped sending `walletId`, which the API no longer reads (LP-106).

**Corrupted data.** None. This is a client-side cache. Repair: none. Ask support to have borrowers hard-refresh once after the deploy, since the old bundle keeps its cache until reloaded.

---


---

## Part B: late fees accrue on overdue instalments

**What changed.** An overdue instalment now accrues 0.5% of its unpaid principal for each Lagos day past the due date, capped at 20% of the instalment amount. A repayment clears fees first, then interest, then principal. Accrual runs in the worker sweep, behind `LATE_FEES_ENABLED`. Each fee day is recorded in `late_fee_accruals`. See [DESIGN.md](DESIGN.md#late-fees-part-b) for the options considered.

**Why.** Late fees were not charged at all, so overdue loans cost the business the same as on-time loans. The fee lives in the schedule and in a total on the loan, so the existing schedule readers and the mobile contract keep working.

**Rollout caveats.**
- Turning `LATE_FEES_ENABLED` on backfills fees from each instalment's due date. The first run on a book with many overdue loans writes one row per fee day, so run it off-peak and watch the worker logs.
- Fee amounts are a product and legal decision. The 0.5% and 20% figures come from the brief; confirm them with finance before the flag goes on.

**Repair.** None needed for existing data: no fee existed before this change, so there is nothing to reverse. Borrowers already overdue will see a backfilled fee after the first accrual run, which support should expect.

---

## Part C: auto-repay, behind `AUTO_REPAY_ENABLED`

**What changed.** Borrowers can switch auto-repay on per loan. The worker collects each due instalment at 08:00 Lagos time, retries at 14:00 and 20:00 on the due date, then at 08:00 each morning until the loan is cleared. Each attempt is recorded and the borrower gets a notification. New endpoints: `GET` and `PUT /loans/:id/auto-repay`, `GET /loans/:id/auto-repay/attempts`, `GET /notifications`. The loan screen has the toggle, a confirmation step and an attempt timeline. See [DESIGN.md](DESIGN.md#auto-repay-part-c-exactly-once) for how each attempt is kept to one charge.

**Why.** Borrowers forget due dates, and manual repayment left overdue loans open for longer than needed.

**Tests.** Two workers on one slot, a manual repayment during an attempt, a crash between the debit and the allocation, a run across midnight in Lagos, turning the feature off during an attempt, and the notification. All pass.

**Load test.** 20,000 instalments due on one day ran in 42.8 seconds with one worker and 30.7 seconds with two, with no duplicate charges. Full table in DESIGN.md.

**Rollout caveats.**
- Turning auto-repay on for a loan that is already overdue runs every missed 08:00 slot at the next tick. The first slot collects what is due and the rest record `already_paid`. This is intended, but the timeline will show a burst of rows for that loan.
- The attempt list holds settled attempts only, because the brief fixes `result` to `collected`, `partial`, `nothing_collected` or `failed`. An attempt still running is not shown. The timeline polls every five seconds from two minutes before each slot until ten minutes after it, so the settled attempt appears without a reload.
- Auto-repay debits wallets on its own once it is on. The confirmation step shows the next date, time and amount when the borrower turns it on. Product should confirm that this, and the notification after each attempt, is enough notice.

**Repair.** None needed; the feature is off until the flag is set.

---

## Cross-version check: old API and new API on one database

**Result.** Repayments made through either version show correctly in the other for loans without late fees. For loans with late fees, the old API's repayments are wrong: it leaves the fee out of outstanding and applies the payment to interest and principal before the fee. The full table is in DESIGN.md.

**What this means for the rollout.** Late fees must stay off until no instance of the previous API is serving traffic. The deploy order in DESIGN.md now says so. The contract migration must also wait for that point, since an old-style loan insert fails once the column default is dropped.

**Not fixed.** The old API's code cannot be changed as part of this rollout. The only protection is the deploy order.

---

## Not fixed, and what to check next

- **LP-108 (double open loans).** The repair for the four borrowers with two open loans needs a finance and risk decision: which loan stays open, and what happens to the second loan's disbursed money. The SQL in `sql/lp-108-double-open-loans.sql` lists them; nothing was changed in the data.
- **LP-102 (double debits).** The twelve duplicate transfers total NGN 1,126,200.00 including fees. Refunds are a finance decision. The data is listed in `sql/lp-102-duplicate-transfers.sql`.
- **LP-101 (wallet drift).** The nine affected wallets were not corrected. Correcting them would move money and needs finance sign-off first.
- **Auto-repay replay.** See the rollout caveat above. A follow-up could cap how many missed slots a loan replays at once.
- **Worker partitioning.** The auto-repay tick scans every enabled loan on every worker. See the "one thing to change" note in DESIGN.md before growing the book.
- **Notifications UI.** The `/notifications` endpoint exists, but the web app does not show a notification list yet.
- **Late-fee and auto-repay numbers** are only checked against the local seed and the load test, not against production-sized data.
