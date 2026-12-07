import {
  startCommunicationRelayWakeupScheduler,
  startCommunicationWorkerScheduler,
} from './communicationQueue';
import { closeTenantPools, pool } from './db';

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals, timers: NodeJS.Timeout[]) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info('Communication background runner shutting down after ' + signal + '.');
  for (const timer of timers) clearInterval(timer);

  try {
    await closeTenantPools();
    await pool.end();
    console.info('Communication background runner stopped cleanly.');
  } catch (error) {
    console.error('Communication background runner shutdown failed:', error);
    process.exitCode = 1;
  }
}

function start() {
  console.info('Starting the dedicated BTime communication background runner.');
  const wakeupTimer = startCommunicationRelayWakeupScheduler();
  const workerTimer = startCommunicationWorkerScheduler();

  // The shared scheduler helpers unref their timers for API use. This process
  // has no HTTP listener, so explicitly keep these same timers referenced.
  wakeupTimer.ref();
  workerTimer.ref();

  const timers = [wakeupTimer, workerTimer];
  process.once('SIGTERM', () => { void shutdown('SIGTERM', timers); });
  process.once('SIGINT', () => { void shutdown('SIGINT', timers); });
}

start();
