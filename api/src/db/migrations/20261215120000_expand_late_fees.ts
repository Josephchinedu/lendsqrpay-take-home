import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // The default lets the previous API version keep inserting loans without naming this column.
  await knex.raw(
    "ALTER TABLE loans ADD COLUMN late_fees_accrued DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT 'Late fees accrued across all instalments' AFTER amount_paid",
  );

  await knex.schema.createTable('late_fee_accruals', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.tinyint('instalment_number').unsigned().notNullable();
    table.date('lagos_date').notNullable();
    table.decimal('unpaid_principal', 18, 2).notNullable();
    table.decimal('fee', 18, 2).notNullable();
    table.decimal('applied', 18, 2).notNullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.unique(['loan_id', 'instalment_number', 'lagos_date'], { indexName: 'uq_late_fee_day' });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('late_fee_accruals');
  await knex.raw('ALTER TABLE loans DROP COLUMN late_fees_accrued');
}
