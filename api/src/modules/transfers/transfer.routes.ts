import { Router } from 'express';
import { AppError, ValidationError } from '../../lib/errors';
import { requireUser } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { input, validate } from '../../middleware/validate';
import {
  claimIdempotencyKey,
  hashRequest,
  releaseIdempotencyKey,
  storeFailedResponse,
} from '../idempotency/idempotency.repository';
import { createTransferSchema, idempotencyKeySchema } from './transfer.schemas';
import { createTransfer } from './transfer.service';

export const transferRouter = Router();

transferRouter.post(
  '/',
  rateLimit({ name: 'transfers', limit: 30, windowSeconds: 60, key: (req) => String(req.user?.id) }),
  validate('body', createTransferSchema),
  async (req, res) => {
    const user = requireUser(req);
    const parsedKey = idempotencyKeySchema.safeParse(req.header('idempotency-key'));
    if (!parsedKey.success) {
      throw new ValidationError([{ path: 'Idempotency-Key', message: 'A valid Idempotency-Key header is required' }]);
    }
    const body = input(req, 'body', createTransferSchema);

    const claim = await claimIdempotencyKey(user.id, parsedKey.data, hashRequest(body));
    if ('replay' in claim) {
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(claim.status).json(claim.body);
      return;
    }

    try {
      const receipt = await createTransfer(user, body, claim.id);
      res.status(201).json({ data: receipt });
    } catch (error) {
      if (error instanceof AppError && error.status < 500) {
        await storeFailedResponse(claim.id, {
          status: error.status,
          body: { error: { code: error.code, message: error.message, details: error.details } },
        });
      } else {
        await releaseIdempotencyKey(claim.id);
      }
      throw error;
    }
  },
);
