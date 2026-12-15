import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

vi.mock('../../src/integrations/adjutor/karma.client', () => ({
  checkKarma: vi.fn(async (identity: string) => ({
    identity,
    blacklisted: false,
    reason: null,
    checkedAt: new Date().toISOString(),
  })),
}));

const app = createApp();

describe('POST /loans single active loan rule', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('creates at most one open loan when two applications arrive together', async () => {
    const borrower = await createUserWithWallet(0);
    const apply = () =>
      request(app)
        .post('/loans')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ principal: 20_000, tenureMonths: 2 });

    const responses = await Promise.all([apply(), apply()]);

    expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
    const open = await db('loans').where({ user_id: borrower.user.id }).whereIn('status', ['active', 'overdue']);
    expect(open).toHaveLength(1);
  });

  it('refuses a second application while a loan is open', async () => {
    const borrower = await createUserWithWallet(0);
    const apply = () =>
      request(app)
        .post('/loans')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ principal: 20_000, tenureMonths: 2 });

    expect((await apply()).status).toBe(201);
    const second = await apply();

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ACTIVE_LOAN_EXISTS');
  });
});
