'use client';

import { Badge } from '@/components/atoms/badge';
import { Skeleton } from '@/components/atoms/skeleton';
import { Spinner } from '@/components/atoms/spinner';
import { ErrorState } from '@/components/molecules/error-state';
import { useAutoRepayAttempts } from '@/hooks/use-auto-repay';
import { formatLagosDateTime, formatNaira } from '@/lib/format';
import type { AutoRepayAttempt, AutoRepayResult } from '@/lib/types';

const resultLabel: Record<AutoRepayResult, { label: string; variant: 'success' | 'warning' | 'destructive' | 'secondary' }> = {
  collected: { label: 'Collected', variant: 'success' },
  partial: { label: 'Partial', variant: 'warning' },
  nothing_collected: { label: 'Not collected', variant: 'destructive' },
  failed: { label: 'Failed', variant: 'destructive' },
  running: { label: 'In progress', variant: 'secondary' },
};

function AttemptRow({ attempt }: { attempt: AutoRepayAttempt }) {
  const { label, variant } = resultLabel[attempt.result];
  return (
    <li className="flex items-center justify-between gap-4 border-t pt-3 first:border-t-0 first:pt-0">
      <div className="grid gap-0.5">
        <p className="text-sm font-medium">{formatLagosDateTime(attempt.scheduledAt)}</p>
        <p className="text-[13px] text-muted-foreground">
          {attempt.result === 'running'
            ? 'Collecting now'
            : `Collected ${formatNaira(attempt.amountCollected)} of ${formatNaira(attempt.amountAttempted)}`}
        </p>
      </div>
      <Badge variant={variant}>
        {attempt.result === 'running' ? <Spinner aria-hidden /> : null}
        {label}
      </Badge>
    </li>
  );
}

export function AutoRepayTimeline({ loanId }: { loanId: number }) {
  const attempts = useAutoRepayAttempts(loanId);

  if (attempts.isPending) {
    return (
      <div role="status" className="grid gap-3">
        <Skeleton className="h-12 w-full" />
        <span className="sr-only">Loading attempts</span>
      </div>
    );
  }

  if (attempts.isError) {
    return <ErrorState message="We could not load auto-repay attempts." onRetry={() => attempts.refetch()} />;
  }

  if (attempts.data.length === 0) {
    return (
      <div className="grid gap-1 text-center">
        <p className="text-sm font-medium">No attempts yet</p>
        <p className="text-[13px] text-muted-foreground">Attempts appear here on each due date.</p>
      </div>
    );
  }

  return (
    <ol className="grid gap-3">
      {attempts.data.map((attempt) => (
        <AttemptRow key={attempt.id} attempt={attempt} />
      ))}
    </ol>
  );
}
