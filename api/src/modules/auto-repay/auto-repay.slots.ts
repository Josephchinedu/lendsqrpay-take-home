import { lagosDate, parseDateString, toDateString } from '../../lib/dates';
import { roundMoney } from '../../lib/money';
import type { Instalment } from '../loans/loan.types';
import { remainingOnInstalment } from '../loans/schedule';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** Africa/Lagos is UTC+1 all year, with no daylight saving. */
const LAGOS_OFFSET_HOURS = 1;

/** On a due date: 08:00, then retries at 14:00 and 20:00. Later overdue days: 08:00 only. */
const DUE_DAY_HOURS = [8, 14, 20];
const OVERDUE_DAY_HOURS = [8];

function nextDay(day: string): string {
  return toDateString(new Date(parseDateString(day).getTime() + DAY_MS));
}

/** The instant of a wall-clock hour on a Lagos calendar day. */
export function lagosInstant(day: string, hour: number): Date {
  return new Date(parseDateString(day).getTime() + (hour - LAGOS_OFFSET_HOURS) * HOUR_MS);
}

/** ISO 8601 without milliseconds for whole-second instants, e.g. 2026-01-10T07:00:00Z. */
export function formatInstant(at: Date): string {
  return at.toISOString().replace(/\.000Z$/, 'Z');
}

/**
 * Every collection slot from `from` to `until` (inclusive) for the unpaid part of a schedule.
 * Slots start on the earliest unpaid due date and never fall before the earliest unpaid due date.
 */
export function slotsBetween(schedule: Instalment[], from: Date, until: Date): Date[] {
  const unpaid = schedule.filter((instalment) => remainingOnInstalment(instalment) > 0);
  if (unpaid.length === 0) {
    return [];
  }

  const dueDays = new Set(unpaid.map((instalment) => instalment.dueDate));
  const firstDueDay = unpaid.reduce((earliest, instalment) => (instalment.dueDate < earliest ? instalment.dueDate : earliest), unpaid[0]?.dueDate ?? '');
  const fromDay = lagosDate(from);
  const lastDay = lagosDate(until);
  const slots: Date[] = [];

  for (let day = fromDay > firstDueDay ? fromDay : firstDueDay; day <= lastDay; day = nextDay(day)) {
    for (const hour of dueDays.has(day) ? DUE_DAY_HOURS : OVERDUE_DAY_HOURS) {
      const at = lagosInstant(day, hour);
      if (at >= from && at <= until) {
        slots.push(at);
      }
    }
  }
  return slots;
}

/** What is owed by the end of a Lagos day: every instalment due by then, capped at what the loan still owes. */
export function amountDueBy(schedule: Instalment[], day: string, outstanding: number): number {
  const due = schedule
    .filter((instalment) => instalment.dueDate <= day)
    .reduce((total, instalment) => total + remainingOnInstalment(instalment), 0);
  return roundMoney(Math.min(roundMoney(due), outstanding));
}
