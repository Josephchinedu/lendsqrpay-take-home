import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AutoRepayPanel } from '@/components/organisms/auto-repay-panel';
import { ApiError, api } from '@/lib/api-client';

vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  api: { get: vi.fn(), put: vi.fn() },
}));

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const NEXT_ATTEMPT = { at: '2026-01-10T07:00:00Z', amount: 5500 };

function serverSetting(setting: { enabled: boolean; nextAttempt: typeof NEXT_ATTEMPT | null }) {
  vi.mocked(api.get).mockImplementation(async (path: string) =>
    path.endsWith('/attempts') ? { data: [] } : { data: setting },
  );
}

describe('AutoRepayPanel', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockReset();
    vi.mocked(api.put).mockReset();
  });

  it('stays hidden when the feature is switched off on the server', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Auto-repay not found'));
    const { container } = renderWithClient(<AutoRepayPanel loanId={7} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('shows the next attempt and asks before turning auto-repay on', async () => {
    serverSetting({ enabled: false, nextAttempt: NEXT_ATTEMPT });
    vi.mocked(api.put).mockResolvedValue({ data: { enabled: true, nextAttempt: NEXT_ATTEMPT } });
    renderWithClient(<AutoRepayPanel loanId={7} />);

    fireEvent.click(await screen.findByRole('switch', { name: /auto-repay/i }));

    expect(screen.getByText(/10 Jan 2026, 08:00/)).toBeInTheDocument();
    expect(screen.getByText(/5,500\.00/)).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Turn on auto-repay' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/loans/7/auto-repay', { enabled: true }));
  });

  it('turns auto-repay off straight away, without a confirmation', async () => {
    serverSetting({ enabled: true, nextAttempt: NEXT_ATTEMPT });
    vi.mocked(api.put).mockResolvedValue({ data: { enabled: false, nextAttempt: null } });
    renderWithClient(<AutoRepayPanel loanId={7} />);

    fireEvent.click(await screen.findByRole('switch', { name: /auto-repay/i }));

    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/loans/7/auto-repay', { enabled: false }));
    expect(screen.queryByRole('button', { name: 'Turn on auto-repay' })).not.toBeInTheDocument();
  });
});
