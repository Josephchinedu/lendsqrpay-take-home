import type { Knex } from 'knex';

// Runs only after every API instance is on the release that writes late_fees_accrued.
// From here on, any insert that forgets the column fails instead of silently getting 0.
export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE loans ALTER COLUMN late_fees_accrued DROP DEFAULT');
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE loans ALTER COLUMN late_fees_accrued SET DEFAULT 0');
}
