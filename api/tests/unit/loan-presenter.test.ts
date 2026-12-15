import { clock } from '../../src/lib/clock';
import { presentLoanDetail } from '../../src/modules/loans/loan.presenter';
import { buildLoanTerms } from '../../src/modules/loans/schedule';
import type { LoanRow } from '../../src/modules/loans/loan.types';

function loanRow(): LoanRow {
  const terms = buildLoanTerms({
    principal: 30_000,
    tenureMonths: 3,
    monthlyInterestRate: 0.05,
    startDate: new Date('2025-01-15T10:00:00.000Z'),
  });
  return {
    id: 1,
    reference: 'LN-TEST',
    user_id: 1,
    wallet_id: 1,
    principal: terms.principal,
    interest_rate: terms.interestRate,
    interest: terms.interest,
    total_repayable: terms.totalRepayable,
    amount_paid: 0,
    late_fees_accrued: 0,
    tenure_months: 3,
    status: 'active',
    schedule: JSON.stringify(terms.schedule),
    next_due_date: '2025-02-15',
    disbursed_at: new Date('2025-01-15T10:00:00.000Z'),
    closed_at: null,
    created_at: new Date('2025-01-15T10:00:00.000Z'),
    updated_at: new Date('2025-01-15T10:00:00.000Z'),
  };
}

describe('presentLoanDetail', () => {
  afterEach(() => clock.unfreeze());

  it('flags unpaid instalments whose due date has passed', () => {
    clock.freeze(new Date('2025-03-01T12:00:00.000Z'));
    const detail = presentLoanDetail(loanRow());
    expect(detail.schedule.map((instalment) => instalment.overdue)).toEqual([true, false, false]);
  });

  it('reports the outstanding balance', () => {
    clock.freeze(new Date('2025-01-20T12:00:00.000Z'));
    expect(presentLoanDetail(loanRow()).outstanding).toBe(34_500);
  });
});
