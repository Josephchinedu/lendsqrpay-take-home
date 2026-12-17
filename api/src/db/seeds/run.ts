import bcrypt from 'bcryptjs';
import type { Knex } from 'knex';
import { logger } from '../../lib/logger';
import { db } from '../knex';
import { buildDataset } from './dataset';

const SEED_PASSWORD = 'Password123!';
const BATCH_SIZE = 250;
const MAX_ATTEMPTS = 4;
const TABLES = [
  'idempotency_keys',
  'funding_events',
  'repayments',
  'transfers',
  'ledger_entries',
  'loans',
  'wallets',
  'users',
] as const;

// Each batch commits on its own. A single long transaction lost its connection
// part way through on the hosted database, so the seed commits in short steps.
function isConnectionLoss(error: unknown): boolean {
  const e = error as { fatal?: boolean; message?: string; code?: string };
  return e.fatal === true || e.code === 'PROTOCOL_CONNECTION_LOST' || /closed state|ECONNRESET/.test(e.message ?? '');
}

async function insertBatch(table: string, batch: object[]): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await db.transaction(async (trx: Knex.Transaction) => {
        await trx.raw('SET FOREIGN_KEY_CHECKS = 0');
        await trx(table).insert(batch);
        await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
      });
      return;
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isConnectionLoss(error)) throw error;
      logger.warn({ table, attempt }, 'connection lost during a batch, retrying it');
      await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    }
  }
}

async function insertInBatches(table: string, rows: object[]): Promise<void> {
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    await insertBatch(table, rows.slice(start, start + BATCH_SIZE));
  }
  logger.info({ table, rows: rows.length }, 'seeded');
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const dataset = buildDataset(new Date());
  const passwordHash = await bcrypt.hash(SEED_PASSWORD, 10);

  await db.transaction(async (trx) => {
    await trx.raw('SET FOREIGN_KEY_CHECKS = 0');
    for (const table of TABLES) {
      await trx.raw('DELETE FROM ??', [table]);
      await trx.raw('ALTER TABLE ?? AUTO_INCREMENT = 1', [table]);
    }
    await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
  });

  await insertInBatches(
    'users',
    dataset.users.map((user) => ({ ...user, password_hash: passwordHash, updated_at: user.created_at })),
  );
  await insertInBatches(
    'wallets',
    dataset.wallets.map((wallet) => ({ ...wallet, updated_at: wallet.created_at })),
  );
  await insertInBatches(
    'loans',
    dataset.loans.map((loan) => ({ ...loan, updated_at: loan.closed_at ?? loan.created_at })),
  );
  await insertInBatches('repayments', dataset.repayments);
  await insertInBatches('transfers', dataset.transfers);
  await insertInBatches('idempotency_keys', dataset.idempotencyKeys);
  await insertInBatches('funding_events', dataset.fundingEvents);
  await insertInBatches('ledger_entries', dataset.ledger);

  logger.info(
    {
      users: dataset.users.length,
      ledgerRows: dataset.ledger.length,
      loans: dataset.loans.length,
      overdue: dataset.loans.filter((loan) => loan.status === 'overdue').length,
      seconds: Math.round((Date.now() - startedAt) / 1000),
      login: { email: 'demo@lendsqrpay.test', password: SEED_PASSWORD },
    },
    'seed complete',
  );
}

main()
  .catch((error) => {
    logger.error({ err: error }, 'seed failed');
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
