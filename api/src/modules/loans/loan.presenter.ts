import { isPastDue, toDateString } from '../../lib/dates';
import { roundMoney } from '../../lib/money';
import type { Instalment, LoanRow } from './loan.types';
import { clock } from '../../lib/clock';
import { splitPaid, withLateFeeDefaults } from './schedule';

export function parseSchedule(schedule: LoanRow['schedule']): Instalment[] {
  const parsed = typeof schedule === 'string' ? (JSON.parse(schedule) as Instalment[]) : schedule;
  return parsed.map(withLateFeeDefaults);
}

export function serialiseSchedule(schedule: Instalment[]): string {
  return JSON.stringify(schedule);
}

export function normaliseDate(value: string | Date | null): string | null {
  if (!value) {
    return null;
  }
  return value instanceof Date ? toDateString(value) : value;
}

export function outstandingOnLoan(loan: LoanRow): number {
  return roundMoney(loan.total_repayable + Number(loan.late_fees_accrued) - loan.amount_paid);
}

export function presentLoanSummary(loan: LoanRow) {
  return {
    id: loan.id,
    reference: loan.reference,
    principal: loan.principal,
    totalRepayable: loan.total_repayable,
    amountPaid: loan.amount_paid,
    lateFees: Number(loan.late_fees_accrued),
    outstanding: outstandingOnLoan(loan),
    tenureMonths: loan.tenure_months,
    status: loan.status,
    nextDueDate: normaliseDate(loan.next_due_date),
    disbursedAt: loan.disbursed_at,
  };
}

export function presentLoanDetail(loan: LoanRow, now: Date = clock.now()) {
  const schedule = parseSchedule(loan.schedule);
  return {
    ...presentLoanSummary(loan),
    interestRate: loan.interest_rate,
    interest: loan.interest,
    closedAt: loan.closed_at,
    schedule: schedule.map((instalment) => {
      const { lateFeePaid, interestPaid, principalPaid } = splitPaid(instalment);
      return {
        number: instalment.number,
        dueDate: instalment.dueDate,
        principal: instalment.principal,
        interest: instalment.interest,
        amount: instalment.amount,
        amountPaid: instalment.amountPaid,
        status: instalment.status,
        paidAt: instalment.paidAt,
        lateFee: instalment.lateFee,
        lateFeePaid,
        interestPaid,
        principalPaid,
        overdue: instalment.status !== 'paid' && isPastDue(instalment.dueDate, now),
      };
    }),
  };
}
