import { allocateRepayment, buildLoanTerms, nextDueDate } from '../../src/modules/loans/schedule';

describe('buildLoanTerms', () => {
  const startDate = new Date('2025-03-10T09:00:00.000Z');

  it('computes flat monthly interest', () => {
    const terms = buildLoanTerms({ principal: 100_000, tenureMonths: 4, monthlyInterestRate: 0.05, startDate });
    expect(terms.interest).toBe(20_000);
    expect(terms.totalRepayable).toBe(120_000);
  });

  it('creates one instalment per month that adds up to the total', () => {
    const terms = buildLoanTerms({ principal: 100_000, tenureMonths: 4, monthlyInterestRate: 0.05, startDate });
    expect(terms.schedule).toHaveLength(4);
    expect(terms.schedule.map((instalment) => instalment.dueDate)).toEqual([
      '2025-04-10',
      '2025-05-10',
      '2025-06-10',
      '2025-07-10',
    ]);
    const sum = terms.schedule.reduce((total, instalment) => total + instalment.amount, 0);
    expect(sum).toBe(terms.totalRepayable);
  });

  it('clamps due dates to the end of shorter months', () => {
    const terms = buildLoanTerms({
      principal: 60_000,
      tenureMonths: 2,
      monthlyInterestRate: 0.05,
      startDate: new Date('2025-01-31T10:00:00.000Z'),
    });
    expect(terms.schedule[0]?.dueDate).toBe('2025-02-28');
    expect(terms.schedule[1]?.dueDate).toBe('2025-03-31');
  });
});

describe('allocateRepayment', () => {
  it('pays the oldest instalment first', () => {
    const { schedule } = buildLoanTerms({
      principal: 100_000,
      tenureMonths: 4,
      monthlyInterestRate: 0.05,
      startDate: new Date('2025-03-10T09:00:00.000Z'),
    });
    const result = allocateRepayment(schedule, 40_000, new Date('2025-04-09T10:00:00.000Z'));
    expect(result.allocated).toBe(40_000);
    expect(result.schedule[0]?.status).toBe('paid');
    expect(result.schedule[1]?.status).toBe('partially_paid');
    expect(result.schedule[1]?.amountPaid).toBe(10_000);
    expect(nextDueDate(result.schedule)).toBe('2025-05-10');
  });
});

describe('schedule totals (LP-103)', () => {
  it('adds up to the loan totals when the amount does not divide evenly', () => {
    const terms = buildLoanTerms({
      principal: 100_000,
      tenureMonths: 3,
      monthlyInterestRate: 0.05,
      startDate: new Date('2025-03-10T09:00:00.000Z'),
    });
    const sum = (key: 'amount' | 'principal' | 'interest') =>
      Math.round(terms.schedule.reduce((total, instalment) => total + instalment[key], 0) * 100) / 100;

    expect(terms.totalRepayable).toBe(115_000);
    expect(sum('amount')).toBe(terms.totalRepayable);
    expect(sum('principal')).toBe(terms.principal);
    expect(sum('interest')).toBe(terms.interest);
  });

  it('keeps each instalment equal to its principal plus interest', () => {
    const terms = buildLoanTerms({
      principal: 99_999.99,
      tenureMonths: 6,
      monthlyInterestRate: 0.05,
      startDate: new Date('2025-03-10T09:00:00.000Z'),
    });
    for (const instalment of terms.schedule) {
      expect(Math.round((instalment.principal + instalment.interest) * 100) / 100).toBe(instalment.amount);
    }
  });
});
