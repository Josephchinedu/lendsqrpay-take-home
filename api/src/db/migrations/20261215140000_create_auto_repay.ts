import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('auto_repay_settings', (table) => {
    table.bigInteger('loan_id').unsigned().primary().references('id').inTable('loans');
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.boolean('enabled').notNullable().defaultTo(false);
    table.timestamp('updated_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  });

  await knex.schema.createTable('auto_repay_attempts', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.tinyint('instalment_number').unsigned().notNullable();
    table.datetime('scheduled_at', { precision: 3 }).notNullable();
    table.enum('status', ['running', 'done']).notNullable();
    table.decimal('amount_attempted', 18, 2).notNullable().defaultTo(0);
    table.decimal('amount_collected', 18, 2).notNullable().defaultTo(0);
    table.enum('result', ['collected', 'partial', 'nothing_collected', 'failed']).nullable();
    table.string('reason', 64).nullable();
    table.datetime('lease_expires_at', { precision: 3 }).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.timestamp('updated_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    // The slot is the claim: a second worker inserting the same slot gets a duplicate-key error and stands down.
    table.unique(['loan_id', 'instalment_number', 'scheduled_at'], { indexName: 'uq_auto_repay_slot' });
    table.index(['status', 'lease_expires_at'], 'idx_auto_repay_lease');
  });

  await knex.schema.createTable('notifications', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.string('type', 32).notNullable();
    table.string('title', 120).notNullable();
    table.string('body', 500).notNullable();
    table.json('data').nullable();
    table.timestamp('read_at', { precision: 3 }).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.index(['user_id', 'created_at'], 'idx_notifications_user_created');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('notifications');
  await knex.schema.dropTable('auto_repay_attempts');
  await knex.schema.dropTable('auto_repay_settings');
}
