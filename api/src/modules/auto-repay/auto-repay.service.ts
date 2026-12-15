import type { Knex } from 'knex';
import { config } from '../../config';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { lagosDate } from '../../lib/dates';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { accrueForLoan } from '../loans/late-fees';
import { isLateFeesUnlocked } from '../rollout/rollout.service';
import { outstandingOnLoan, parseSchedule } from '../loans/loan.presenter';
import type { LoanRow } from '../loans/loan.types';
import { remainingOnInstalment } from '../loans/schedule';
import { settleLoan } from '../repayments/repayment.service';
import { lockWalletById, type WalletRow } from '../wallets/wallet.repository';
import { amountDueBy, formatInstant, slotsBetween } from './auto-repay.slots';

const LEASE_MS = 2 * 60 * 1000;
const YEAR_MS = 366 * 24 * 60 * 60 * 1000;
const ATTEMPT_LIST_LIMIT = 50;

type AttemptResult = 'collected' | 'partial' | 'nothing_collected' | 'failed';

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: string }).code === 'ER_DUP_ENTRY';
}

async function openLoanForUser(user: AuthenticatedUser, loanId: number): Promise<LoanRow> {
  const loan = await db<LoanRow>('loans').where({ id: loanId, user_id: user.id }).first();
  if (!loan) {
    throw new NotFoundError('Loan');
  }
  return loan;
}

/** The next slot and what it would collect. Reported whether or not auto-repay is on, so the borrower can preview it. */
function nextAttemptFor(loan: LoanRow, now: Date): { at: string; amount: number } | null {
  if (loan.status === 'closed') {
    return null;
  }
  const schedule = parseSchedule(loan.schedule);
  const [next] = slotsBetween(schedule, now, new Date(now.getTime() + YEAR_MS));
  if (!next) {
    return null;
  }
  return {
    at: formatInstant(next),
    amount: amountDueBy(schedule, lagosDate(next), outstandingOnLoan(loan)),
  };
}

export async function setAutoRepay(user: AuthenticatedUser, loanId: number, enabled: boolean) {
  const loan = await openLoanForUser(user, loanId);
  if (enabled && loan.status === 'closed') {
    throw new BusinessRuleError('LOAN_CLOSED', 'This loan is already fully repaid');
  }

  const now = clock.now();
  await db('auto_repay_settings')
    .insert({ loan_id: loanId, user_id: user.id, enabled, updated_at: now })
    .onConflict('loan_id')
    .merge(['enabled', 'updated_at']);

  return { enabled, nextAttempt: nextAttemptFor(loan, now) };
}

export async function getAutoRepay(user: AuthenticatedUser, loanId: number) {
  const loan = await openLoanForUser(user, loanId);
  const setting = await db('auto_repay_settings').where({ loan_id: loanId }).first('enabled');
  const enabled = Boolean(setting?.enabled);
  return { enabled, nextAttempt: nextAttemptFor(loan, clock.now()) };
}

export async function listAttempts(user: AuthenticatedUser, loanId: number) {
  await openLoanForUser(user, loanId);
  // Only settled attempts are listed: the contract fixes result to four values.
  const rows = await db('auto_repay_attempts')
    .where({ loan_id: loanId, status: 'done' })
    .orderBy([
      { column: 'scheduled_at', order: 'desc' },
      { column: 'id', order: 'desc' },
    ])
    .limit(ATTEMPT_LIST_LIMIT);

  return rows.map((row) => ({
    id: Number(row.id),
    scheduledAt: formatInstant(new Date(row.scheduled_at)),
    amountAttempted: Number(row.amount_attempted),
    amountCollected: Number(row.amount_collected),
    result: row.result as AttemptResult,
    reason: row.reason as string | null,
  }));
}

/**
 * One pass of the auto-repay worker: finish attempts whose lease has expired (a previous worker died
 * mid-attempt), then claim and run every slot that is due for each enabled loan.
 */
export async function runAutoRepayTick(now: Date = clock.now()): Promise<void> {
  for (const attemptId of await reclaimExpired(now)) {
    await runAttemptSafely(attemptId, now);
  }

  const loanIds = await db('auto_repay_settings as s')
    .join('loans as l', 'l.id', 's.loan_id')
    .where('s.enabled', true)
    .whereIn('l.status', ['active', 'overdue'])
    .pluck('l.id');

  for (const loanId of loanIds) {
    try {
      await runDueSlots(Number(loanId), now);
    } catch (error) {
      logger.error({ err: error, loanId }, 'auto-repay slot run failed');
    }
  }
}

async function runDueSlots(loanId: number, now: Date): Promise<void> {
  const loan = await db<LoanRow>('loans').where({ id: loanId }).first();
  if (!loan) {
    return;
  }
  const schedule = parseSchedule(loan.schedule);
  const claimed = new Set(
    (await db('auto_repay_attempts').where({ loan_id: loanId }).pluck('scheduled_at')).map((at) => new Date(at).getTime()),
  );
  const instalmentNumber = schedule.find((instalment) => remainingOnInstalment(instalment) > 0)?.number;
  if (instalmentNumber === undefined) {
    return;
  }

  for (const at of slotsBetween(schedule, new Date(0), now)) {
    if (claimed.has(at.getTime())) {
      continue;
    }
    const attemptId = await claimSlot(loanId, instalmentNumber, at, now);
    if (attemptId !== null) {
      await runAttemptSafely(attemptId, now);
    }
  }
}

