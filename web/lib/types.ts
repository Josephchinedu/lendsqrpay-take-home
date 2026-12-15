export interface SessionUser {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  walletId: number;
  accountNumber: string;
}

export interface Wallet {
  id: number;
  accountNumber: string;
  accountName: string | null;
  balance: number;
  currency: string;
  status: 'active' | 'frozen';
}

export interface Transaction {
  id: number;
  direction: 'credit' | 'debit';
  amount: number;
  category: string;
  reference: string;
  narration: string | null;
  counterparty: { name: string; accountNumber: string } | null;
  createdAt: string;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export type LoanStatus = 'active' | 'overdue' | 'closed';

export interface LoanSummary {
  id: number;
  reference: string;
  principal: number;
  totalRepayable: number;
  amountPaid: number;
  outstanding: number;
  tenureMonths: number;
  status: LoanStatus;
  nextDueDate: string | null;
  disbursedAt: string;
}

export interface Instalment {
  number: number;
  dueDate: string;
  principal: number;
  interest: number;
  amount: number;
  amountPaid: number;
  status: 'pending' | 'partially_paid' | 'paid';
  paidAt: string | null;
  overdue: boolean;
}

export interface LoanDetail extends LoanSummary {
  interestRate: number;
  interest: number;
  closedAt: string | null;
  schedule: Instalment[];
}

export interface AutoRepayNextAttempt {
  at: string;
  amount: number;
}

export interface AutoRepaySetting {
  enabled: boolean;
  nextAttempt: AutoRepayNextAttempt | null;
}

export type AutoRepayResult = 'collected' | 'partial' | 'nothing_collected' | 'failed' | 'running';

export interface AutoRepayAttempt {
  id: number;
  scheduledAt: string;
  amountAttempted: number;
  amountCollected: number;
  result: AutoRepayResult;
  reason: string | null;
}

export interface TransferReceipt {
  reference: string;
  amount: number;
  fee: number;
  totalDebited: number;
  recipient: { accountNumber: string };
  narration: string | null;
  balanceAfter: number;
  createdAt: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}
