import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { buildLoanTerms } from '../../src/modules/loans/schedule';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

async function createOverdueLoan(walletId: number, userId: number) {
  const terms = buildLoanTerms({
    principal: 20_000,
    tenureMonths: 3,
    monthlyInterestRate: 0.05,
    startDate: new Date('2025-01-10T09:00:00.000Z'),
  });
  const [id] = await db('loans').insert({
    reference: `LN-CONC-${walletId}`,
    user_id: userId,
    wallet_id: walletId,
    principal: terms.principal,
    interest_rate: terms.interestRate,
    interest: terms.interest,
    total_repayable: terms.totalRepayable,
    tenure_months: 3,
    late_fees_accrued: 0,
    status: 'overdue',
    schedule: JSON.stringify(terms.schedule),
    next_due_date: terms.schedule[0]?.dueDate,
    disbursed_at: new Date('2024-12-10T09:00:00.000Z'),
  });
  return Number(id);
}

describe('salary-day funding and manual repayment together', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('never answers 500 when credits and repayments hit the same wallet and loan', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createOverdueLoan(borrower.user.walletId, borrower.user.id);

    const fund = (index: number) => {
      const body = JSON.stringify({
        event: 'collection.successful',
        data: {
          reference: `SAL-${index.toString().padStart(6, '0')}`,
          accountNumber: borrower.accountNumber,
          amount: 1_000,
          currency: 'NGN',
          paidAt: new Date().toISOString(),
        },
      });
      const signature = createHmac('sha512', process.env.PROVIDER_WEBHOOK_SECRET ?? '').update(body).digest('hex');
      return request(app)
        .post('/webhooks/funding')
        .set('Content-Type', 'application/json')
        .set('X-Provider-Signature', `sha512=${signature}`)
        .send(body);
    };
    const repay = () =>
      request(app)
        .post(`/loans/${loanId}/repayments`)
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ amount: 500 });

    const calls = Array.from({ length: 12 }, (_, index) => (index % 2 === 0 ? fund(index) : repay()));
    const responses = await Promise.all(calls);

    const serverErrors = responses.filter((res) => res.status >= 500).map((res) => res.body);
    expect(serverErrors).toEqual([]);
  });
});
