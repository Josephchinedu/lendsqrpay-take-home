import { clock } from './clock';

export const BUSINESS_TIMEZONE = 'Africa/Lagos';

export function addMonths(date: Date, months: number): Date {
  const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const targetMonth = result.getUTCMonth() + months;
  result.setUTCDate(1);
  result.setUTCMonth(targetMonth);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return result;
}

export function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseDateString(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

/** The Africa/Lagos calendar date (YYYY-MM-DD) of an instant. */
export function lagosDate(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** An instalment is overdue from the start of the Lagos day after its due date. */
export function isPastDue(dueDate: string, now: Date = clock.now()): boolean {
  return lagosDate(now) > dueDate;
}
