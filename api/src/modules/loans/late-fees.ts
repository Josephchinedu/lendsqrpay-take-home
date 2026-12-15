import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { lagosDate, parseDateString, toDateString } from '../../lib/dates';
import { roundMoney, toKobo, fromKobo } from '../../lib/money';
import { isLateFeesUnlocked } from '../rollout/rollout.service';
import { parseSchedule, serialiseSchedule } from './loan.presenter';
import type { Instalment, LoanRow } from './loan.types';
import { remainingOnInstalment, splitPaid, withLateFeeDefaults } from './schedule';

const DAY_MS = 86_400_000;

/** 0.5% of unpaid principal per day, rounded half up to the kobo: floor((x + 100) / 200). */
export function dailyLateFeeKobo(unpaidPrincipalKobo: number): number {
  return Math.floor((unpaidPrincipalKobo + 100) / 200);
}

/** 20% of the instalment amount, rounded half up: floor((2x + 5) / 10). */
export function lateFeeCapKobo(amountKobo: number): number {
  return Math.floor((2 * amountKobo + 5) / 10);
}

function nextDay(date: string): string {
  return toDateString(new Date(parseDateString(date).getTime() + DAY_MS));
}

export interface AccruedDay {
  date: string;
  unpaidPrincipal: number;
  fee: number;
  applied: number;
}

/**
 * Adds the late fee for every Lagos day after the due date, up to and including `through`,
 * that has not been accrued yet. Days already accrued are skipped, so running twice on the
 * same day adds nothing.
 */
export function accrueInstalmentFees(
  instalment: Instalment,
  unpaidPrincipal: number,
  through: string,
): { instalment: Instalment; lateFee: number; accrued: AccruedDay[] } {
  const cap = lateFeeCapKobo(toKobo(instalment.amount));
  const dailyFee = dailyLateFeeKobo(toKobo(unpaidPrincipal));
  let feeKobo = toKobo(instalment.lateFee);
  const from = instalment.lateFeeThrough ?? instalment.dueDate;
  const accrued: AccruedDay[] = [];

  for (let day = nextDay(from); day <= through; day = nextDay(day)) {
    if (day <= instalment.dueDate) {
      continue;
    }
    const applied = Math.max(0, Math.min(dailyFee, cap - feeKobo));
    feeKobo += applied;
    accrued.push({ date: day, unpaidPrincipal, fee: fromKobo(dailyFee), applied: fromKobo(applied) });
  }

  const lateFee = fromKobo(feeKobo);
  return {
    instalment: {
      ...instalment,
      lateFee,
      lateFeeThrough: through > from ? through : from,
    },
    lateFee,
    accrued,
  };
}

/** Brings late fees up to date for every loan with an overdue instalment. Safe to run repeatedly. */
export async function accrueLateFees(now: Date = clock.now()): Promise<{ loans: number; days: number }> {
  if (!(await isLateFeesUnlocked())) {
    return { loans: 0, days: 0 };
  }
  const today = lagosDate(now);
  const loanIds = await db<LoanRow>('loans')
    .whereIn('status', ['active', 'overdue'])
    .where('next_due_date', '<', today)
    .pluck('id');

  let days = 0;
  for (const loanId of loanIds) {
    days += await accrueForLoan(Number(loanId), today);
  }
  return { loans: loanIds.length, days };
}

export async function accrueForLoan(loanId: number, today: string): Promise<number> {
  return db.transaction(async (trx) => {
    const loan = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
    if (!loan || loan.status === 'closed') {
      return 0;
    }

    const auditRows: Record<string, unknown>[] = [];
    let feeDelta = 0;
    const schedule = parseSchedule(loan.schedule).map((instalment) => {
      const current = withLateFeeDefaults(instalment);
      if (remainingOnInstalment(current) <= 0 || current.dueDate >= today) {
        return current;
      }
      const unpaidPrincipal = roundMoney(current.principal - splitPaid(current).principalPaid);
      const result = accrueInstalmentFees(current, unpaidPrincipal, today);
      for (const day of result.accrued) {
        auditRows.push({
          loan_id: loanId,
          instalment_number: current.number,
          lagos_date: day.date,
          unpaid_principal: day.unpaidPrincipal,
          fee: day.fee,
          applied: day.applied,
        });
      }
      feeDelta = roundMoney(feeDelta + result.lateFee - current.lateFee);
      return result.instalment;
    });

    if (auditRows.length === 0) {
      return 0;
    }

    await trx('late_fee_accruals').insert(auditRows);
    await trx('loans')
      .where({ id: loanId })
      .update({
        schedule: serialiseSchedule(schedule),
        late_fees_accrued: roundMoney(Number(loan.late_fees_accrued) + feeDelta),
        status: loan.status === 'active' ? 'overdue' : loan.status,
      });
    return auditRows.length;
  });
}
