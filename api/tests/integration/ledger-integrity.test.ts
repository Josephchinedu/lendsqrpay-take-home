import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { insertLedgerEntries } from '../../src/modules/wallets/ledger.repository';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

vi.mock('../../src/modules/wallets/ledger.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/wallets/ledger.repository')>();
  return { ...actual, insertLedgerEntries: vi.fn(actual.insertLedgerEntries) };
});

const app = createApp();

async function ledgerSum(walletId: number): Promise<number> {
  const row = await db('ledger_entries')
    .where({ wallet_id: walletId })
    .select(db.raw("COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0) AS total"))
    .first<{ total: number }>();
  return Number(row.total);
}

describe('ledger integrity', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('does not credit the receiver when the transfer rolls back', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);
    vi.mocked(insertLedgerEntries).mockRejectedValueOnce(new Error('simulated ledger write failure'));

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'ledger-test-0001')
      .send({ accountNumber: receiver.accountNumber, amount: 5_000 });

    expect(res.status).toBe(500);
    expect(await walletBalance(sender.user.walletId)).toBe(20_000);
    expect(await walletBalance(receiver.user.walletId)).toBe(0);
    expect(await ledgerSum(receiver.user.walletId)).toBe(0);
  });

  it('keeps each wallet balance equal to its ledger after a transfer', async () => {
    const sender = await createUserWithWallet(0);
    const receiver = await createUserWithWallet(0);
    await db('ledger_entries').insert({
      wallet_id: sender.user.walletId,
      direction: 'credit',
      amount: 20_000,
      category: 'funding',
      reference: 'FND-LEDGER-1',
    });
    await db('wallets').where({ id: sender.user.walletId }).update({ balance: 20_000 });

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'ledger-test-0002')
      .send({ accountNumber: receiver.accountNumber, amount: 1_234.56 });

    expect(res.status).toBe(201);
    expect(await walletBalance(sender.user.walletId)).toBe(await ledgerSum(sender.user.walletId));
    expect(await walletBalance(receiver.user.walletId)).toBe(await ledgerSum(receiver.user.walletId));
  });
});
