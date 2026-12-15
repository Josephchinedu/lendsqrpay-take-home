const naira = new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Africa/Lagos',
});

const dateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Lagos',
});

const dateTimeLongFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Lagos',
});

export function formatNaira(amount: number): string {
  return naira.format(amount);
}

export function formatDate(value: string | Date): string {
  const date = typeof value === 'string' && value.length === 10 ? new Date(`${value}T12:00:00Z`) : new Date(value);
  return dateFormatter.format(date);
}

export function formatDateTime(value: string | Date): string {
  return dateTimeFormatter.format(new Date(value));
}

/** Date and time in Lagos, e.g. "10 Jan 2026, 08:00". */
export function formatLagosDateTime(value: string | Date): string {
  return dateTimeLongFormatter.format(new Date(value));
}

export function initials(name: string): string {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');
}

const categoryLabels: Record<string, string> = {
  funding: 'Wallet funding',
  transfer_in: 'Transfer received',
  transfer_out: 'Transfer sent',
  transfer_fee: 'Transfer fee',
  loan_disbursement: 'Loan disbursement',
  loan_repayment: 'Loan repayment',
};

export function categoryLabel(category: string): string {
  return categoryLabels[category] ?? category;
}
