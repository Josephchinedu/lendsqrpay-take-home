import request from 'supertest';
import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { db } from '../../src/db/knex';
import { clock } from '../../src/lib/clock';
import { insertLedgerEntries } from '../../src/modules/wallets/ledger.repository';
import { buildLoanTerms } from '../../src/modules/loans/schedule';
import { runAutoRepayTick } from '../../src/modules/auto-repay/auto-repay.service';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

vi.mock('../../src/modules/wallets/ledger.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/wallets/ledger.repository')>();
  return { ...actual, insertLedgerEntries: vi.fn(actual.insertLedgerEntries) };
});

const app = createApp();
const LAGOS_0800_D1 = '2026-01-10T07:00:00Z'; // 08:00 Africa/Lagos on 10 January
const LAGOS_1400_D1 = '2026-01-10T13:00:00Z';
const LAGOS_2000_D1 = '2026-01-10T19:00:00Z';

async function createDueLoan(walletId: number, userId: number) {
  const terms = buildLoanTerms({
    principal: 5_000,
    tenureMonths: 1,
    monthlyInterestRate: 0.1,
    startDate: new Date('2025-12-10T09:00:00.000Z'),
  });
  const [id] = await db('loans').insert({
    reference: `LN-AR-${userId}`,
    user_id: userId,
    wallet_id: walletId,
    principal: terms.principal,
    interest_rate: terms.interestRate,
    interest: terms.interest,
    total_repayable: terms.totalRepayable,
    tenure_months: 1,
    status: 'active',
    late_fees_accrued: 0,
    schedule: JSON.stringify(terms.schedule),
    next_due_date: terms.schedule[0]?.dueDate,
    disbursed_at: new Date('2025-12-10T09:00:00.000Z'),
  });
  return Number(id);
}

const toggle = (token: string, loanId: number, enabled: boolean) =>
  request(app).put(`/loans/${loanId}/auto-repay`).set('Authorization', `Bearer ${token}`).send({ enabled });

