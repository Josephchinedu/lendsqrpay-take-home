export type InstalmentStatus = 'pending' | 'partially_paid' | 'paid';

export interface Instalment {
  number: number;
  dueDate: string;
  principal: number;
  interest: number;
  amount: number;
  /** Cash applied to this instalment, including late fees. */
  amountPaid: number;
  status: InstalmentStatus;
  paidAt: string | null;
  /** Late fees accrued so far, capped at 20% of amount. */
  lateFee: number;
  lateFeePaid: number;
  /** Last Lagos day that late fees were accrued through. */
  lateFeeThrough: string | null;
}

export type LoanStatus = 'active' | 'overdue' | 'closed';

export interface LoanRow {
  id: number;
  reference: string;
  user_id: number;
  wallet_id: number;
  principal: number;
  interest_rate: number;
  interest: number;
  total_repayable: number;
  amount_paid: number;
  late_fees_accrued: number;
  tenure_months: number;
  status: LoanStatus;
  schedule: Instalment[] | string;
  next_due_date: string | Date | null;
  disbursed_at: Date;
  closed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
