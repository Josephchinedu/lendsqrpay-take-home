import { db } from '../db/knex';
import { lagosDate } from '../lib/dates';
import { logger } from '../lib/logger';
import { clock } from '../lib/clock';

export async function markOverdueLoans(now: Date = clock.now()): Promise<number> {
  const updated = await db('loans')
    .where('status', 'active')
    .whereNotNull('next_due_date')
    .where('next_due_date', '<', lagosDate(now))
    .update({ status: 'overdue' });

  if (updated > 0) {
    logger.info({ updated }, 'loans marked overdue');
  }
  return updated;
}
