import { addMonths, isPastDue, toDateString } from '../../src/lib/dates';

describe('date helpers', () => {
  it('adds calendar months', () => {
    expect(toDateString(addMonths(new Date('2025-05-15T00:00:00Z'), 1))).toBe('2025-06-15');
    expect(toDateString(addMonths(new Date('2025-11-30T00:00:00Z'), 3))).toBe('2026-02-28');
  });

  it('detects instalments that are past due', () => {
    expect(isPastDue('2025-06-10', new Date('2025-06-12T12:00:00Z'))).toBe(true);
    expect(isPastDue('2025-06-10', new Date('2025-06-08T12:00:00Z'))).toBe(false);
  });
});

describe('Lagos overdue rule (LP-104)', () => {
  it('is not overdue on the due day in Lagos, even late in the evening', () => {
    // 23:00 on 2025-06-10 in Lagos (UTC+1)
    expect(isPastDue('2025-06-10', new Date('2025-06-10T22:00:00Z'))).toBe(false);
  });

  it('is overdue from the start of the next Lagos day', () => {
    // 00:30 on 2025-06-11 in Lagos
    expect(isPastDue('2025-06-10', new Date('2025-06-10T23:30:00Z'))).toBe(true);
  });
});
