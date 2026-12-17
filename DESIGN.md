# Design notes

This covers how late fees are stored, how auto-repay avoids double charges, and the order the rollout has to follow.

## Late fees (Part B)

The rule: an unpaid instalment accrues 0.5% of its unpaid principal for each Lagos day past its due date. The fee stops at 20% of the instalment amount. Each day's fee is rounded half up to the kobo.

### Options considered

1. Keep everything in the `loans.schedule` JSON column. This is the smallest change, but fees can't be summed or audited in SQL.
2. Add a normalised `instalments` table. This is cleaner, but every reader of the schedule would have to change in the same release. That is risky while two API versions are serving traffic.
3. Keep the JSON schedule, add fee fields to each instalment, keep a running total on the loan, and write one row per fee day to a `late_fee_accruals` table. This is what we built.

Option 3 means fees can't be queried by instalment in SQL without reading the JSON. Option 2 would fix that later, and it's safer then because the schedule has a single writer.

### Allocation

A repayment clears late fees first, then interest, then principal. It settles the oldest instalment completely before moving to the next. Fees are kept separate from the schedule's principal and interest, so the split still adds up to the amount borrowed plus interest.

### Accrual

The worker runs accrual in its regular sweep, every 15 minutes by default. Each run adds only the days that aren't recorded yet. It uses `lateFeeThrough` on each instalment and a unique key on `(loan_id, instalment_number, lagos_date)`. Running it many times in a day adds nothing extra.

Accrual is switched off by `LATE_FEES_ENABLED`, which defaults to `false`. It is also held by the rollout gate described below.

### Audit

Each `late_fee_accruals` row holds the loan, the instalment number, the Lagos date, the unpaid principal that day, the fee the rule gives before the cap, and the amount actually applied after the cap. For any instalment, the applied amounts add up to its `lateFee` on the schedule. The repayment rows show how each fee was paid.

## Auto-repay (Part C)

Each due date gets collection attempts at 08:00 Lagos time, with retries at 14:00 and 20:00 that day. Later overdue days get one attempt at 08:00. Attempts keep running each morning until the loan is cleared.

### How an attempt is charged once

- **Claim.** A worker claims a slot by inserting an attempt row. The table has a unique key on `(loan_id, instalment_number, scheduled_at)`. A second worker that tries the same slot gets a duplicate-key error and skips it.
- **One transaction.** The debit, the loan allocation, the attempt result and the notification commit together. If the process dies partway through, everything rolls back and the attempt is retried.
- **Recovery.** A claimed attempt holds a two-minute lease. If the worker dies, the next tick takes the attempt over after the lease expires. The takeover is a conditional update, so only one worker can win it.
- **Lock order.** Wallet, then loan, then attempt. Every other money path uses the same order, so manual repayments and auto-repay can't deadlock.
- **Amount owed.** It is read under the locks. A manual repayment that commits first is seen, so auto-repay only takes what is still owed.

Two tests cover the risky cases: a manual repayment during an attempt, and a crash between the debit and the allocation.

### Load test

`npm run load:auto-repay` seeds 20,000 loans due on the same day, then runs the 08:00 tick.

| Run | Tick time | Collected | Not collected | Duplicate attempts |
| --- | --- | --- | --- | --- |
| 1 worker | 42.8 s | NGN 99,000,000 (18,000 loans) | 2,000 | 0 |
| 2 workers, same instant | 30.7 s | NGN 99,000,000 (18,000 loans) | 2,000 | 0 |

These timings come from a local MySQL 8.4 setup, not from the hosted environment.

### What to change before 40,000 borrowers

Every worker scans the full list of enabled loans and claims slots one loan at a time. The claims keep the money correct, but the scan and the per-loan queries are repeated by every worker, and they grow with the book. Before the book doubles, split the loans between workers, for example by `loan_id % worker_count`, so each worker only scans its share. Add an index on `auto_repay_settings (enabled, loan_id)`.

## Rollout

The brief requires zero downtime. While the new version rolls out, the previous version keeps serving traffic against the migrated database. Each step below has to be safe on its own.

