'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api-client';
import type { AutoRepayAttempt, AutoRepaySetting } from '@/lib/types';

const POLL_MS = 5_000;
/** Auto-repay slots in Lagos time: 08:00, 14:00 and 20:00, as minutes from midnight. */
const SLOT_MINUTES = [8 * 60, 14 * 60, 20 * 60];
const POLL_FROM_MINUTES_BEFORE = 2;
const POLL_UNTIL_MINUTES_AFTER = 10;

function lagosMinuteOfDay(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Africa/Lagos',
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  return hour * 60 + minute;
}

/**
 * Attempts settle at the worker tick just after a slot, so the timeline polls from shortly before each slot
 * until shortly after it. Between slots nothing changes, so it does not poll.
 */
export function attemptsRefetchInterval(now: Date): number | false {
  const minute = lagosMinuteOfDay(now);
  const nearSlot = SLOT_MINUTES.some(
    (slot) => minute >= slot - POLL_FROM_MINUTES_BEFORE && minute <= slot + POLL_UNTIL_MINUTES_AFTER,
  );
  return nearSlot ? POLL_MS : false;
}

/** The feature is off on the server when this returns 404; the panel then hides itself. */
export function useAutoRepay(loanId: number) {
  return useQuery({
    queryKey: ['auto-repay', loanId],
    queryFn: async ({ signal }) => (await api.get<{ data: AutoRepaySetting }>(`/loans/${loanId}/auto-repay`, { signal })).data,
    retry: (failureCount, error) => !(error instanceof ApiError && error.status === 404) && failureCount < 2,
  });
}

export function useAutoRepayAttempts(loanId: number) {
  return useQuery({
    queryKey: ['auto-repay', loanId, 'attempts'],
    queryFn: async ({ signal }) =>
      (await api.get<{ data: AutoRepayAttempt[] }>(`/loans/${loanId}/auto-repay/attempts`, { signal })).data,
    refetchInterval: () => attemptsRefetchInterval(new Date()),
  });
}

export function useSetAutoRepay(loanId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) =>
      (await api.put<{ data: AutoRepaySetting }>(`/loans/${loanId}/auto-repay`, { enabled })).data,
    onSuccess: (setting) => {
      queryClient.setQueryData(['auto-repay', loanId], setting);
      void queryClient.invalidateQueries({ queryKey: ['auto-repay', loanId, 'attempts'] });
    },
  });
}
