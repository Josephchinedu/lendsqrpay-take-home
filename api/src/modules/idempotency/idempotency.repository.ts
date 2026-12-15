import { createHash } from 'node:crypto';
import { db, type Executor } from '../../db/knex';
import { AppError, ConflictError } from '../../lib/errors';

export const PROCESSING = 0;
const LEASE_MS = 2 * 60_000;

export interface StoredResponse {
  status: number;
  body: unknown;
}

export type KeyClaim = { id: number } | ({ replay: true } & StoredResponse);

export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ER_DUP_ENTRY';
}

function parseBody(body: unknown): unknown {
  return typeof body === 'string' ? JSON.parse(body) : body;
}

/**
 * Reserves an Idempotency-Key before any money moves. The insert is committed on its own,
 * so a repeat that arrives while the first request runs sees PROCESSING and gets a 409.
 * A claim left behind by a crash is reclaimed after LEASE_MS: money only moves in the same
 * transaction that completes the claim, so an unfinished claim means nothing was debited.
 */
export async function claimIdempotencyKey(userId: number, key: string, requestHash: string): Promise<KeyClaim> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const [id] = await db('idempotency_keys').insert({
        user_id: userId,
        idempotency_key: key,
        request_hash: requestHash,
        response_status: PROCESSING,
        response_body: '{}',
      });
      return { id: Number(id) };
    } catch (error) {
      if (!isDuplicateKey(error)) {
        throw error;
      }
    }

    const row = await db('idempotency_keys')
      .where({ user_id: userId, idempotency_key: key })
      .first<{ id: number; request_hash: string; response_status: number; response_body: unknown; created_at: Date }>(
        'id',
        'request_hash',
        'response_status',
        'response_body',
        'created_at',
      );
    if (!row) {
      continue;
    }
    if (row.request_hash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
    }
    if (row.response_status !== PROCESSING) {
      return { replay: true, status: row.response_status, body: parseBody(row.response_body) };
    }
    if (Date.now() - new Date(row.created_at).getTime() < LEASE_MS) {
      throw new ConflictError('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
    }
    await db('idempotency_keys').where({ id: row.id, response_status: PROCESSING }).delete();
  }
  throw new ConflictError('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
}

/** Called inside the money transaction. Fails if the claim was reclaimed, which rolls the transfer back. */
export async function completeIdempotencyKey(conn: Executor, id: number, response: StoredResponse): Promise<void> {
  const updated = await conn('idempotency_keys')
    .where({ id, response_status: PROCESSING })
    .update({ response_status: response.status, response_body: JSON.stringify(response.body) });
  if (updated !== 1) {
    throw new ConflictError('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'This Idempotency-Key lease expired while processing');
  }
}

/** Stores a 4xx outcome so a retry gets the same answer, as the contract requires. */
export async function storeFailedResponse(id: number, response: StoredResponse): Promise<void> {
  await db('idempotency_keys')
    .where({ id, response_status: PROCESSING })
    .update({ response_status: response.status, response_body: JSON.stringify(response.body) });
}

/** Removes a claim after a 5xx so the client can retry. 5xx responses are not stored. */
export async function releaseIdempotencyKey(id: number): Promise<void> {
  await db('idempotency_keys').where({ id, response_status: PROCESSING }).delete();
}