1. **Expand.** Run `20261215120000_expand_late_fees` and `20261215140000_create_auto_repay`, then `20261215150000_create_rollout_state`. The previous API ignores all three.
2. **Deploy the new API and worker** with `LATE_FEES_ENABLED=false` and `AUTO_REPAY_ENABLED=false`. Nothing changes for borrowers yet.
3. **Stop the previous API.** Wait until no instance of it is serving traffic. Then run `npm run job -- confirm-old-api-stopped`. Until that command runs, accrual does nothing, even with the flag on.
4. **Turn on late fees.** Set `LATE_FEES_ENABLED=true` on the worker. The first run catches up each overdue loan from its due date, one fee day at a time.
5. **Turn on auto-repay.** Set `AUTO_REPAY_ENABLED=true` on the API and worker instances.
6. **Contract.** After every instance runs the new code, run `20261215130000_contract_late_fees_default`. This drops the column default, so a missing `late_fees_accrued` value fails loudly instead of quietly becoming 0.

### Our addition, not in the brief

Step 3, and the rollout gate behind it, are our suggestion. The brief asks for zero downtime and for a repayment made through either version to show correctly in the other. It does not say how to meet that for late fees.

We checked it. We ran the starter API (commit `dae7c0d`) and the current API at the same time against one migrated database.

| Case | Result |
| --- | --- |
| Loan with no late fees: repayment through the old API, read through the new one, and the reverse | Both versions agree on amount paid, outstanding, instalment split and status. |
| Old-style loan insert before the contract step | Works, because the column default is 0. |
| Old-style loan insert after the contract step | Fails with `Field 'late_fees_accrued' doesn't have a default value`. This is why step 6 waits for the old API to be gone. |
| Loan with late fees, repayment through the old API | Does not match. The old API leaves the fee out of its outstanding figure (31,500.00 where the correct figure is 32,165.00). It applies the payment to interest before the fee, so the fee stays unpaid on the schedule. |

So a repayment made through the old version only shows correctly in the new one for loans without late fees. The gate keeps late fees off until the old version can't take any repayments. The gate is enforced in code. Accrual, the manual accrual job and the auto-repay fee step all check it.

The cost is that late fees start later. The alternative is to accept wrong outstanding figures and misplaced payments on late-fee loans during the rollout, then fix them by hand.

## Hosting

The app runs on Render. `render.yaml` at the repo root describes everything, and Render reads it from the `main` branch.

| Piece | Render service | Instances | Notes |
| --- | --- | --- | --- |
| API | `lendsqrpay-api` | 2 | Runs the database migrations before each deploy, then starts. Health checks use `/health/ready`. |
| Worker | `lendsqrpay-worker` | 2 | Runs the overdue sweep, late-fee accrual and the auto-repay tick. |
| Web app | `lendsqrpay-web` | 1 | Next.js. Talks to the API through `API_URL`. |
| Redis | `lendsqrpay-redis` | 1 | Shared rate limits, so every API instance sees the same counts. |
| MySQL | External (Aiven) | 1 | Render has no MySQL. The API and the worker both connect with the `DB_*` values. |

Live addresses:

- Web app: https://lendsqrpay-web.onrender.com
- API: https://lendsqrpay-api.onrender.com

Two decisions follow from the layout:

- **The migration runs once per deploy, before the new instances start.** Each API instance would otherwise try to migrate at the same time. The expand migrations are safe to run while the old API is still serving traffic. The contract migration is not, and waits until no old instance is left (see Rollout above).
- **Two worker instances can run the same tick.** Each due slot is claimed with an insert on a unique key, so only one instance can take it. The other instance gets a duplicate-key error and moves on.

The database connection uses TLS, because the Aiven server requires it. Set `DB_SSL=true` and paste the provider's CA certificate into `DB_SSL_CA`. Without the certificate, the app refuses the connection, because it checks the server's identity.

Open items:

- Sign-up and loan applications need a real Karma key in `ADJUTOR_API_KEY`. Without it, they return 503. The app fails closed rather than skip the check.
- The demo data comes from the seed script. Run `npm run seed` once against the hosted database, with the same `DB_*` values and the CA certificate.
- The paid Render plan is needed for two instances of each service. The free tier allows one instance and sleeps when idle.
