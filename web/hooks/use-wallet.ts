'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import type { Pagination, Transaction, Wallet } from '@/lib/types';

export function useWallet() {
  return useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await api.get<{ data: Wallet }>('/wallet')).data,
  });
}

export function useTransactions(page: number, limit = 10) {
  return useQuery({
    queryKey: ['transactions', page, limit],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api.get<{ data: Transaction[]; meta: Pagination }>(
        `/wallet/transactions?page=${page}&limit=${limit}&sort=desc`,
        { signal },
      ),
  });
}
