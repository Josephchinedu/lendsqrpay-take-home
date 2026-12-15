import type { Knex } from 'knex';

const DUPLICATE_KEYS = `
  SELECT user_id, idempotency_key, MIN(id) AS keep_id
  FROM idempotency_keys
  GROUP BY user_id, idempotency_key
  HAVING COUNT(*) > 1
`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw('CREATE TABLE idempotency_keys_archived_duplicates LIKE idempotency_keys');
  await knex.raw(
    `INSERT INTO idempotency_keys_archived_duplicates
     SELECT k.* FROM idempotency_keys k
     JOIN (${DUPLICATE_KEYS}) d ON d.user_id = k.user_id AND d.idempotency_key = k.idempotency_key
     WHERE k.id <> d.keep_id`,
  );
  await knex.raw(
    `DELETE k FROM idempotency_keys k
     JOIN (${DUPLICATE_KEYS}) d ON d.user_id = k.user_id AND d.idempotency_key = k.idempotency_key
     WHERE k.id <> d.keep_id`,
  );
  await knex.raw('ALTER TABLE idempotency_keys DROP INDEX idx_idempotency_user_key');
  await knex.raw('ALTER TABLE idempotency_keys ADD UNIQUE INDEX uq_idempotency_user_key (user_id, idempotency_key)');
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE idempotency_keys DROP INDEX uq_idempotency_user_key');
  await knex.raw('ALTER TABLE idempotency_keys ADD INDEX idx_idempotency_user_key (user_id, idempotency_key)');
}
