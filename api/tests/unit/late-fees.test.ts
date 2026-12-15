import { accrueInstalmentFees, dailyLateFeeKobo, lateFeeCapKobo } from '../../src/modules/loans/late-fees';
import { allocateRepayment, splitPaid } from '../../src/modules/loans/schedule';
import type { Instalment } from '../../src/modules/loans/loan.types';

const instalment = (overrides: Partial<Instalment> = {}): Instalment => ({
  number: 1,
  dueDate: '2026-01-10',
  principal: 5_000,
  interest: 500,
  amount: 5_500,
  amountPaid: 0,
  status: 'pending',
  paidAt: null,
  lateFee: 0,
  lateFeePaid: 0,
  lateFeeThrough: null,
  ...overrides,
});

describe('late fee rule', () => {
  it('charges 0.5% of unpaid principal per day, rounded half up to the kobo', () => {
    expect(dailyLateFeeKobo(500_000)).toBe(2_500); // NGN 5,000.00 -> NGN 25.00
    expect(dailyLateFeeKobo(100_500)).toBe(503); // NGN 1,005.00 -> 5.025 -> NGN 5.03
  });

  it('caps the total at 20% of the instalment amount', () => {
    expect(lateFeeCapKobo(550_000)).toBe(110_000);
  });

  it('charges nothing on the due day and one day for each later Lagos day', () => {
    const onDueDay = accrueInstalmentFees(instalment(), 5_000, '2026-01-10');
    expect(onDueDay.lateFee).toBe(0);

    const threeDays = accrueInstalmentFees(instalment(), 5_000, '2026-01-13');
    expect(threeDays.lateFee).toBe(75);
    expect(threeDays.accrued.map((day) => day.date)).toEqual(['2026-01-11', '2026-01-12', '2026-01-13']);
  });

  it('does not charge twice for the same day', () => {
    const first = accrueInstalmentFees(instalment(), 5_000, '2026-01-12');
    const second = accrueInstalmentFees(first.instalment, 5_000, '2026-01-12');

    expect(first.lateFee).toBe(50);
    expect(second.lateFee).toBe(50);
    expect(second.accrued).toEqual([]);
  });

  it('stops at the cap', () => {
    const result = accrueInstalmentFees(instalment(), 5_000, '2026-06-01');
    expect(result.lateFee).toBe(1_100);
  });
});

describe('repayment order: late fees, then interest, then principal', () => {
  it('pays the fee first, then interest, and reports the split', () => {
    const schedule = [instalment({ lateFee: 75 })];
    const result = allocateRepayment(schedule, 120, new Date('2026-01-14T10:00:00Z'));

    expect(result.allocated).toBe(120);
    expect(result.schedule[0]?.lateFeePaid).toBe(75);
    expect(splitPaid(result.schedule[0] as Instalment)).toEqual({ lateFeePaid: 75, interestPaid: 45, principalPaid: 0 });
  });

  it('settles the oldest instalment completely before the next', () => {
    const schedule = [instalment(), instalment({ number: 2, dueDate: '2026-02-10' })];
    const result = allocateRepayment(schedule, 5_600, new Date('2026-01-14T10:00:00Z'));

    expect(result.schedule[0]?.status).toBe('paid');
    expect(result.schedule[1]?.amountPaid).toBe(100);
  });
});
