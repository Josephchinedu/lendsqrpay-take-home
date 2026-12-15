import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AutoRepayTimeline } from '@/components/organisms/auto-repay-timeline';
import { attemptsRefetchInterval } from '@/hooks/use-auto-repay';
import { ApiError, api } from '@/lib/api-client';
import type { AutoRepayAttempt } from '@/lib/types';

vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  api: { get: vi.fn(), put: vi.fn() },
}));

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const attempt = (overrides: Partial<AutoRepayAttempt>): AutoRepayAttempt => ({
  id: 1,
  scheduledAt: '2026-01-10T07:00:00Z',
  amountAttempted: 5500,
  amountCollected: 5500,
  result: 'collected',
  reason: null,
  ...overrides,
});

describe('AutoRepayTimeline', () => {
  beforeEach(() => vi.mocked(api.get).mockReset());

  it('shows a loading state while attempts load', () => {
    // Settles after the assertion, so the test can finish without a pending request.
    vi.mocked(api.get).mockReturnValue(new Promise((resolve) => setTimeout(() => resolve({ data: [] }), 200)));
    renderWithClient(<AutoRepayTimeline loanId={7} />);
    expect(screen.getByText('Loading attempts')).toBeInTheDocument();
  });

  it('says so when no attempt has run yet', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [] });
    renderWithClient(<AutoRepayTimeline loanId={7} />);
    expect(await screen.findByText('No attempts yet')).toBeInTheDocument();
  });

  it('lists attempts newest first with a plain result label', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: [
        attempt({ id: 2, scheduledAt: '2026-01-10T13:00:00Z', result: 'partial', amountCollected: 2000 }),
        attempt({ id: 1, scheduledAt: '2026-01-10T07:00:00Z', result: 'collected' }),
      ],
    });
    renderWithClient(<AutoRepayTimeline loanId={7} />);

    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Partial');
    expect(items[1]).toHaveTextContent('Collected');
  });

  it('marks an attempt that is still running as in progress', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [attempt({ result: 'running', amountCollected: 0 })] });
    renderWithClient(<AutoRepayTimeline loanId={7} />);
    expect(await screen.findByText('In progress')).toBeInTheDocument();
  });

  it('offers a retry when the attempts cannot be loaded', async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'Boom'))
      .mockResolvedValueOnce({ data: [] });
    renderWithClient(<AutoRepayTimeline loanId={7} />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('No attempts yet')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe('attemptsRefetchInterval', () => {
  it('polls every five seconds only while an attempt is running', () => {
    expect(attemptsRefetchInterval([attempt({ result: 'running' })])).toBe(5_000);
    expect(attemptsRefetchInterval([attempt({ result: 'collected' })])).toBe(false);
    expect(attemptsRefetchInterval(undefined)).toBe(false);
  });
});
