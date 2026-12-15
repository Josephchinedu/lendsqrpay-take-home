'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api-client';
import type { AutoRepayAttempt, AutoRepaySetting } from '@/lib/types';

const POLL_WHILE_RUNNING_MS = 5_000;

/** Polls every few seconds while an attempt is still running; otherwise stops. */
export function attemptsRefetchInterval(attempts: AutoRepayAttempt[] | undefined): number | false {
  return attempts?.some((attempt) => attempt.result === 'running') ? POLL_WHILE_RUNNING_MS : false;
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
    refetchInterval: (query) => attemptsRefetchInterval(query.state.data),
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
