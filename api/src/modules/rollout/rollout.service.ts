import { db } from '../../db/knex';

const LATE_FEES = 'late_fees';

/**
 * Late fees stay locked until someone confirms that no instance of the previous API is serving traffic.
 * The previous API does not know about late fees, so it would take repayments wrongly on fee-bearing loans.
 */
export async function isLateFeesUnlocked(): Promise<boolean> {
  const row = await db('rollout_state').where({ name: LATE_FEES }).first('confirmed_at');
  return Boolean(row?.confirmed_at);
}

export async function confirmOldApiStopped(now: Date): Promise<void> {
  await db('rollout_state')
    .insert({ name: LATE_FEES, confirmed_at: now })
    .onConflict('name')
    .merge(['confirmed_at']);
}
