import { NotFoundError } from '../../lib/errors';
import type { AuthenticatedUser } from '../auth/auth.types';
import { listLedgerEntries } from './ledger.repository';
import { findWalletById, findWalletOwner } from './wallet.repository';
import type { TransactionsQuery } from './wallet.schemas';

export async function getWalletSummary(user: AuthenticatedUser) {
  const wallet = await findWalletById(user.walletId);
  if (!wallet) {
    throw new NotFoundError('Wallet');
  }
  const owner = await findWalletOwner(wallet.id);
  return {
    id: wallet.id,
    accountNumber: wallet.account_number,
    accountName: owner ? `${owner.first_name} ${owner.last_name}` : null,
    balance: wallet.balance,
    currency: wallet.currency,
    status: wallet.status,
  };
}

export async function getWalletTransactions(user: AuthenticatedUser, query: TransactionsQuery) {
  const { rows, total } = await listLedgerEntries({
    walletId: user.walletId,
    page: query.page,
    limit: query.limit,
    sort: query.sort,
  });

  const items = [];
  for (const row of rows) {
    const counterparty = row.counterparty_wallet_id ? await findWalletOwner(row.counterparty_wallet_id) : undefined;
    items.push({
      id: row.id,
      direction: row.direction,
      amount: row.amount,
      category: row.category,
      reference: row.reference,
      narration: row.narration,
      counterparty: counterparty
        ? { name: `${counterparty.first_name} ${counterparty.last_name}`, accountNumber: counterparty.account_number }
        : null,
      createdAt: row.created_at,
    });
  }

  return {
    items,
    pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) },
  };
}
