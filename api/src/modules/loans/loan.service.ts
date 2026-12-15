import { config } from '../../config';
import { db } from '../../db/knex';
import { checkKarma } from '../../integrations/adjutor/karma.client';
import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import { creditWallet, lockWalletById } from '../wallets/wallet.repository';
import type { ApplyForLoanInput } from './loan.schemas';
import { presentLoanDetail, presentLoanSummary } from './loan.presenter';
import type { LoanRow } from './loan.types';
import { buildLoanTerms, nextDueDate } from './schedule';
import { clock } from '../../lib/clock';

export async function listLoans(user: AuthenticatedUser) {
  const loans = await db<LoanRow>('loans').where('user_id', user.id).orderBy('created_at', 'desc');
  return loans.map(presentLoanSummary);
}

export async function getLoan(user: AuthenticatedUser, loanId: number) {
  const loan = await db<LoanRow>('loans').where({ id: loanId, user_id: user.id }).first();
  if (!loan) {
    throw new NotFoundError('Loan');
  }
  return presentLoanDetail(loan);
}

export async function applyForLoan(user: AuthenticatedUser, input: ApplyForLoanInput) {
  const karma = await checkKarma(user.email);
  if (karma.blacklisted) {
    throw new ForbiddenError('We are unable to offer you a loan at this time');
  }

  const loanId = await db.transaction(async (trx) => {
    // Lock the wallet before checking for open loans, so concurrent applications queue here.
    const wallet = await lockWalletById(user.walletId, trx);
    if (!wallet || wallet.status !== 'active') {
      throw new BusinessRuleError('WALLET_UNAVAILABLE', 'Your wallet cannot receive a disbursement right now');
    }

    const openLoan = await trx<LoanRow>('loans')
      .where('user_id', user.id)
      .whereIn('status', ['active', 'overdue'])
      .forUpdate()
      .first('id');
    if (openLoan) {
      throw new ConflictError('ACTIVE_LOAN_EXISTS', 'You already have a loan that is not fully repaid');
    }

    const disbursedAt = clock.now();
    const terms = buildLoanTerms({
      principal: input.principal,
      tenureMonths: input.tenureMonths,
      monthlyInterestRate: config.loans.monthlyInterestRate,
      startDate: disbursedAt,
    });
    const reference = generateReference('LN');

    const [id] = await trx('loans').insert({
      reference,
      user_id: user.id,
      wallet_id: wallet.id,
      principal: terms.principal,
      interest_rate: terms.interestRate,
      interest: terms.interest,
      total_repayable: terms.totalRepayable,
      tenure_months: input.tenureMonths,
      status: 'active',
      schedule: JSON.stringify(terms.schedule),
      late_fees_accrued: 0,
      next_due_date: nextDueDate(terms.schedule),
      disbursed_at: disbursedAt,
    });

    await creditWallet(wallet.id, roundMoney(terms.principal), trx);
    await insertLedgerEntries(
      [
        {
          wallet_id: wallet.id,
          direction: 'credit',
          amount: roundMoney(terms.principal),
          category: 'loan_disbursement',
          reference,
          narration: `Loan ${reference} disbursement`,
        },
      ],
      trx,
    );

    return Number(id);
  });

  return getLoan(user, loanId);
}
