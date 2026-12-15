import axios, { isAxiosError } from 'axios';
import { config } from '../../config';
import { logger } from '../../lib/logger';
import { clock } from '../../lib/clock';
import { ServiceUnavailableError } from '../../lib/errors';

export interface KarmaResult {
  identity: string;
  blacklisted: boolean;
  reason: string | null;
  checkedAt: string;
}

interface KarmaResponse {
  status: string;
  message: string;
  data: { karma_identity: string; reason: string | null } | null;
}

const REQUEST_TIMEOUT_MS = 3_000;
// A Karma result older than one hour must not be used for a lending decision.
const MAX_AGE_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 10_000;

const http = axios.create({
  baseURL: config.adjutor.baseUrl,
  timeout: REQUEST_TIMEOUT_MS,
  headers: { Authorization: `Bearer ${config.adjutor.apiKey}`, Accept: 'application/json' },
});

const lookups = new Map<string, KarmaResult>();

function remember(identity: string, result: KarmaResult): void {
  if (lookups.size >= MAX_CACHE_ENTRIES) {
    const oldest = lookups.keys().next().value;
    if (oldest !== undefined) {
      lookups.delete(oldest);
    }
  }
  lookups.set(identity, result);
}

export async function checkKarma(identity: string): Promise<KarmaResult> {
  const cached = lookups.get(identity);
  if (cached && clock.now().getTime() - new Date(cached.checkedAt).getTime() < MAX_AGE_MS) {
    return cached;
  }

  let result: KarmaResult;
  try {
    const { data } = await http.get<KarmaResponse>(`/verification/karma/${encodeURIComponent(identity)}`);
    result = {
      identity,
      blacklisted: Boolean(data.data),
      reason: data.data?.reason ?? null,
      checkedAt: clock.now().toISOString(),
    };
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) {
      result = { identity, blacklisted: false, reason: null, checkedAt: clock.now().toISOString() };
    } else {
      logger.error({ err: error, identity }, 'karma lookup failed');
      throw new ServiceUnavailableError('KARMA_UNAVAILABLE', 'We cannot verify your identity right now. Try again shortly.');
    }
  }

  remember(identity, result);
  return result;
}
