import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

describe('GET /wallet/transactions access control', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('never returns another wallet ledger, even when walletId is passed', async () => {
    const victim = await createUserWithWallet(0);
    const attacker = await createUserWithWallet(0);
    await db('ledger_entries').insert({
      wallet_id: victim.user.walletId,
      direction: 'credit',
      amount: 500,
      category: 'funding',
      reference: 'FND-SECRET-1',
      created_at: new Date('2025-01-02T00:00:00Z'),
    });

    const res = await request(app)
      .get(`/wallet/transactions?walletId=${victim.user.walletId}&page=1&limit=20`)
      .set('Authorization', `Bearer ${attacker.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.total).toBe(0);
  });

  it('rejects a sort value that is not asc or desc', async () => {
    const owner = await createUserWithWallet(0);

    const res = await request(app)
      .get('/wallet/transactions?sort=desc%20,(SELECT%201)')
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});
