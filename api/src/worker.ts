import { config } from './config';
import { db } from './db/knex';
import { logger } from './lib/logger';
import { markOverdueLoans } from './jobs/mark-overdue-loans';
import { runAutoRepayTick } from './modules/auto-repay/auto-repay.service';
import { accrueLateFees } from './modules/loans/late-fees';

async function sweep(): Promise<void> {
  try {
    await markOverdueLoans();
  } catch (error) {
    logger.error({ err: error }, 'overdue sweep failed');
  }
  if (!config.lateFees.enabled) {
    return;
  }
  try {
    await accrueLateFees();
  } catch (error) {
    logger.error({ err: error }, 'late fee accrual failed');
  }
}

async function autoRepayTick(): Promise<void> {
  try {
    await runAutoRepayTick();
  } catch (error) {
    logger.error({ err: error }, 'auto-repay tick failed');
  }
}

async function main(): Promise<void> {
  await db.raw('SELECT 1');
  logger.info({ intervalMs: config.jobs.overdueSweepIntervalMs }, 'worker started');

  await sweep();
  const timer = setInterval(sweep, config.jobs.overdueSweepIntervalMs);

  let autoRepayTimer: NodeJS.Timeout | null = null;
  if (config.autoRepay.enabled) {
    await autoRepayTick();
    autoRepayTimer = setInterval(autoRepayTick, config.jobs.autoRepayTickIntervalMs);
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker shutting down');
    clearInterval(timer);
    if (autoRepayTimer) {
      clearInterval(autoRepayTimer);
    }
    await db.destroy();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  logger.fatal({ err: error }, 'worker failed to start');
  process.exit(1);
});
