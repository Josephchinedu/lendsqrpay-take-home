import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // Built online so writes to ledger_entries keep flowing while the index is created.
  await knex.raw(
    'ALTER TABLE ledger_entries ADD INDEX idx_ledger_wallet_created (wallet_id, created_at, id), ALGORITHM=INPLACE, LOCK=NONE',
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE ledger_entries DROP INDEX idx_ledger_wallet_created, ALGORITHM=INPLACE, LOCK=NONE');
}
