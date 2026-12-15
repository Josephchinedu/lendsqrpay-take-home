import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

const app = createApp();

const signed = (payload: unknown) => {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha512', process.env.PROVIDER_WEBHOOK_SECRET ?? '').update(body).digest('hex');
  return { body, signature: `sha512=${signature}` };
};
const post = (payload: unknown) => {
  const { body, signature } = signed(payload);
  return request(app).post('/webhooks/funding').set('Content-Type', 'application/json').set('X-Provider-Signature', signature).send(body);
};

const event = (accountNumber: string, reference: string, amount: number) => ({
  event: 'collection.successful',
  data: {
    reference,
    accountNumber,
    amount,
    currency: 'NGN',
    sender: { name: 'Bola Ade', bank: 'GTBank' },
    paidAt: '2025-06-01T10:00:00.000Z',
  },
});

describe('POST /webhooks/funding', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('rejects an event with no signature and credits nothing', async () => {
    const owner = await createUserWithWallet(0);

    const res = await request(app).post('/webhooks/funding').send(event(owner.accountNumber, 'COL-100003', 15_000));

    expect(res.status).toBe(401);
    expect(await walletBalance(owner.user.walletId)).toBe(0);
  });

  it('rejects an event whose signature does not match the body', async () => {
    const owner = await createUserWithWallet(0);
    const { body } = signed(event(owner.accountNumber, 'COL-100004', 15_000));
    const forged = signed(event(owner.accountNumber, 'COL-100004', 1));

    const res = await request(app)
      .post('/webhooks/funding')
      .set('Content-Type', 'application/json')
      .set('X-Provider-Signature', forged.signature)
      .send(body);

    expect(res.status).toBe(401);
    expect(await walletBalance(owner.user.walletId)).toBe(0);
  });

  it('credits the wallet once per provider reference', async () => {
    const owner = await createUserWithWallet(0);

    const first = await post(event(owner.accountNumber, 'COL-100001', 15_000));
    const replay = await post(event(owner.accountNumber, 'COL-100001', 15_000));

    expect(first.body.outcome).toBe('credited');
    expect(replay.body.outcome).toBe('duplicate');
    expect(await walletBalance(owner.user.walletId)).toBe(15_000);
  });

  it('ignores events for unknown accounts', async () => {
    const res = await post(event('9000000000', 'COL-100002', 1_000));
    expect(res.body.outcome).toBe('unknown_account');
  });
});
