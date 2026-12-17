import { createHash } from 'node:crypto';
import { addMonths } from '../../lib/dates';
import type { Instalment } from '../../modules/loans/loan.types';
import { buildLoanTerms } from '../../modules/loans/schedule';
import type { LedgerCategory } from '../../modules/wallets/ledger.repository';
import { BANKS, FIRST_NAMES, LAST_NAMES } from './names';
import { SeededRandom } from './random';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const SEED_PLAN = {
  users: 40_000,
  ledgerRows: 50_000,
  overdueLoans: 3_000,
  activeLoans: 2_400,
  closedLoans: 1_500,
  heavyAccounts: 12,
  heavyFundings: 300,
  heavyTransfers: 260,
  monthlyInterestRate: 0.05,
  drift: [
    [1864, 250_000],
    [4569, 300_000],
    [7128, 500_000],
    [14144, 150_000],
    [18633, 120_000],
    [25506, 150_000],
    [33630, 75_000],
    [34002, 200_000],
    [37116, 100_000],
  ] as ReadonlyArray<readonly [number, number]>,
  duplicateLoanUserIds: [4127, 9154, 16630, 29871],
  duplicateTransferUserIds: [2153, 3307, 5120, 8842, 11904, 15077, 19333, 22561, 27045, 30988, 35112, 38760],
} as const;

export interface SeedUser {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  created_at: Date;
}

export interface SeedWallet {
  id: number;
  user_id: number;
  account_number: string;
  balance: string;
  created_at: Date;
}

export interface SeedLedgerEntry {
  wallet_id: number;
  direction: 'credit' | 'debit';
  amount: string;
  category: LedgerCategory;
  reference: string;
  counterparty_wallet_id: number | null;
  narration: string | null;
  created_at: Date;
}

export interface SeedLoan {
  id: number;
  reference: string;
  user_id: number;
  wallet_id: number;
  principal: number;
  interest_rate: number;
  interest: number;
  total_repayable: number;
  late_fees_accrued: number;
  amount_paid: number;
  tenure_months: number;
  status: 'active' | 'overdue' | 'closed';
  schedule: string;
  next_due_date: string | null;
  disbursed_at: Date;
  closed_at: Date | null;
  created_at: Date;
}

export interface SeedDataset {
  users: SeedUser[];
  wallets: SeedWallet[];
  ledger: SeedLedgerEntry[];
  loans: SeedLoan[];
  repayments: Record<string, unknown>[];
  transfers: Record<string, unknown>[];
  idempotencyKeys: Record<string, unknown>[];
  fundingEvents: Record<string, unknown>[];
}

const koboToDecimal = (kobo: number) => (kobo / 100).toFixed(2);

