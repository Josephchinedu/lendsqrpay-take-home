/**
 * Seeds 20,000 loans, each with one instalment due on 10 Jan 2026 (Lagos), then runs one 08:00 auto-repay tick
 * and reports how long it took and how each attempt ended.
 *
 * Refuses to run unless DB_NAME ends in "_loadtest", because it truncates the loan tables first.
 *   DB_NAME=lendsqrpay_loadtest npm run load:auto-repay
 */
import { config } from '../src/config';
import { db } from '../src/db/knex';
import { logger } from '../src/lib/logger';
import { buildLoanTerms } from '../src/modules/loans/schedule';
import { runAutoRepayTick } from '../src/modules/auto-repay/auto-repay.service';

const LOANS = Number(process.env.LOAD_TEST_LOANS ?? 20_000);
const BATCH = 1_000;
const FUNDED_SHARE = 0.9;
const TICK_AT = new Date('2026-01-10T07:00:00Z'); // 08:00 Africa/Lagos
/** Ticks started at the same instant, standing in for worker instances hitting the same slot. */
const WORKERS = Number(process.env.LOAD_TEST_WORKERS ?? 1);
const DUE_DATE_START = new Date('2025-12-10T09:00:00.000Z');

function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

async function resetTables(): Promise<void> {
  await db.raw('SET FOREIGN_KEY_CHECKS = 0');
  for (const table of [
    'notifications',
    'auto_repay_attempts',
    'auto_repay_settings',
    'late_fee_accruals',
    'idempotency_keys',
    'funding_events',
    'repayments',
    'transfers',
    'ledger_entries',
    'loans',
    'wallets',
    'users',
  ]) {
    await db.raw('TRUNCATE TABLE ??', [table]);
  }
  await db.raw('SET FOREIGN_KEY_CHECKS = 1');
}

async function seed(): Promise<void> {
  const terms = buildLoanTerms({ principal: 5_000, tenureMonths: 1, monthlyInterestRate: 0.1, startDate: DUE_DATE_START });
  const instalmentDue = terms.schedule[0]?.amount ?? 0;
  const funded = Math.round(LOANS * FUNDED_SHARE);

  for (const batch of chunks(Array.from({ length: LOANS }, (_, i) => i), BATCH)) {
    await db('users').insert(
      batch.map((i) => ({
        first_name: 'Load',
        last_name: `Borrower${i}`,
        email: `load.${i}@example.ng`,
        phone: `090${String(i).padStart(8, '0')}`,
        password_hash: 'not-used',
      })),
    );
  }
  const users = await db('users').orderBy('id').pluck('id');

  const walletRows = users.map((userId, index) => ({
    user_id: userId,
    account_number: `96${String(index).padStart(8, '0')}`,
    balance: index < funded ? instalmentDue : 0,
  }));
  for (const batch of chunks(walletRows, BATCH)) {
    await db('wallets').insert(batch);
  }
  const wallets = await db('wallets').orderBy('id').select('id', 'user_id');
  const walletByUser = new Map(wallets.map((wallet) => [Number(wallet.user_id), Number(wallet.id)]));

  for (const batch of chunks(users, BATCH)) {
    const loanRows = batch.map((userId) => ({
      reference: `LN-LT-${userId}`,
      user_id: userId,
      wallet_id: walletByUser.get(Number(userId)),
      principal: terms.principal,
      interest_rate: terms.interestRate,
      interest: terms.interest,
      total_repayable: terms.totalRepayable,
      tenure_months: 1,
      status: 'active',
      late_fees_accrued: 0,
      schedule: JSON.stringify(terms.schedule),
      next_due_date: terms.schedule[0]?.dueDate,
      disbursed_at: DUE_DATE_START,
    }));
    await db('loans').insert(loanRows);
  }
  const loans = await db('loans').select('id', 'user_id');
  for (const batch of chunks(loans, BATCH)) {
    await db('auto_repay_settings').insert(batch.map((loan) => ({ loan_id: loan.id, user_id: loan.user_id, enabled: true })));
  }
}

async function main(): Promise<void> {
  if (!config.db.database.endsWith('_loadtest')) {
    throw new Error(`Refusing to run: DB_NAME is "${config.db.database}". Use a database whose name ends in _loadtest.`);
  }

  await resetTables();
  const seedStart = Date.now();
  await seed();
  const seedSeconds = (Date.now() - seedStart) / 1000;

  const tickStart = Date.now();
  await Promise.all(Array.from({ length: WORKERS }, () => runAutoRepayTick(TICK_AT)));
  const tickSeconds = (Date.now() - tickStart) / 1000;

  const counts = await db('auto_repay_attempts').select('result').count({ n: '*' }).groupBy('result');
  const duplicates = Number((await db('auto_repay_attempts').count({ n: '*' }).first()).n) - LOANS;
  const summary = {
    loans: LOANS,
    workers: WORKERS,
    fundedShare: FUNDED_SHARE,
    seedSeconds: Number(seedSeconds.toFixed(1)),
    tickSeconds: Number(tickSeconds.toFixed(1)),
    attemptsPerResult: Object.fromEntries(counts.map((row) => [row.result, Number(row.n)])),
    attemptRowsOverLoanCount: duplicates,
    collected: Number((await db('loans').sum({ total: 'amount_paid' }).first()).total),
  };
  logger.info(summary, 'auto-repay load test finished');
  console.log(JSON.stringify(summary, null, 2));
}

main()
  .catch((error) => {
    logger.error({ err: error }, 'load test failed');
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
