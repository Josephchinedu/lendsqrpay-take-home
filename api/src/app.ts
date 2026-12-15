import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { config } from './config';
import { logger } from './lib/logger';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requestContext } from './middleware/request-context';
import { authRouter } from './modules/auth/auth.routes';
import { autoRepayRouter } from './modules/auto-repay/auto-repay.routes';
import { healthRouter } from './modules/health/health.routes';
import { loanRouter } from './modules/loans/loan.routes';
import { notificationRouter } from './modules/notifications/notification.routes';
import { walletRouter } from './modules/wallets/wallet.routes';
import { webhookRouter } from './modules/webhooks/webhook.routes';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('query parser', 'simple');

  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins, credentials: true }));
  app.use(compression());
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.use('/health', healthRouter);
  app.use('/auth', authRouter);
  app.use('/wallet', walletRouter);
  app.use('/loans', loanRouter);
  app.use('/loans', autoRepayRouter);
  app.use('/notifications', notificationRouter);
  app.use('/webhooks', webhookRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