/** Inserting the slot is the claim. A duplicate key means another worker already has it. */
async function claimSlot(loanId: number, instalmentNumber: number, at: Date, now: Date): Promise<number | null> {
  try {
    const [id] = await db('auto_repay_attempts').insert({
      loan_id: loanId,
      instalment_number: instalmentNumber,
      scheduled_at: at,
      status: 'running',
      lease_expires_at: new Date(now.getTime() + LEASE_MS),
      created_at: now,
      updated_at: now,
    });
    return Number(id);
  } catch (error) {
    if (isDuplicateKey(error)) {
      return null;
    }
    throw error;
  }
}

async function reclaimExpired(now: Date): Promise<number[]> {
  const stale = await db('auto_repay_attempts').where({ status: 'running' }).where('lease_expires_at', '<', now).pluck('id');
  const reclaimed: number[] = [];
  for (const id of stale) {
    const updated = await db('auto_repay_attempts')
      .where({ id, status: 'running' })
      .where('lease_expires_at', '<', now)
      .update({ lease_expires_at: new Date(now.getTime() + LEASE_MS), updated_at: now });
    if (updated === 1) {
      reclaimed.push(Number(id));
    }
  }
  return reclaimed;
}

async function runAttemptSafely(attemptId: number, now: Date): Promise<void> {
  try {
    await executeAttempt(attemptId, now);
  } catch (error) {
    // The row stays `running` with its lease, so a later tick reclaims it once the lease expires.
    logger.error({ err: error, attemptId }, 'auto-repay attempt failed; will retry after lease expiry');
  }
}

/**
 * Collects one slot. The debit, the loan allocation, the attempt result and the notification are one
 * transaction, so a crash leaves either all of them or none of them and the retry charges exactly once.
 */
export async function executeAttempt(attemptId: number, now: Date = clock.now()): Promise<void> {
  const attempt = await db('auto_repay_attempts').where({ id: attemptId }).first();
  if (!attempt) {
    return;
  }
  const loanId = Number(attempt.loan_id);

  // Late fees run in their own transaction and must come before the locks below.
  if (config.lateFees.enabled && (await isLateFeesUnlocked())) {
    await accrueForLoan(loanId, lagosDate(now));
  }

  await db.transaction(async (trx) => {
    // Lock order: wallet, then loan, then attempt. Same as every other money path.
    const owned = await trx<LoanRow>('loans').where({ id: loanId }).first('wallet_id');
    if (!owned) {
      return;
    }
    const wallet = await lockWalletById(owned.wallet_id, trx);
    if (!wallet) {
      throw new Error(`Wallet ${owned.wallet_id} not found for loan ${loanId}`);
    }
    const loan = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
    if (!loan) {
      return;
    }
    const current = await trx('auto_repay_attempts').where({ id: attemptId, status: 'running' }).forUpdate().first();
    if (!current) {
      return;
    }

    const outcome = await collect(trx, loan, wallet, now);

    await trx('auto_repay_attempts').where({ id: attemptId }).update({
      status: 'done',
      amount_attempted: outcome.owed,
      amount_collected: outcome.collected,
      result: outcome.result,
      reason: outcome.reason,
      lease_expires_at: null,
      updated_at: now,
    });
    await trx('notifications').insert({
      user_id: loan.user_id,
      type: 'auto_repay',
      title: outcome.title,
      body: outcome.body,
      data: JSON.stringify({ attemptId, loanId, result: outcome.result }),
      created_at: now,
    });
  });
}

async function collect(
  trx: Knex.Transaction,
  loan: LoanRow,
  wallet: WalletRow,
  now: Date,
) {
  if (loan.status === 'closed') {
    return {
      owed: 0,
      collected: 0,
      result: 'failed' as const,
      reason: 'loan_closed',
      title: 'Loan repayment not collected',
      body: 'This loan is already fully repaid, so nothing was collected.',
    };
  }

  const owed = amountDueBy(parseSchedule(loan.schedule), lagosDate(now), outstandingOnLoan(loan));
  if (owed === 0) {
    return {
      owed,
      collected: 0,
      result: 'collected' as const,
      reason: 'already_paid',
      title: 'Loan repayment up to date',
      body: 'Your repayments for this date were already paid, so nothing was collected.',
    };
  }

  const collected = roundMoney(Math.min(owed, wallet.balance));
  if (collected > 0) {
    await settleLoan(trx, loan, wallet, collected, 'auto_collect');
  }

  const naira = (value: number) => `NGN ${value.toFixed(2)}`;
  if (collected === owed) {
    return {
      owed,
      collected,
      result: 'collected' as const,
      reason: null,
      title: 'Loan repayment collected',
      body: `We collected ${naira(collected)} for your loan ${loan.reference}.`,
    };
  }
  if (collected > 0) {
    return {
      owed,
      collected,
      result: 'partial' as const,
      reason: 'insufficient_funds',
      title: 'Partial loan repayment collected',
      body: `We collected ${naira(collected)} of the ${naira(owed)} due. We will try again at the next scheduled time.`,
    };
  }
  return {
    owed,
    collected,
    result: 'nothing_collected' as const,
    reason: 'insufficient_funds',
    title: 'Loan repayment not collected',
    body: `Your wallet did not have the ${naira(owed)} due. We will try again at the next scheduled time.`,
  };
}
