import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { accrueLateFees } from '../../src/modules/loans/late-fees';
import { buildLoanTerms } from '../../src/modules/loans/schedule';
import { clock } from '../../src/lib/clock';
import { confirmOldApiStopped } from '../../src/modules/rollout/rollout.service';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

async function createOverdueLoan(walletId: number, userId: number) {
  const terms = buildLoanTerms({
    principal: 10_000,
    tenureMonths: 2,
    monthlyInterestRate: 0.05,
    startDate: new Date('2025-12-10T09:00:00.000Z'),
  });
  const [id] = await db('loans').insert({
    reference: `LN-FEE-${userId}`,
    user_id: userId,
    wallet_id: walletId,
    principal: terms.principal,
    interest_rate: terms.interestRate,
    interest: terms.interest,
    total_repayable: terms.totalRepayable,
    tenure_months: 2,
    late_fees_accrued: 0,
    status: 'overdue',
    schedule: JSON.stringify(terms.schedule),
    next_due_date: terms.schedule[0]?.dueDate,
    disbursed_at: new Date('2025-12-10T09:00:00.000Z'),
  });
  return Number(id);
}

describe('late fees end to end', () => {
  beforeEach(async () => {
    await resetDatabase();
    await confirmOldApiStopped(clock.now());
  });
  afterEach(() => clock.unfreeze());
  afterAll(closeConnections);

  it('running the accrual twice on the same Lagos day charges each day once', async () => {
    const borrower = await createUserWithWallet(0);
    const loanId = await createOverdueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-13T10:00:00Z')); // 11:00 Lagos on 13 January

    await accrueLateFees();
    await accrueLateFees();

    const res = await request(app).get(`/loans/${loanId}`).set('Authorization', `Bearer ${borrower.token}`);
    expect(res.body.data.schedule[0].lateFee).toBe(75);
    expect(res.body.data.schedule[1].lateFee).toBe(0);
  });

  it('shows fee, fee paid, interest paid and principal paid, and counts fees in outstanding', async () => {
    const borrower = await createUserWithWallet(20_000);
    const loanId = await createOverdueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-13T10:00:00Z'));
    await accrueLateFees();

    const res = await request(app).get(`/loans/${loanId}`).set('Authorization', `Bearer ${borrower.token}`);

    expect(res.body.data.outstanding).toBe(11_000 + 75);
    expect(res.body.data.schedule[0]).toMatchObject({
      lateFee: 75,
      lateFeePaid: 0,
      interestPaid: 0,
      principalPaid: 0,
    });
  });

  it('applies a repayment to late fees before interest and principal', async () => {
    const borrower = await createUserWithWallet(20_000);
    const loanId = await createOverdueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-13T10:00:00Z'));
    await accrueLateFees();

    const res = await request(app)
      .post(`/loans/${loanId}/repayments`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ amount: 100 });

    expect(res.status).toBe(201);
    expect(res.body.data.loan.schedule[0]).toMatchObject({ lateFeePaid: 75, interestPaid: 25, principalPaid: 0 });
  });

  it('backfills from the original due date, not from the day the job first runs', async () => {
    const borrower = await createUserWithWallet(0);
    await createOverdueLoan(borrower.user.walletId, borrower.user.id);

    clock.freeze(new Date('2026-01-20T10:00:00Z')); // days 11 to 20 January are 10 overdue days
    await accrueLateFees();

    const loan = await db('loans').first<{ schedule: { lateFee: number }[] }>('schedule');
    expect(loan.schedule[0]?.lateFee).toBe(10 * 25);
  });
});
