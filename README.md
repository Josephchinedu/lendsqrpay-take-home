# LendsqrPay

LendsqrPay is a wallet and consumer loan service. Borrowers hold an NGN wallet, send money to other LendsqrPay accounts, take short loans that are paid straight into the wallet, and repay them from the wallet balance.

This repository holds the whole product:

| Path | What it is |
| --- | --- |
| `api/` | REST API and background worker. Node.js 22, TypeScript, Express 5, Knex, MySQL 8, Redis |
| `web/` | Borrower dashboard. Next.js 16 (App Router), React 19, TanStack Query, Tailwind CSS 4, shadcn/ui |
| `tools/adjutor-mock/` | Local stand-in for the Adjutor Karma blacklist API |
| `infra/` | Local infrastructure config |

The design notes, including the rollout order, are in [DESIGN.md](DESIGN.md). Each fixed ticket, with its cause and repair, is in [FIXES.md](FIXES.md).

## Quick start

You need Docker with Compose v2.

```bash
make up      # builds and starts mysql, redis, adjutor-mock, api, worker, web
make seed    # loads the sample dataset (about 10 seconds)
```

Then open http://localhost:3000 and sign in.

| Account | Email | Password |
| --- | --- | --- |
| Demo borrower | `demo@lendsqrpay.test` | `Password123!` |
| Second borrower | `tunde@lendsqrpay.test` | `Password123!` |

Every seeded user has the same password. Re-running `make seed` resets the data.

### Without Docker

```bash
cd api
cp .env.example .env          # point DB_* and REDIS_URL at your own MySQL 8 and Redis
npm ci
npm run migrate
npm run seed
npm run dev                   # http://localhost:4000
npm run dev:worker            # in another terminal

node ../tools/adjutor-mock/server.mjs   # http://localhost:4010

cd ../web
cp .env.example .env.local
npm ci
npm run dev                   # http://localhost:3000
```

## Live deployment

The app is hosted on Render. The web app is at https://lendsqrpay-web.onrender.com and the API is at https://lendsqrpay-api.onrender.com. The API health check is `GET /health/ready`.

The Render blueprint is `render.yaml`. Render reads it from `main`, so a push to `main` redeploys the services. The services are `lendsqrpay-api` (2 instances), `lendsqrpay-worker` (2 instances), `lendsqrpay-web` and `lendsqrpay-redis`. MySQL is an external MySQL 8 database, because Render doesn't offer one.

To set up a new copy:

