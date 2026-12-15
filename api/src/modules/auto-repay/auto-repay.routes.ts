import { Router } from 'express';
import { config } from '../../config';
import { NotFoundError } from '../../lib/errors';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { input, validate } from '../../middleware/validate';
import { loanIdParamsSchema } from '../loans/loan.schemas';
import { autoRepaySchema } from './auto-repay.schemas';
import * as autoRepayService from './auto-repay.service';

export const autoRepayRouter = Router();

function requireEnabled(): void {
  if (!config.autoRepay.enabled) {
    throw new NotFoundError('Auto-repay');
  }
}

autoRepayRouter.put(
  '/:id/auto-repay',
  authenticate,
  validate('params', loanIdParamsSchema),
  validate('body', autoRepaySchema),
  async (req, res) => {
    requireEnabled();
    const { id } = input(req, 'params', loanIdParamsSchema);
    const { enabled } = input(req, 'body', autoRepaySchema);
    res.json({ data: await autoRepayService.setAutoRepay(requireUser(req), id, enabled) });
  },
);

autoRepayRouter.get('/:id/auto-repay', authenticate, validate('params', loanIdParamsSchema), async (req, res) => {
  requireEnabled();
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await autoRepayService.getAutoRepay(requireUser(req), id) });
});

autoRepayRouter.get('/:id/auto-repay/attempts', authenticate, validate('params', loanIdParamsSchema), async (req, res) => {
  requireEnabled();
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await autoRepayService.listAttempts(requireUser(req), id) });
});