describe('auto-repay', () => {
  const previous = config.autoRepay.enabled;
  beforeEach(async () => {
    await resetDatabase();
    config.autoRepay.enabled = true;
  });
  afterEach(() => {
    clock.unfreeze();
    config.autoRepay.enabled = previous;
  });
  afterAll(closeConnections);

  it('is off unless AUTO_REPAY_ENABLED is true', async () => {
    config.autoRepay.enabled = false;
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);

    const res = await toggle(borrower.token, loanId, true);

    expect(res.status).toBe(404);
  });

  it('turns on and reports the next attempt at 08:00 Lagos on the due date', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-09T12:00:00Z'));

    const res = await toggle(borrower.token, loanId, true);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: { enabled: true, nextAttempt: { at: LAGOS_0800_D1, amount: 5_500 } },
    });
  });

  it('reads back the saved setting so the loan screen can show it', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-09T12:00:00Z'));
    const read = () =>
      request(app).get(`/loans/${loanId}/auto-repay`).set('Authorization', `Bearer ${borrower.token}`);

    // Off, but the next attempt is still shown so the borrower sees what turning it on would do.
    expect((await read()).body).toEqual({
      data: { enabled: false, nextAttempt: { at: LAGOS_0800_D1, amount: 5_500 } },
    });

    await toggle(borrower.token, loanId, true);

    expect((await read()).body).toEqual({
      data: { enabled: true, nextAttempt: { at: LAGOS_0800_D1, amount: 5_500 } },
    });
  });

  it('collects the instalment on the due date and lists the attempt newest first', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));

    await runAutoRepayTick();

    const res = await request(app)
      .get(`/loans/${loanId}/auto-repay/attempts`)
      .set('Authorization', `Bearer ${borrower.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      scheduledAt: LAGOS_0800_D1,
      amountAttempted: 5_500,
      amountCollected: 5_500,
      result: 'collected',
    });
    expect(await walletBalance(borrower.user.walletId)).toBe(4_500);
  });

  it('takes a partial payment and retries at 14:00', async () => {
    const borrower = await createUserWithWallet(2_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));
    await runAutoRepayTick();

    clock.freeze(new Date(LAGOS_1400_D1));
    await runAutoRepayTick();

    const res = await request(app)
      .get(`/loans/${loanId}/auto-repay/attempts`)
      .set('Authorization', `Bearer ${borrower.token}`);
    expect(res.body.data.map((attempt: { result: string }) => attempt.result)).toEqual(['nothing_collected', 'partial']);
    expect(res.body.data[1]).toMatchObject({ amountCollected: 2_000, scheduledAt: LAGOS_0800_D1 });
  });

  it('never charges twice when two workers run the same slot at the same time', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));

    await Promise.all([runAutoRepayTick(), runAutoRepayTick()]);

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(attempts).toHaveLength(1);
    expect(await walletBalance(borrower.user.walletId)).toBe(4_500);
  });

  it('does not overpay when a manual repayment runs during an attempt', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));

    await Promise.all([
      runAutoRepayTick(),
      request(app)
        .post(`/loans/${loanId}/repayments`)
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ amount: 5_500 }),
    ]);

    const loan = await db('loans').where({ id: loanId }).first('amount_paid');
    expect(Number(loan.amount_paid)).toBe(5_500);
    expect(await walletBalance(borrower.user.walletId)).toBe(4_500);
  });

  it('charges once when the process dies between the debit and the allocation', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));
    vi.mocked(insertLedgerEntries).mockRejectedValueOnce(new Error('process died after debit'));

    await runAutoRepayTick();
    expect(await walletBalance(borrower.user.walletId)).toBe(10_000);

    clock.freeze(new Date('2026-01-10T07:10:00Z'));
    await runAutoRepayTick();

    expect(await walletBalance(borrower.user.walletId)).toBe(4_500);
    const loan = await db('loans').where({ id: loanId }).first('amount_paid');
    expect(Number(loan.amount_paid)).toBe(5_500);
  });

  it('keeps the slots straight across midnight in Lagos', async () => {
    const borrower = await createUserWithWallet(0);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);

    clock.freeze(new Date('2026-01-10T18:30:00Z')); // 19:30 Lagos, before the 20:00 slot
    await runAutoRepayTick();
    clock.freeze(new Date('2026-01-10T19:05:00Z')); // 20:05 Lagos
    await runAutoRepayTick();
    clock.freeze(new Date('2026-01-10T23:30:00Z')); // 00:30 Lagos, 11 January
    await runAutoRepayTick();
    clock.freeze(new Date('2026-01-11T07:05:00Z')); // 08:05 Lagos, 11 January
    await runAutoRepayTick();

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId }).orderBy('scheduled_at').pluck('scheduled_at');
    // Every slot runs once, in order, including the 08:00 slot on the due date and the one after midnight.
    expect(attempts.map((at) => new Date(at).toISOString().replace('.000Z', 'Z'))).toEqual([
      LAGOS_0800_D1,
      LAGOS_1400_D1,
      LAGOS_2000_D1,
      '2026-01-11T07:00:00Z',
    ]);
  });

  it('does not cancel a running attempt when auto-repay is turned off, but stops later ones', async () => {
    const borrower = await createUserWithWallet(2_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));
    await runAutoRepayTick();

    await toggle(borrower.token, loanId, false);
    clock.freeze(new Date(LAGOS_1400_D1));
    await runAutoRepayTick();

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.result).toBe('partial');
  });

  it('lists only settled attempts, because the contract allows four results', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await db('auto_repay_attempts').insert({
      loan_id: loanId,
      instalment_number: 1,
      scheduled_at: new Date(LAGOS_0800_D1),
      status: 'running',
      lease_expires_at: new Date('2026-01-10T07:02:00Z'),
    });

    const res = await request(app)
      .get(`/loans/${loanId}/auto-repay/attempts`)
      .set('Authorization', `Bearer ${borrower.token}`);

    expect(res.body).toEqual({ data: [] });
  });

  it('notifies the borrower after every attempt', async () => {
    const borrower = await createUserWithWallet(10_000);
    const loanId = await createDueLoan(borrower.user.walletId, borrower.user.id);
    await toggle(borrower.token, loanId, true);
    clock.freeze(new Date(LAGOS_0800_D1));
    await runAutoRepayTick();

    const res = await request(app).get('/notifications').set('Authorization', `Bearer ${borrower.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ type: 'auto_repay' });
  });
});
