import { db } from '../../src/db/knex';
import { connectRedis, redis } from '../../src/db/redis';
import { signAccessToken } from '../../src/modules/auth/tokens';

let counter = 0;

export async function resetDatabase(): Promise<void> {
  await connectRedis();
  await redis.flushdb();
  await db.raw('SET FOREIGN_KEY_CHECKS = 0');
  for (const table of [
    'rollout_state',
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

export async function createUserWithWallet(balance = 0) {
  counter += 1;
  const suffix = counter.toString().padStart(8, '0');
  const email = `test.user${counter}@example.ng`;
  const [userId] = await db('users').insert({
    first_name: 'Test',
    last_name: `User${counter}`,
    email,
    phone: `081${suffix}`,
    password_hash: 'not-used',
  });
  const accountNumber = `95${suffix}`;
  const [walletId] = await db('wallets').insert({ user_id: userId, account_number: accountNumber, balance });
  const user = { id: Number(userId), walletId: Number(walletId), email };
  return { user, accountNumber, token: signAccessToken(user) };
}

export async function walletBalance(walletId: number): Promise<number> {
  const row = await db('wallets').where({ id: walletId }).first<{ balance: number }>('balance');
  return row.balance;
}

export async function closeConnections(): Promise<void> {
  await Promise.allSettled([db.destroy(), redis.quit()]);
}
