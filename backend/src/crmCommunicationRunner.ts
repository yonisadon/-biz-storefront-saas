import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import {
  parseCommunicationRunnerConfig,
  startCommunicationRunner,
} from './communicationRunner';

const CLEANUP_UTC_HOURS = [22, 23] as const;

/**
 * Keep the existing CRM cleanup schedule (22:00 and 23:00 UTC).
 * cleanup-expired-crm.ts retains its local-hour guard, so exactly one of
 * these two runs performs cleanup across daylight-saving changes.
 */
export function nextCrmCleanupAt(after: Date): Date {
  const midnight = Date.UTC(
    after.getUTCFullYear(),
    after.getUTCMonth(),
    after.getUTCDate(),
  );

  for (const hour of CLEANUP_UTC_HOURS) {
    const candidate = new Date(midnight + hour * 60 * 60 * 1000);
    if (candidate.getTime() > after.getTime()) return candidate;
  }

  return new Date(midnight + 24 * 60 * 60 * 1000 + CLEANUP_UTC_HOURS[0] * 60 * 60 * 1000);
}

export function startCrmCommunicationRunner(): { stop: () => void } {
  const config = parseCommunicationRunnerConfig();
  const communicationRunner = startCommunicationRunner(config);
  const cleanupScript = join(__dirname, '..', 'scripts', 'cleanup-expired-crm.js');

  let stopped = false;
  let cleanupTimer: NodeJS.Timeout | undefined;
  let cleanupProcess: ChildProcess | undefined;

  const scheduleCleanup = () => {
    if (stopped) return;

    const now = new Date();
    const nextRun = nextCrmCleanupAt(now);
    const delayMs = Math.max(1, nextRun.getTime() - now.getTime());

    console.info('CRM retention cleanup next scheduled run: ' + nextRun.toISOString() + '.');
    cleanupTimer = setTimeout(() => {
      cleanupTimer = undefined;
      if (stopped) return;

      if (cleanupProcess) {
        console.warn('CRM retention cleanup is still running; skipping this scheduled trigger.');
      } else {
        console.info('Starting the existing CRM retention cleanup task.');
        const child = spawn(process.execPath, [cleanupScript, '--apply'], {
          env: process.env,
          stdio: 'inherit',
        });
        cleanupProcess = child;

        child.once('error', (error) => {
          console.error('CRM retention cleanup process could not start:', error.message);
          if (cleanupProcess === child) cleanupProcess = undefined;
        });
        child.once('exit', (code, signal) => {
          console.info('CRM retention cleanup process finished. Exit code: ' +
            (code === null ? 'null' : code) + '; signal: ' + (signal ?? 'none') + '.');
          if (cleanupProcess === child) cleanupProcess = undefined;
        });
      }

      scheduleCleanup();
    }, delayMs);
  };

  scheduleCleanup();

  console.info('BTime combined CRM/communication runner started. Existing CRM cleanup schedule is preserved.');

  return {
    stop: () => {
      stopped = true;
      if (cleanupTimer) clearTimeout(cleanupTimer);
      communicationRunner.stop();
      if (cleanupProcess && !cleanupProcess.killed) cleanupProcess.kill('SIGTERM');
      console.info('BTime combined CRM/communication runner stopped.');
    },
  };
}

if (require.main === module) {
  try {
    const service = startCrmCommunicationRunner();
    const stop = (signal: NodeJS.Signals) => {
      service.stop();
      console.info('BTime combined runner received ' + signal + '.');
    };
    process.once('SIGTERM', () => stop('SIGTERM'));
    process.once('SIGINT', () => stop('SIGINT'));
  } catch (error) {
    console.error('BTime combined CRM/communication runner failed to start:', error);
    process.exit(1);
  }
}
