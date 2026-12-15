import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../../config';
import { UnauthorizedError } from '../../lib/errors';
import { input, validate } from '../../middleware/validate';
import { fundingWebhookSchema } from './funding.schemas';
import { processFundingEvent } from './funding.service';

export const webhookRouter = Router();

function verifyProviderSignature(req: Request, _res: Response, next: NextFunction): void {
  const secret = config.webhooks.providerSecret;
  const received = Buffer.from(req.header('x-provider-signature') ?? '');
  const expected = Buffer.from(`sha512=${createHmac('sha512', secret).update(req.rawBody ?? '').digest('hex')}`);
  if (!secret || received.length !== expected.length || !timingSafeEqual(received, expected)) {
    next(new UnauthorizedError('Invalid webhook signature'));
    return;
  }
  next();
}

webhookRouter.post(
  '/funding',
  verifyProviderSignature,
  validate('body', fundingWebhookSchema),
  async (req, res) => {
    const outcome = await processFundingEvent(input(req, 'body', fundingWebhookSchema));
    res.status(200).json({ received: true, outcome });
  },
);
