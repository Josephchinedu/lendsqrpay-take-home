'use client';

import { useState } from 'react';
import { Button } from '@/components/atoms/button';
import { Skeleton } from '@/components/atoms/skeleton';
import { ErrorState } from '@/components/molecules/error-state';
import { AutoRepayTimeline } from '@/components/organisms/auto-repay-timeline';
import { useAutoRepay, useSetAutoRepay } from '@/hooks/use-auto-repay';
import { ApiError } from '@/lib/api-client';
import { formatLagosDateTime, formatNaira } from '@/lib/format';

export function AutoRepayPanel({ loanId }: { loanId: number }) {
  const setting = useAutoRepay(loanId);
  const change = useSetAutoRepay(loanId);
  const [confirming, setConfirming] = useState(false);

  if (setting.isPending) {
    return <Skeleton className="h-28 w-full rounded-2xl" />;
  }
  if (setting.isError) {
    if (setting.error instanceof ApiError && setting.error.status === 404) {
      return null;
    }
    return (
      <section className="rounded-2xl border">
        <ErrorState message="We could not load auto-repay." onRetry={() => setting.refetch()} />
      </section>
    );
  }

  const { enabled, nextAttempt } = setting.data;

  const onSwitch = () => {
    if (enabled) {
      change.mutate(false);
      return;
    }
    setConfirming(true);
  };

  const turnOn = () => {
    change.mutate(true, { onSuccess: () => setConfirming(false) });
  };

  return (
    <section className="grid gap-5 rounded-2xl border p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-1">
          <h2 className="text-base font-semibold">Auto-repay</h2>
          <p className="text-[13px] text-muted-foreground">We collect each instalment from your wallet on its due date.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Auto-repay"
          disabled={change.isPending}
          onClick={onSwitch}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${enabled ? 'bg-brand' : 'bg-muted-foreground/30'}`}
        >
          <span className={`size-5 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      </div>

      {enabled && nextAttempt ? (
        <p className="text-sm">
          Next attempt: <span className="font-medium">{formatLagosDateTime(nextAttempt.at)}</span> for{' '}
          <span className="font-medium">{formatNaira(nextAttempt.amount)}</span>
        </p>
      ) : null}

      {confirming && !enabled ? (
        <div className="grid gap-4 rounded-xl bg-muted p-4">
          {nextAttempt ? (
            <p className="text-sm">
              We will try to collect {formatNaira(nextAttempt.amount)} from your wallet on {formatLagosDateTime(nextAttempt.at)}{' '}
              (Lagos time). If the wallet is short, we try again at 14:00 and 20:00 that day, then at 08:00 each morning until the
              loan is cleared.
            </p>
          ) : (
            <p className="text-sm">There is nothing left to collect on this loan.</p>
          )}
          <div className="flex flex-wrap gap-3">
            {nextAttempt ? (
              <Button variant="brand" size="sm" onClick={turnOn} disabled={change.isPending}>
                Turn on auto-repay
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {change.isError ? <p role="alert" className="text-sm text-destructive">We could not change auto-repay. Try again.</p> : null}

      <AutoRepayTimeline loanId={loanId} />
    </section>
  );
}
