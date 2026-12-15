import { db } from '../db/knex';
import { logger } from '../lib/logger';
import { runAutoRepayTick } from '../modules/auto-repay/auto-repay.service';
import { accrueLateFees } from '../modules/loans/late-fees';
import { confirmOldApiStopped } from '../modules/rollout/rollout.service';
import { clock } from '../lib/clock';
import { markOverdueLoans } from './mark-overdue-loans';

const jobs: Record<string, () => Promise<unknown>> = {
  'mark-overdue': markOverdueLoans,
  'accrue-late-fees': accrueLateFees,
  'auto-repay-tick': () => runAutoRepayTick(),
  'confirm-old-api-stopped': () => confirmOldApiStopped(clock.now()),
};

async function main(): Promise<void> {
  const name = process.argv[2];
  const job = name ? jobs[name] : undefined;
  if (!job) {
    throw new Error(`Unknown job "${name ?? ''}". Available: ${Object.keys(jobs).join(', ')}`);
  }
  const result = await job();
  logger.info({ job: name, result }, 'job finished');
}

main()
  .catch((error) => {
    logger.error({ err: error }, 'job failed');
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
