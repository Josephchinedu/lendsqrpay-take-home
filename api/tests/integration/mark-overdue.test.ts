import { db } from '../../src/db/knex';
import { clock } from '../../src/lib/clock';
import { markOverdueLoans } from '../../src/jobs/mark-overdue-loans';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

async function createActiveLoan(walletId: number, userId: number, dueDate: string) {
  const [id] = await db('loans').insert({
    reference: `LN-OD-${dueDate}`,
    user_id: userId,
    wallet_id: walletId,
    principal: 10_000,
    interest_rate: 0.05,
    interest: 1_500,
    total_repayable: 11_500,
    tenure_months: 1,
    late_fees_accrued: 0,
    status: 'active',
    schedule: JSON.stringify([]),
    next_due_date: dueDate,
    disbursed_at: new Date('2025-05-10T09:00:00Z'),
  });
  return Number(id);
}

describe('markOverdueLoans uses the Lagos clock (LP-104)', () => {
  beforeEach(resetDatabase);
  afterEach(() => clock.unfreeze());
  afterAll(closeConnections);

  it('does not mark a loan overdue on its due day in Lagos', async () => {
    const borrower = await createUserWithWallet(0);
    const loanId = await createActiveLoan(borrower.user.walletId, borrower.user.id, '2025-06-10');
    clock.freeze(new Date('2025-06-10T22:00:00Z'));

    const updated = await markOverdueLoans();

    expect(updated).toBe(0);
    expect((await db('loans').where({ id: loanId }).first('status')).status).toBe('active');
  });

  it('marks it overdue once the Lagos day has ended', async () => {
    const borrower = await createUserWithWallet(0);
    const loanId = await createActiveLoan(borrower.user.walletId, borrower.user.id, '2025-06-10');
    clock.freeze(new Date('2025-06-10T23:30:00Z'));

    expect(await markOverdueLoans()).toBe(1);
    expect((await db('loans').where({ id: loanId }).first('status')).status).toBe('overdue');
  });
});
