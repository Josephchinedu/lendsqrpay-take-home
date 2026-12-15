# Design

Three decisions the business should know about: how late fees are stored, how auto-repay collects exactly once, and the order the deploy has to run in.

## Late fees (Part B)

**Rule.** An unpaid instalment accrues 0.5% of its unpaid principal for every Lagos day after its due date. The fee stops at 20% of the instalment amount. Each day's fee is rounded half up to the kobo.

**Options considered.**

1. Keep everything in the `loans.schedule` JSON. Smallest change, but fees have no place to be audited or summed in SQL.
2. A normalised `instalments` table with one row per instalment. Clean, but it means moving every reader of the schedule in one release, which is risky with two API versions running during a deploy.
3. Keep the JSON schedule, add per-instalment fee fields, a `loans.late_fees_accrued` total and a `late_fee_accruals` table with one row per fee day. **Chosen.**

**What was given up.** Fees are not queryable by instalment without reading JSON. Fixing that later would mean option 2, which is now safer because the schedule has a single writer.

**Allocation.** A repayment clears late fees first, then interest, then principal, oldest instalment first. Fees are not added to the schedule's principal and interest, so the instalment split still adds up to the amount borrowed plus interest.

**Accrual.** The worker runs accrual in its regular sweep (every 15 minutes by default). Each run adds only the days not yet recorded, using `lateFeeThrough` on the instalment and the unique key `(loan_id, instalment_number, lagos_date)`, so running it many times a day adds nothing extra. It is gated by `LATE_FEES_ENABLED`, which defaults to `false`.

**Audit.** Each `late_fee_accruals` row holds the Lagos date, the unpaid principal that day, the fee before the cap and the amount actually applied after the cap. For any instalment, the sum of `applied` equals its `lateFee` on the schedule. The repayments and ledger rows show where the cash went.

## Auto-repay (Part C): exactly once

Every slot is 08:00 Lagos time on a due date, with retries at 14:00 and 20:00 that day, then 08:00 each morning until the loan is clear.

- **Claim.** A worker claims a slot by inserting an attempt row with the unique key `(loan_id, instalment_number, scheduled_at)`. A duplicate key means another worker has it, so it moves on. Two workers starting at the same instant cannot both own a slot.
- **One transaction.** The debit, the loan allocation, the attempt result and the notification commit together. If the process dies after the debit, the whole transaction rolls back, so the money is not taken without a record. The test "charges once when the process dies between the debit and the allocation" covers this.
- **Recovery.** A claimed attempt holds a two-minute lease. If the worker dies, the next tick reclaims the row once the lease has passed. The reclaim is a conditional update, so only one worker can take it.
- **Lock order.** Wallet, then loan, then attempt, the same order every money path uses. The amount owed is recalculated under the locks, so a manual repayment that lands first is seen, and the auto-collect takes only what is still due. The test "does not overpay when a manual repayment runs during an attempt" covers this.
- **Late fees first.** When late fees are on, the fee accrual runs in its own transaction before the attempt takes any lock.

**Load test.** `npm run load:auto-repay` seeds 20,000 loans due on one day and runs the 08:00 tick. Results on the local MySQL 8.4 setup:

| Run | Tick time | Collected | Not collected | Attempt rows over 20,000 |
| --- | --- | --- | --- | --- |
| 1 worker | 42.8 s | NGN 99,000,000 (18,000 loans) | 2,000 | 0 |
| 2 workers, same instant | 30.7 s | NGN 99,000,000 (18,000 loans) | 2,000 | 0 |

**One thing to change before 40,000 borrowers.** Every worker scans the full list of enabled loans and claims slots one loan at a time. The claims keep the money correct, but the scan and the per-loan round trips are repeated by every worker and grow with the book. Before the book doubles, partition the loans between workers (for example `loan_id % worker_count`) so each worker scans only its share, and index `auto_repay_settings (enabled, loan_id)`.

## Deploy order

Migrations run while the old API still serves traffic, so each step must be safe on its own.

1. **Expand.** Run `20261215120000_expand_late_fees` (new column with a default, new table) and `20261215140000_create_auto_repay` (new tables). The old API ignores both.
2. **Deploy the new API and worker** with `LATE_FEES_ENABLED=false` and `AUTO_REPAY_ENABLED=false`. Nothing changes for borrowers yet.
3. **Turn on late fees, only after the old API is gone.** Set `LATE_FEES_ENABLED=true` on the worker once no instance of the previous API is serving traffic. The first run catches up every overdue loan, one fee day at a time, from each instalment's due date. The cross-version check below is why this step cannot run during the rollout.
4. **Turn on auto-repay** with `AUTO_REPAY_ENABLED=true` on the worker and API instances.
5. **Contract.** After every instance runs the new code, run `20261215130000_contract_late_fees_default`. It drops the column default, so a missing `late_fees_accrued` value fails loudly instead of being quietly set to 0.

## Cross-version check

Tested with the starter API (commit `dae7c0d`) and the current API running at the same time against one database, with the expand migrations applied and the contract default still in place.

| Case | Result |
| --- | --- |
| Loan with no late fees: repayment through the old API, read through the new API, and the reverse | Both versions show the same amount paid, outstanding, instalment split and status. |
| Old-style loan insert (without `late_fees_accrued`) before the contract step | Works, because the column default is 0. |
| Old-style loan insert after the contract step | Fails with `Field 'late_fees_accrued' doesn't have a default value`. The contract step must wait until no old instance is running. |
| Loan with late fees, repayment through the old API | **Does not match.** The old API leaves the fee out of its outstanding figure (31,500.00 against the correct 32,165.00). The old allocation applies the repayment to instalment amount and interest, not to the late fee, so the fee stays unpaid on the schedule. |

So a repayment made through the old version shows correctly in the new version only for loans without late fees. The rollout must therefore keep late fees off while the old version can serve traffic. Step 3 above enforces that.

## Hosting

Two API instances and two worker instances behind one database, as the brief asks. Deploying needs accounts and a Render or Vercel project that only the owner can create. Not done yet.
