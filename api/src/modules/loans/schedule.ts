import { addMonths, toDateString } from '../../lib/dates';
import { fromKobo, roundMoney, toKobo } from '../../lib/money';
import type { Instalment } from './loan.types';

export interface LoanTermsInput {
  principal: number;
  tenureMonths: number;
  monthlyInterestRate: number;
  startDate: Date;
}

export interface LoanTerms {
  principal: number;
  interestRate: number;
  interest: number;
  totalRepayable: number;
  schedule: Instalment[];
}

export function buildLoanTerms({ principal, tenureMonths, monthlyInterestRate, startDate }: LoanTermsInput): LoanTerms {
  const interest = roundMoney(principal * monthlyInterestRate * tenureMonths);
  const totalRepayable = roundMoney(principal + interest);

  return {
    principal,
    interestRate: monthlyInterestRate,
    interest,
    totalRepayable,
    schedule: buildRepaymentSchedule({ principal, interest, tenureMonths, startDate }),
  };
}

export function buildRepaymentSchedule({
  principal,
  interest,
  tenureMonths,
  startDate,
}: {
  principal: number;
  interest: number;
  tenureMonths: number;
  startDate: Date;
}): Instalment[] {
  const principalParts = splitKobo(toKobo(principal), tenureMonths);
  const interestParts = splitKobo(toKobo(interest), tenureMonths);

  return Array.from({ length: tenureMonths }, (_, index) => ({
    number: index + 1,
    dueDate: toDateString(addMonths(startDate, index + 1)),
    principal: fromKobo(principalParts[index] as number),
    interest: fromKobo(interestParts[index] as number),
    amount: fromKobo((principalParts[index] as number) + (interestParts[index] as number)),
    amountPaid: 0,
    status: 'pending' as const,
    paidAt: null,
    lateFee: 0,
    lateFeePaid: 0,
    lateFeeThrough: null,
  }));
}

/** Splits an amount in kobo into equal parts; the last part takes the remainder so the parts add up exactly. */
function splitKobo(totalKobo: number, parts: number): number[] {
  const base = Math.floor(totalKobo / parts);
  return Array.from({ length: parts }, (_, index) =>
    index === parts - 1 ? totalKobo - base * (parts - 1) : base,
  );
}

/** Schedules saved before late fees existed have no fee fields; treat them as zero. */
export function withLateFeeDefaults(instalment: Instalment): Instalment {
  return { ...instalment, lateFee: instalment.lateFee ?? 0, lateFeePaid: instalment.lateFeePaid ?? 0, lateFeeThrough: instalment.lateFeeThrough ?? null };
}

/** What is still owed on one instalment: its amount, plus late fees, less everything applied. */
export function remainingOnInstalment(instalment: Instalment): number {
  return roundMoney(instalment.amount + instalment.lateFee - instalment.amountPaid);
}

/** Splits what has been applied into late fees, then interest, then principal. */
export function splitPaid(instalment: Instalment): { lateFeePaid: number; interestPaid: number; principalPaid: number } {
  const lateFeePaid = instalment.lateFeePaid;
  const instalmentPaid = roundMoney(instalment.amountPaid - lateFeePaid);
  const interestPaid = roundMoney(Math.min(instalment.interest, instalmentPaid));
  return { lateFeePaid, interestPaid, principalPaid: roundMoney(instalmentPaid - interestPaid) };
}

export function outstandingOnSchedule(schedule: Instalment[]): number {
  return roundMoney(schedule.reduce((total, instalment) => total + remainingOnInstalment(instalment), 0));
}

export function allocateRepayment(
  schedule: Instalment[],
  amount: number,
  paidAt: Date,
): { schedule: Instalment[]; allocated: number } {
  let remaining = amount;
  const updated = schedule.map((instalment) => {
    if (remaining <= 0 || remainingOnInstalment(instalment) <= 0) {
      return instalment;
    }
    const feeDue = roundMoney(instalment.lateFee - instalment.lateFeePaid);
    const feeApplied = Math.min(feeDue, remaining);
    remaining = roundMoney(remaining - feeApplied);

    const instalmentDue = roundMoney(instalment.amount - (instalment.amountPaid - instalment.lateFeePaid));
    const instalmentApplied = Math.min(instalmentDue, remaining);
    remaining = roundMoney(remaining - instalmentApplied);

    const amountPaid = roundMoney(instalment.amountPaid + feeApplied + instalmentApplied);
    const lateFeePaid = roundMoney(instalment.lateFeePaid + feeApplied);
    const fullyPaid = roundMoney(instalment.amount + instalment.lateFee - amountPaid) <= 0;
    return {
      ...instalment,
      amountPaid,
      lateFeePaid,
      status: fullyPaid ? ('paid' as const) : ('partially_paid' as const),
      paidAt: fullyPaid ? paidAt.toISOString() : instalment.paidAt,
    };
  });

  return { schedule: updated, allocated: roundMoney(amount - remaining) };
}

export function nextDueDate(schedule: Instalment[]): string | null {
  return schedule.find((instalment) => remainingOnInstalment(instalment) > 0)?.dueDate ?? null;
}
