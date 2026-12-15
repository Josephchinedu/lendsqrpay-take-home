import type { Knex } from 'knex';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { lagosDate } from '../../lib/dates';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { outstandingOnLoan, parseSchedule, presentLoanDetail, serialiseSchedule } from '../loans/loan.presenter';
import type { LoanRow } from '../loans/loan.types';
import { allocateRepayment, nextDueDate, outstandingOnSchedule } from '../loans/schedule';
import type { RepaymentInput } from '../loans/loan.schemas';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import { lockWalletById, setWalletBalance, type WalletRow } from '../wallets/wallet.repository';

export type RepaymentSource = 'manual' | 'auto_collect';

export async function settleLoan(
  trx: Knex.Transaction,
  loan: LoanRow,
  wallet: WalletRow,
  amount: number,
  source: RepaymentSource,
): Promise<string> {
  const paidAt = clock.now();
  const { schedule } = allocateRepayment(parseSchedule(loan.schedule), amount, paidAt);
  const amountPaid = roundMoney(loan.amount_paid + amount);
  const fullyRepaid = outstandingOnSchedule(schedule) <= 0;
  const upcoming = nextDueDate(schedule);
  const reference = generateReference('RPY');

  await setWalletBalance(wallet.id, roundMoney(wallet.balance - amount), trx);
  await insertLedgerEntries(
    [
      {
        wallet_id: wallet.id,
        direction: 'debit',
        amount,
        category: 'loan_repayment',
        reference,
        narration: source === 'auto_collect' ? `Auto-collection for loan ${loan.reference}` : `Repayment for loan ${loan.reference}`,
      },
    ],
    trx,
  );
  await trx('repayments').insert({ reference, loan_id: loan.id, wallet_id: wallet.id, amount, source });

  const today = lagosDate(paidAt);
  const status = fullyRepaid ? 'closed' : loan.status === 'overdue' && upcoming && upcoming > today ? 'active' : loan.status;
  await trx('loans')
    .where({ id: loan.id })
    .update({
      schedule: serialiseSchedule(schedule),
      amount_paid: amountPaid,
      next_due_date: fullyRepaid ? null : upcoming,
      status,
      closed_at: fullyRepaid ? paidAt : null,
    });

  return reference;
}

export async function repayLoan(user: AuthenticatedUser, loanId: number, input: RepaymentInput) {
  return db.transaction(async (trx) => {
    // Lock order for every money path: wallet first, then loan. Locking the loan first deadlocks with funding.
    const owned = await trx<LoanRow>('loans').where({ id: loanId, user_id: user.id }).first('wallet_id');
    if (!owned) {
      throw new NotFoundError('Loan');
    }
    await lockWalletById(owned.wallet_id, trx);

    const loan = await trx<LoanRow>('loans').where({ id: loanId, user_id: user.id }).forUpdate().first();
    if (!loan) {
      throw new NotFoundError('Loan');
    }
    if (loan.status === 'closed') {
      throw new BusinessRuleError('LOAN_CLOSED', 'This loan is already fully repaid');
    }

    const outstanding = outstandingOnLoan(loan);
    if (input.amount > outstanding) {
      throw new BusinessRuleError('OVERPAYMENT', `You only owe NGN ${outstanding.toFixed(2)} on this loan`);
    }

    const wallet = await lockWalletById(loan.wallet_id, trx);
    if (!wallet) {
      throw new NotFoundError('Wallet');
    }
    if (wallet.balance < input.amount) {
      throw new BusinessRuleError('INSUFFICIENT_FUNDS', 'Your wallet balance is too low for this repayment');
    }

    const reference = await settleLoan(trx, loan, wallet, input.amount, 'manual');
    const updated = await trx<LoanRow>('loans').where({ id: loan.id }).first();
    return { reference, amount: input.amount, loan: presentLoanDetail(updated as LoanRow) };
  });
}