1. Create a MySQL 8 database and note its host, port, user, password and name.
2. In Render, choose New > Blueprint and connect this repository.
3. Fill in the values Render asks for: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL_CA`, `CORS_ORIGINS` and `API_URL` (the two public URLs), `ADJUTOR_BASE_URL`, `ADJUTOR_API_KEY`, and `PROVIDER_WEBHOOK_SECRET`.
4. Seed the database once from your machine, with the same `DB_*` values: `npm run seed` in `api/`.

The reasoning behind the layout is in [DESIGN.md](DESIGN.md#hosting).

## Feature flags

Two features are off by default. Turn them on in the worker and API environments.

| Variable | Default | What it turns on |
| --- | --- | --- |
| `LATE_FEES_ENABLED` | `false` | Late-fee accrual. It also needs the rollout step below |
| `AUTO_REPAY_ENABLED` | `false` | Auto-repay endpoints (404 when off) and the worker's 08:00, 14:00 and 20:00 ticks |
| `AUTO_REPAY_TICK_INTERVAL_MS` | `60000` | How often the worker checks for due slots |

Run a single job by hand with `npm run job -- accrue-late-fees` or `npm run job -- auto-repay-tick`.

Late fees have one more step. Once no instance of the previous API is serving traffic, run `npm run job -- confirm-old-api-stopped`. Until then, accrual does nothing. The reason is in [DESIGN.md](DESIGN.md#rollout).

## Database design

The core tables hold users, wallets, the ledger, transfers, loans and repayments. Late fees and auto-repay add the last three relationships in the diagram.

```mermaid
erDiagram
    users ||--o| wallets : "owns"
    users ||--o{ loans : "borrows"
    users ||--o{ notifications : "receives"
    wallets ||--o{ ledger_entries : "records"
    wallets ||--o{ loans : "receives disbursement"
    wallets ||--o{ transfers : "sends or receives"
    loans ||--o{ repayments : "is repaid by"
    loans ||--o{ late_fee_accruals : "accrues"
    loans ||--o| auto_repay_settings : "has"
    loans ||--o{ auto_repay_attempts : "is collected by"
```

Money is `DECIMAL(18,2)`. A loan's schedule is a JSON column (`loans.schedule`) with one entry per instalment, and `late_fees_accrued` on the loan holds the running fee total. `auto_repay_attempts` has a unique key on `(loan_id, instalment_number, scheduled_at)`, which is what stops a slot from being charged twice.

## Tests

```bash
make test
```

or, from each package, `npm test`. API tests run against a real MySQL database named `lendsqrpay_test`, which the test setup migrates automatically. The web package uses Vitest with Testing Library.

## Sample data

The seed script (`api/src/db/seeds`) builds a deterministic snapshot shaped like production:

- 40,000 users, each with one wallet
- 50,000 ledger entries across funding, transfers, fees, disbursements and repayments
- about 6,900 loans: 3,000 overdue, 2,400 active, 1,500 closed

Production holds roughly 50 million ledger rows, so local timings are much smaller than what borrowers see. Use `EXPLAIN` and query counts as well as wall-clock time when you look at performance.

## Load test

The brief asks for 20,000 due instalments to be handled in one 08:00 run within 15 minutes. This script seeds that data and runs the tick:

```bash
mysql -u root -p -e "CREATE DATABASE lendsqrpay_loadtest"
cd api
DB_NAME=lendsqrpay_loadtest npm run migrate
DB_NAME=lendsqrpay_loadtest npm run load:auto-repay                    # one worker
DB_NAME=lendsqrpay_loadtest LOAD_TEST_WORKERS=2 npm run load:auto-repay  # two workers at once
```

The script refuses to run unless the database name ends in `_loadtest`, because it truncates the loan tables. On a local MySQL 8.4 setup, the tick took 42.8 seconds with one worker and 30.7 seconds with two. Both runs collected NGN 99,000,000 across 18,000 loans, with no duplicate attempts. Details are in [DESIGN.md](DESIGN.md#auto-repay-part-c).

## Architecture

### API

```
api/src
├── app.ts                  Express app: middleware, routers, error handling
├── server.ts               HTTP entry point with graceful shutdown
├── worker.ts               Background worker (overdue sweep)
├── config/                 Environment parsing with zod
├── db/                     Knex and Redis clients, migrations, seed
├── integrations/adjutor/   Karma blacklist client
├── jobs/                   Work run by the worker
├── lib/                    Money, dates, ids, errors, logger
├── middleware/             Auth, validation, rate limiting, request context
└── modules/
    ├── auth/               Signup, login, JWT
    ├── wallets/            Wallet summary, ledger, transaction history
    ├── transfers/          Wallet to wallet transfers and fees
    ├── idempotency/        Stored responses for retried requests
    ├── loans/              Applications, schedules, late fees, loan views
    ├── repayments/         Manual repayments and the shared settlement step
    ├── auto-repay/         Opt-in collection on due dates, slot rules and the worker tick
    ├── notifications/      In-app notifications for borrowers
    ├── webhooks/           Funding notifications from the collections provider
    └── health/             Liveness and readiness
```

Money is stored as `DECIMAL(18,2)` naira. `ledger_entries` is the record of every movement of money; each wallet's balance should always equal the sum of its ledger entries. A loan's repayment schedule lives in the `loans.schedule` JSON column.

### Web

The dashboard follows atomic design:

```
web/components
├── atoms/       shadcn/ui primitives and the smallest pieces (Button, Input, Money, Logo)
├── molecules/   small compositions (FormField, StatTile, TransactionItem, NavLink)
├── organisms/   feature blocks (TransferForm, TransactionsList, RepaymentSchedule, Sidebar)
└── templates/   page layouts (AuthTemplate, DashboardTemplate)
```

Pages under `web/app` compose templates and organisms. Data fetching lives in `web/hooks`. `components.json` points shadcn's `ui` alias at `components/atoms`, so `npx shadcn add <component>` drops new primitives in the right place.

The browser never sees the JWT. `app/api/session` exchanges credentials for an httpOnly cookie, and `app/api/backend/[...path]` forwards requests to the API with the token attached. `proxy.ts` redirects signed-out visitors to `/login`.

## Conventions and contracts

These are rules the rest of the business relies on. Changes must keep them true.

**Time.** Business logic reads the time from `src/lib/clock.ts`, never from `new Date()` or the database's `NOW()`. Setting `CLOCK_START` (an ISO timestamp) starts the API, worker and jobs at that instant, and time moves forward from there; staging uses this to rehearse month-end and due dates. Business days are Africa/Lagos calendar days.

**Money.** Amounts at the API boundary are NGN with at most 2 decimal places. Any amount we compute (fees, interest, instalments, splits) rounds half up to the nearest kobo. For every wallet, the balance equals the sum of its ledger entries at all times.

**Idempotency.** `POST /wallet/transfers` takes an `Idempotency-Key` header. For 24 hours, a request with the same key and the same body gets the same status and body as the first response, including 4xx errors. The same key with a different body gets `422 IDEMPOTENCY_KEY_REUSED`. While the first request is still being processed, a repeat gets `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`. 5xx responses are not stored.

**Mobile compatibility.** Version 3 of the mobile app is in the stores and cannot be updated for six weeks. It calls `GET /wallet/transactions?page=&limit=` and reads `data[]` and `meta { page, limit, total, pages }`. That request and response shape must keep working.

**Compliance.** We must never lend to an identity that Karma blacklists. A Karma result older than one hour must not be used for a lending decision. Signup must respond within 5 seconds.

**Funding webhook.** The collections provider signs every call with `X-Provider-Signature: sha512=<hex>`, an HMAC-SHA512 of the raw request body keyed with `PROVIDER_WEBHOOK_SECRET`. It retries any non-2xx response for up to 24 hours.

**Migrations.** Migrations run against live production data during deploys, while the previous version of the API is still serving traffic. Migrations that may only run once the previous version is fully drained go in files whose name contains `_contract_`; the pipeline runs those in a separate, later step.

**Jobs.** `npm run job -- <name>` runs a background job once, for example `npm run job -- mark-overdue`. The worker runs the same jobs on a schedule.

## API reference

All endpoints except `/auth/*`, `/health/*` and `/webhooks/*` need `Authorization: Bearer <token>`. Errors look like `{ "error": { "code", "message", "details?", "requestId" } }`.

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/auth/signup` | Creates a user and wallet after a Karma blacklist check |
| `POST` | `/auth/login` | Returns a JWT and the user |
| `GET` | `/wallet` | Balance and account details |
| `GET` | `/wallet/transactions` | `page`, `limit`, `sort` query params |
| `POST` | `/wallet/transfers` | Requires an `Idempotency-Key` header |
| `GET` | `/loans` | The borrower's loans |
| `POST` | `/loans` | `{ principal, tenureMonths }`; disburses into the wallet |
| `GET` | `/loans/:id` | Loan with its repayment schedule and late fees |
| `POST` | `/loans/:id/repayments` | `{ amount }`; debits the wallet |
| `GET` | `/loans/:id/auto-repay` | Whether auto-repay is on, and the next attempt |
| `PUT` | `/loans/:id/auto-repay` | `{ enabled }`; returns `{ enabled, nextAttempt }` |
| `GET` | `/loans/:id/auto-repay/attempts` | Settled attempts, newest first |
| `GET` | `/notifications` | The borrower's in-app notifications, newest first |
| `POST` | `/webhooks/funding` | Called by the collections provider when a wallet is funded |
| `GET` | `/health/live`, `/health/ready` | Probes |

## Local services

| Service | Port | Notes |
| --- | --- | --- |
| web | 3000 | Next.js dev server |
| api | 4000 | Reloads on change |
| adjutor-mock | 4010 | `POST /__control/latency {"ms": 2000}` changes response time, `POST /__control/mode {"mode": "ok" \| "error" \| "hang"}` simulates outages, `POST /__control/blacklist {"identity": "..."}` blacklists someone. `fraud@example.ng` and `08099999999` start blacklisted |
| mysql | 3306 | user `lendsqrpay` / `lendsqrpay`, root `root` |
| redis | 6378 | |
