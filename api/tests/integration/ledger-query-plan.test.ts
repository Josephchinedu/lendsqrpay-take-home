import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

describe('transaction history query plan (LP-105)', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('reads one wallet history through an index, not a full ledger scan', async () => {
    const owner = await createUserWithWallet(0);
    const others = await Promise.all([createUserWithWallet(0), createUserWithWallet(0), createUserWithWallet(0)]);
    const rows = Array.from({ length: 3_000 }, (_, index) => ({
      wallet_id: index % 4 === 0 ? owner.user.walletId : others[index % 3]!.user.walletId,
      direction: 'credit' as const,
      amount: 100,
      category: 'funding' as const,
      reference: `FND-PLAN-${index}`,
      created_at: new Date(Date.UTC(2025, 0, 1) + index * 60_000),
    }));
    for (let start = 0; start < rows.length; start += 500) {
      await db('ledger_entries').insert(rows.slice(start, start + 500));
    }
    await db.raw('ANALYZE TABLE ledger_entries');

    const [plan] = await db.raw(
      'EXPLAIN SELECT id FROM ledger_entries WHERE wallet_id = ? ORDER BY created_at DESC, id DESC LIMIT 20',
      [owner.user.walletId],
    );
    const key = (plan as { key: string | null }[])[0]?.key;

    expect(key).not.toBeNull();
    expect(key).toBe('idx_ledger_wallet_created');
  });
});
