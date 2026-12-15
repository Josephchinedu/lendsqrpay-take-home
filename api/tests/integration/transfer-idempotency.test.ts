import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

const app = createApp();

describe('POST /wallet/transfers idempotency under retries', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('debits once when the same request arrives twice at the same time', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);
    const send = () =>
      request(app)
        .post('/wallet/transfers')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', 'double-tap-0001')
        .send({ accountNumber: receiver.accountNumber, amount: 5_000 });

    const [first, second] = await Promise.all([send(), send()]);

    expect([first.status, second.status]).toContain(201);
    expect([first.status, second.status].every((status) => status === 201 || status === 409)).toBe(true);
    expect(await walletBalance(sender.user.walletId)).toBe(20_000 - 5_000 - 25);
    expect(await walletBalance(receiver.user.walletId)).toBe(5_000);

    const transfers = await db('transfers').where({ sender_wallet_id: sender.user.walletId });
    expect(transfers).toHaveLength(1);
  });

  it('rejects a duplicate key row at the database level', async () => {
    const sender = await createUserWithWallet(0);
    const row = {
      user_id: sender.user.id,
      idempotency_key: 'db-unique-0001',
      request_hash: 'a'.repeat(64),
      response_status: 201,
      response_body: '{}',
    };
    await db('idempotency_keys').insert(row);

    await expect(db('idempotency_keys').insert(row)).rejects.toThrow(/Duplicate entry/);
  });
});
