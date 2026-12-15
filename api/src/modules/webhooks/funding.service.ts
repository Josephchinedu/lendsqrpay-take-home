import { db } from '../../db/knex';
import { isPastDue } from '../../lib/dates';
import { logger } from '../../lib/logger';
import { roundMoney } from '../../lib/money';
import { parseSchedule } from '../loans/loan.presenter';
import { remainingOnInstalment } from '../loans/schedule';
import type { LoanRow } from '../loans/loan.types';
import { settleLoan } from '../repayments/repayment.service';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import { creditWallet, findWalletByAccountNumber, lockWalletById } from '../wallets/wallet.repository';
import type { FundingWebhookPayload } from './funding.schemas';

const PROVIDER = 'collections';

export type FundingOutcome = 'credited' | 'credited_and_collected' | 'duplicate' | 'unknown_account';

export async function processFundingEvent(payload: FundingWebhookPayload): Promise<FundingOutcome> {
  const { data } = payload;

  return db.transaction(async (trx) => {
    const wallet = await findWalletByAccountNumber(data.accountNumber, trx);
    if (!wallet) {
      logger.warn({ reference: data.reference }, 'funding event for unknown account');
      return 'unknown_account';
    }

    // Lock order for every money path: wallet first, then loans.
    await lockWalletById(wallet.id, trx);

    const inserted = await trx('funding_events')
      .insert({
        provider: PROVIDER,
        provider_reference: data.reference,
        wallet_id: wallet.id,
        amount: data.amount,
        payload: JSON.stringify(payload),
      })
      .onConflict(['provider', 'provider_reference'])
      .ignore();

    if (!inserted[0]) {
      return 'duplicate';
    }

    await creditWallet(wallet.id, data.amount, trx);
    await insertLedgerEntries(
      [
        {
          wallet_id: wallet.id,
          direction: 'credit',
          amount: data.amount,
          category: 'funding',
          reference: data.reference,
          narration: data.sender?.name ? `Funding from ${data.sender.name}` : 'Wallet funding',
        },
      ],
      trx,
    );

    const overdueLoan = await trx<LoanRow>('loans')
      .where({ wallet_id: wallet.id, status: 'overdue' })
      .orderBy('next_due_date', 'asc')
      .forUpdate()
      .first();
    if (!overdueLoan) {
      return 'credited';
    }

    const funded = await lockWalletById(wallet.id, trx);
    const arrears = roundMoney(
      parseSchedule(overdueLoan.schedule)
        .filter((instalment) => remainingOnInstalment(instalment) > 0 && isPastDue(instalment.dueDate))
        .reduce((total, instalment) => total + remainingOnInstalment(instalment), 0),
    );
    const collectable = roundMoney(Math.min(funded?.balance ?? 0, arrears));
    if (!funded || collectable <= 0) {
      return 'credited';
    }

    await settleLoan(trx, overdueLoan, funded, collectable, 'auto_collect');
    logger.info({ loanId: overdueLoan.id, amount: collectable }, 'arrears collected from funding');
    return 'credited_and_collected';
  });
}
