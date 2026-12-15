import request from 'supertest';
import { createApp } from '../../src/app';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

describe('transfers in opposite directions at the same time', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('never answers 500 when two users send to each other together', async () => {
    const a = await createUserWithWallet(100_000);
    const b = await createUserWithWallet(100_000);
    const send = (from: typeof a, to: typeof a, key: string) =>
      request(app)
        .post('/wallet/transfers')
        .set('Authorization', `Bearer ${from.token}`)
        .set('Idempotency-Key', key)
        .send({ accountNumber: to.accountNumber, amount: 1_000 });

    const calls = Array.from({ length: 12 }, (_, index) =>
      index % 2 === 0 ? send(a, b, `cross-a-${index}-0001`) : send(b, a, `cross-b-${index}-0001`),
    );
    const responses = await Promise.all(calls);

    expect(responses.filter((res) => res.status >= 500)).toEqual([]);
  });
});
