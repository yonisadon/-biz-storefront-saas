import { closeTenantPools, pool } from '../src/db';
import { runCommunicationRelay } from '../src/communicationQueue';

async function main(): Promise<void> {
  try {
    const result = await runCommunicationRelay();
    console.info('Communication relay result:', result);
    if (result.failures > 0) process.exitCode = 1;
  } finally {
    await closeTenantPools();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Communication relay terminated:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