export function buildDataset(now: Date, seed = 20250611): SeedDataset {
  const rng = new SeededRandom(seed);
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const horizonStart = now.getTime() - 720 * DAY;

  const users: SeedUser[] = [];
  const earliestEvent = new Map<number, number>();
  const trackedBalance = new Map<number, number>();
  const ledger: SeedLedgerEntry[] = [];
  const loans: SeedLoan[] = [];
  const repayments: Record<string, unknown>[] = [];
  const transfers: Record<string, unknown>[] = [];
  const idempotencyKeys: Record<string, unknown>[] = [];
  const fundingEvents: Record<string, unknown>[] = [];
  let sequence = 0;

  const nextReference = (prefix: string) => {
    sequence += 1;
    return `${prefix}-SD${sequence.toString(36).toUpperCase().padStart(6, '0')}`;
  };

  const randomKey = () =>
    createHash('sha1').update(`${seed}:${rng.next()}:${sequence}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');

  const touch = (walletId: number, at: number) => {
    const current = earliestEvent.get(walletId);
    if (current === undefined || at < current) {
      earliestEvent.set(walletId, at);
    }
  };

  const balanceOf = (walletId: number) => trackedBalance.get(walletId) ?? 0;
  const adjust = (walletId: number, delta: number) => trackedBalance.set(walletId, balanceOf(walletId) + delta);

  const pushLedger = (entry: Omit<SeedLedgerEntry, 'amount' | 'created_at'> & { kobo: number; at: number }) => {
    const { kobo, at, ...rest } = entry;
    ledger.push({ ...rest, amount: koboToDecimal(kobo), created_at: new Date(at) });
    touch(entry.wallet_id, at);
  };

  const fund = (walletId: number, kobo: number, at: number) => {
    const reference = nextReference('FND');
    const sender = `${rng.pick(FIRST_NAMES)} ${rng.pick(LAST_NAMES)}`;
    const user = users[walletId - 1] as SeedUser;
    const payload = {
      event: 'collection.successful',
      data: {
        reference,
        accountNumber: accountNumberFor(walletId),
        amount: kobo / 100,
        currency: 'NGN',
        sender: { name: sender, bank: rng.pick(BANKS) },
        paidAt: new Date(at).toISOString(),
      },
    };
    fundingEvents.push({
      provider: 'collections',
      provider_reference: reference,
      wallet_id: walletId,
      amount: koboToDecimal(kobo),
      payload: JSON.stringify(payload),
      received_at: new Date(at),
    });
    pushLedger({
      wallet_id: walletId,
      direction: 'credit',
      kobo,
      category: 'funding',
      reference,
      counterparty_wallet_id: null,
      narration: sender === `${user.first_name} ${user.last_name}` ? 'Wallet funding' : `Funding from ${sender}`,
      at,
    });
    adjust(walletId, kobo);
  };

  const ensureFunds = (walletId: number, kobo: number, at: number) => {
    const shortfall = kobo - balanceOf(walletId);
    if (shortfall > 0) {
      fund(walletId, shortfall + rng.int(1, 200) * 500, at - rng.int(1, 6) * HOUR);
    }
  };

  const transfer = (
    from: number,
    to: number,
    kobo: number,
    at: number,
    key = randomKey(),
    fixedNarration?: string | null,
  ) => {
    const fee = Math.min(Math.max(Math.round(kobo * 0.005), 1_000), 10_000);
    ensureFunds(from, kobo + fee, at);
    const reference = nextReference('TRF');
    const narration =
      fixedNarration !== undefined
        ? fixedNarration
        : rng.chance(0.4)
          ? rng.pick(['Rent', 'Food', 'Thanks', 'School fees', 'Contribution', 'Refund'])
          : null;
    pushLedger({ wallet_id: from, direction: 'debit', kobo, category: 'transfer_out', reference, counterparty_wallet_id: to, narration, at });
    pushLedger({ wallet_id: from, direction: 'debit', kobo: fee, category: 'transfer_fee', reference, counterparty_wallet_id: null, narration: 'Transfer fee', at });
    pushLedger({ wallet_id: to, direction: 'credit', kobo, category: 'transfer_in', reference, counterparty_wallet_id: from, narration, at });
    adjust(from, -(kobo + fee));
    transfers.push({
      reference,
      sender_wallet_id: from,
      receiver_wallet_id: to,
      amount: koboToDecimal(kobo),
      fee: koboToDecimal(fee),
      narration,
      status: 'completed',
      created_at: new Date(at),
    });
    const body = { accountNumber: accountNumberFor(to), amount: kobo / 100, ...(narration ? { narration } : {}) };
    idempotencyKeys.push({
      user_id: from,
      idempotency_key: key,
      request_hash: createHash('sha256').update(JSON.stringify(body)).digest('hex'),
      response_status: 201,
      response_body: JSON.stringify({ data: { reference, amount: kobo / 100, fee: fee / 100 } }),
      created_at: new Date(at + 150),
    });
  };

  const createLoan = (options: {
    userId: number;
    status: SeedLoan['status'];
    tenure: number;
    principalKobo: number;
    disbursedAt: number;
    paidCount: number;
  }) => {
    const { userId, status, tenure, principalKobo, disbursedAt, paidCount } = options;
    const terms = buildLoanTerms({
      principal: principalKobo / 100,
      tenureMonths: tenure,
      monthlyInterestRate: SEED_PLAN.monthlyInterestRate,
      startDate: new Date(disbursedAt),
    });
    const id = loans.length + 1;
    const reference = `LN-SD${id.toString().padStart(6, '0')}`;
    const totalKobo = Math.round(terms.totalRepayable * 100);

    pushLedger({
      wallet_id: userId,
      direction: 'credit',
      kobo: principalKobo,
      category: 'loan_disbursement',
      reference,
      counterparty_wallet_id: null,
      narration: `Loan ${reference} disbursement`,
      at: disbursedAt,
    });
    adjust(userId, principalKobo);

    if (rng.chance(0.55)) {
      const spend = Math.round(principalKobo * (0.3 + rng.next() * 0.5));
      const recipient = rng.int(3, SEED_PLAN.users);
      if (recipient !== userId) {
        transfer(userId, recipient, Math.round(spend / 100) * 100, disbursedAt + rng.int(1, 48) * HOUR);
      }
    }

    const schedule: Instalment[] = terms.schedule.map((instalment) => ({ ...instalment }));
    let paidKobo = 0;
    let lastPaidAt = disbursedAt;
    for (let index = 0; index < paidCount; index += 1) {
      const instalment = schedule[index] as Instalment;
      const dueAt = Date.parse(`${instalment.dueDate}T00:00:00.000Z`);
      const payAt = Math.min(
        Math.max(dueAt - rng.int(0, 4) * DAY + rng.int(7, 21) * HOUR, lastPaidAt + HOUR),
        now.getTime() - HOUR,
      );
      const isFinal = status === 'closed' && index === tenure - 1;
      const kobo = isFinal ? totalKobo - paidKobo : Math.round(instalment.amount * 100);
      ensureFunds(userId, kobo, payAt);
      const repaymentReference = nextReference('RPY');
      pushLedger({
        wallet_id: userId,
        direction: 'debit',
        kobo,
        category: 'loan_repayment',
        reference: repaymentReference,
        counterparty_wallet_id: null,
        narration: `Repayment for loan ${reference}`,
        at: payAt,
      });
      adjust(userId, -kobo);
      repayments.push({
        reference: repaymentReference,
        loan_id: id,
        wallet_id: userId,
        amount: koboToDecimal(kobo),
        source: 'manual',
        created_at: new Date(payAt),
      });
      paidKobo += kobo;
      lastPaidAt = payAt;
      schedule[index] = { ...instalment, amountPaid: instalment.amount, status: 'paid', paidAt: new Date(payAt).toISOString() };
    }

    const nextDue = status === 'closed' ? null : (schedule[paidCount] as Instalment).dueDate;
    loans.push({
      id,
      reference,
      user_id: userId,
      wallet_id: userId,
      principal: terms.principal,
      interest_rate: terms.interestRate,
      interest: terms.interest,
      total_repayable: terms.totalRepayable,
      late_fees_accrued: 0,
      amount_paid: paidKobo / 100,
      tenure_months: tenure,
      status,
      schedule: JSON.stringify(schedule),
      next_due_date: nextDue,
      disbursed_at: new Date(disbursedAt),
      closed_at: status === 'closed' ? new Date(lastPaidAt) : null,
      created_at: new Date(disbursedAt),
    });
  };

  const randomPrincipalKobo = () => rng.int(10, 300) * 1_000 * 100 / 2;
  const atRandomHour = (day: Date) => day.getTime() + rng.int(7, 21) * HOUR + rng.int(0, 59) * 60_000;

  for (let id = 1; id <= SEED_PLAN.users; id += 1) {
    const first = id === 1 ? 'Adaeze' : id === 2 ? 'Tunde' : rng.pick(FIRST_NAMES);
    const last = id === 1 ? 'Okafor' : id === 2 ? 'Bakare' : rng.pick(LAST_NAMES);
    const email = id === 1 ? 'demo@lendsqrpay.test' : id === 2 ? 'tunde@lendsqrpay.test' : `${first}.${last}.${id}@example.ng`.toLowerCase();
    users.push({
      id,
      first_name: first,
      last_name: last,
      email,
      phone: `080${(30_000_000 + id).toString().padStart(8, '0')}`,
      created_at: new Date(id <= 2 ? horizonStart : rng.int(horizonStart, now.getTime() - 20 * DAY)),
    });
  }

  const driftWallets = new Map<number, number>(SEED_PLAN.drift.map(([walletId, kobo]) => [walletId, kobo]));
  const reserved = new Set<number>([...SEED_PLAN.duplicateLoanUserIds, ...SEED_PLAN.duplicateTransferUserIds, 9_811]);
  const heavy = new Set<number>([1]);
  while (heavy.size < SEED_PLAN.heavyAccounts) {
    const candidate = rng.int(3, SEED_PLAN.users);
    if (!driftWallets.has(candidate) && !reserved.has(candidate)) {
      heavy.add(candidate);
    }
  }

  for (const walletId of heavy) {
    const events = [
      ...Array.from({ length: SEED_PLAN.heavyFundings }, () => ({ kind: 'fund' as const, at: rng.int(horizonStart, now.getTime() - HOUR) })),
      ...Array.from({ length: SEED_PLAN.heavyTransfers }, () => ({ kind: 'transfer' as const, at: rng.int(horizonStart + DAY, now.getTime() - HOUR) })),
    ].sort((a, b) => a.at - b.at);
    for (const event of events) {
      if (event.kind === 'fund') {
        fund(walletId, rng.int(10, 400) * 50_000, event.at);
      } else {
        let to = rng.int(2, SEED_PLAN.users);
        if (to === walletId) {
          to = walletId === 2 ? 3 : 2;
        }
        transfer(walletId, to, rng.int(5, 500) * 10_000, event.at);
      }
    }
  }

  const loanUsers = rng.shuffle(
    Array.from({ length: SEED_PLAN.users - 2 }, (_, index) => index + 3).filter(
      (id) => !reserved.has(id) && !heavy.has(id),
    ),
  );
  let cursor = 0;
  const takeUser = () => loanUsers[cursor++] as number;

  const overdueLoan = (userId: number) => {
    const tenure = rng.int(1, 6);
    const paidCount = rng.int(0, tenure - 1);
    const dueDate = new Date(today.getTime() - rng.int(1, 120) * DAY);
    const disbursedAt = atRandomHour(addMonths(dueDate, -(paidCount + 1)));
    createLoan({ userId, status: 'overdue', tenure, principalKobo: randomPrincipalKobo(), disbursedAt, paidCount });
  };

  const activeLoan = (userId: number, forcedPaid?: number) => {
    const tenure = rng.int(1, 6);
    const paidCount = forcedPaid ?? rng.int(0, tenure - 1);
    const dueDate = new Date(today.getTime() + rng.int(1, 28) * DAY);
    const disbursedAt = Math.min(atRandomHour(addMonths(dueDate, -(paidCount + 1))), now.getTime() - 2 * DAY);
    createLoan({ userId, status: 'active', tenure, principalKobo: randomPrincipalKobo(), disbursedAt, paidCount });
  };

  const closedLoan = (userId: number) => {
    const tenure = rng.int(1, 6);
    const disbursedAt = atRandomHour(new Date(today.getTime() - rng.int(220, 700) * DAY));
    createLoan({ userId, status: 'closed', tenure, principalKobo: randomPrincipalKobo(), disbursedAt, paidCount: tenure });
  };

  closedLoan(1);
  createLoan({
    userId: 1,
    status: 'active',
    tenure: 3,
    principalKobo: 10_000_000,
    disbursedAt: Math.min(atRandomHour(addMonths(new Date(today.getTime() + 12 * DAY), -2)), now.getTime() - 2 * DAY),
    paidCount: 1,
  });
  overdueLoan(2);

  for (let i = 1; i < SEED_PLAN.overdueLoans; i += 1) overdueLoan(takeUser());
  for (let i = 1; i < SEED_PLAN.activeLoans - 2; i += 1) activeLoan(takeUser());
  for (let i = 1; i < SEED_PLAN.closedLoans; i += 1) closedLoan(takeUser());

  SEED_PLAN.duplicateLoanUserIds.forEach((userId, index) => {
    const duplicateLoanAt = now.getTime() - (9 + index * 13) * DAY;
    const principalKobo = (5 + index * 5) * 1_000_000;
    for (let i = 0; i < 2; i += 1) {
      createLoan({
        userId,
        status: 'active',
        tenure: 3,
        principalKobo,
        disbursedAt: duplicateLoanAt + i * (180 + index * 40),
        paidCount: 0,
      });
    }
  });

  SEED_PLAN.duplicateTransferUserIds.forEach((userId, index) => {
    const duplicateKey = randomKey();
    const duplicateAt = now.getTime() - (17 + index * 11) * DAY + 11 * HOUR;
    const kobo = (index + 2) * 1_250_000;
    const recipient = index === 0 ? 9_811 : rng.int(3, SEED_PLAN.users);
    fund(userId, kobo * 3, duplicateAt - 2 * DAY);
    transfer(userId, recipient, kobo, duplicateAt, duplicateKey, 'House rent');
    transfer(userId, recipient, kobo, duplicateAt + 300 + index * 37, duplicateKey, 'House rent');
  });

  const remaining = SEED_PLAN.ledgerRows - ledger.length;
  if (remaining < 0) {
    throw new Error(`Seed plan produced ${ledger.length} ledger rows, more than ${SEED_PLAN.ledgerRows}`);
  }
  for (let i = 0; i < remaining; i += 1) {
    const walletId = rng.int(3, SEED_PLAN.users);
    fund(walletId, rng.int(2, 200) * 50_000, rng.int(horizonStart + DAY, now.getTime() - HOUR));
  }

  for (const user of users) {
    const first = earliestEvent.get(user.id);
    if (first !== undefined && first <= user.created_at.getTime()) {
      user.created_at = new Date(first - rng.int(1, 72) * HOUR);
    }
  }

  const ledgerBalance = new Map<number, number>();
  for (const entry of ledger) {
    const kobo = Math.round(Number(entry.amount) * 100);
    ledgerBalance.set(entry.wallet_id, (ledgerBalance.get(entry.wallet_id) ?? 0) + (entry.direction === 'credit' ? kobo : -kobo));
  }

  const wallets: SeedWallet[] = users.map((user) => {
    const kobo = (ledgerBalance.get(user.id) ?? 0) + (driftWallets.get(user.id) ?? 0);
    if (kobo < 0) {
      throw new Error(`Wallet ${user.id} would have a negative balance`);
    }
    return {
      id: user.id,
      user_id: user.id,
      account_number: accountNumberFor(user.id),
      balance: koboToDecimal(kobo),
      created_at: user.created_at,
    };
  });

  ledger.sort((a, b) => a.created_at.getTime() - b.created_at.getTime());

  // A duplicate transfer reuses its key on purpose (the LP-102 case), but the app stores one
  // idempotency record per user and key, so only the first record is kept.
  const uniqueKeys = [...new Map(idempotencyKeys.map((row) => [`${row.user_id}|${row.idempotency_key}`, row])).values()];

  return { users, wallets, ledger, loans, repayments, transfers, idempotencyKeys: uniqueKeys, fundingEvents };
}

export function accountNumberFor(walletId: number): string {
  return `90${walletId.toString().padStart(8, '0')}`;
}
