import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useLoan, useRepayLoan } from '@/hooks/use-loans';
import { api } from '@/lib/api-client';

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('useLoan cache (LP-107)', () => {
  it('does not show one loan while another loan is requested', async () => {
    const client = newClient();
    vi.mocked(api.get).mockImplementation(async (path: string) => ({
      data: { id: Number(path.split('/').pop()), principal: 1_000 },
    }));
    const { result, rerender } = renderHook(({ id }) => useLoan(id), {
      wrapper: makeWrapper(client),
      initialProps: { id: 1 },
    });
    await waitFor(() => expect(result.current.data?.id).toBe(1));

    rerender({ id: 2 });

    expect(result.current.data?.id).not.toBe(1);
  });
});

describe('useRepayLoan refreshes what a repayment changes (LP-107)', () => {
  it('invalidates the wallet, loan list, loan and transactions after a repayment', async () => {
    const client = newClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    vi.mocked(api.post).mockResolvedValue({ data: { reference: 'RPY-1', amount: 100, loan: {} } });
    const { result } = renderHook(() => useRepayLoan(7), { wrapper: makeWrapper(client) });

    await act(async () => {
      await result.current.mutateAsync(100);
    });

    expect(spy).toHaveBeenCalledWith({ queryKey: ['wallet'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['loans'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['loan', 7] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['transactions'] });
  });
});
