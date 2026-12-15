import { db } from '../../src/db/knex';
import { clock } from '../../src/lib/clock';
import { accrueLateFees } from '../../src/modules/loans/late-fees';
import { buildLoanTerms } from '../../src/modules/loans/schedule';
import { confirmOldApiStopped, isLateFeesUnlocked } from '../../src/modules/rollout/rollout.service';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

async function createOverdueLoan(walletId: number, userId: number) {
  const terms = buildLoanTerms({
    principal: 10_000,
    tenureMonths: 2,
    monthlyInterestRate: 0.05,
    startDate: new Date('2025-12-10T09:00:00.000Z'),
  });
  const [id] = await db('loans').insert({
    reference: `LN-GATE-${userId}`,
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

describe('late fee rollout gate', () => {
  beforeEach(resetDatabase);
  afterEach(() => clock.unfreeze());
  afterAll(closeConnections);

  it('accrues nothing until someone confirms the old API has stopped', async () => {
    const borrower = await createUserWithWallet(0);
    const loanId = await createOverdueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-10T09:00:00.000Z'));

    await accrueLateFees();

    expect(await isLateFeesUnlocked()).toBe(false);
    const loan = await db('loans').where({ id: loanId }).first('late_fees_accrued');
    expect(Number(loan.late_fees_accrued)).toBe(0);
    expect(await db('late_fee_accruals').count({ n: '*' }).first()).toMatchObject({ n: 0 });
  });

  it('accrues once the old API has been confirmed stopped', async () => {
    const borrower = await createUserWithWallet(0);
    const loanId = await createOverdueLoan(borrower.user.walletId, borrower.user.id);
    clock.freeze(new Date('2026-01-10T09:00:00.000Z'));

    await confirmOldApiStopped(clock.now());
    await accrueLateFees();

    expect(await isLateFeesUnlocked()).toBe(true);
    const loan = await db('loans').where({ id: loanId }).first('late_fees_accrued');
    expect(Number(loan.late_fees_accrued)).toBeGreaterThan(0);
  });

  it('records when the confirmation was given', async () => {
    clock.freeze(new Date('2026-01-10T09:00:00.000Z'));

    await confirmOldApiStopped(clock.now());

    const row = await db('rollout_state').where({ name: 'late_fees' }).first();
    expect(new Date(row.confirmed_at).toISOString()).toBe('2026-01-10T09:00:00.000Z');
  });
});
