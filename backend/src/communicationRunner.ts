import pg from 'pg';
import { z } from 'zod';

const RunnerEnvironment = z.object({
  COMMUNICATION_API_URL: z.string().url().refine((value) => new URL(value).protocol === 'https:', 'COMMUNICATION_API_URL must use HTTPS'),
  COMMUNICATION_RECOVERY_TOKEN: z.string().min(32),
  APP_DATABASE_URL: z.string().url(),
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  COMMUNICATION_WORKER_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(600_000),
  COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(1_800_000),
  COMMUNICATION_RELAY_SWEEP_ENABLED: z.enum(['true', 'false']).default('false'),
  COMMUNICATION_RELAY_SWEEP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(172_800_000).default(72_000_000),
  COMMUNICATION_RUNNER_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(120_000).default(60_000),
});

export type CommunicationRunnerConfig = {
  apiUrl: string;
  token: string;
  registryDatabaseUrl: string;
  databaseSsl: boolean;
  workerIntervalMs: number;
  relayWakeupIntervalMs: number;
  relaySweepEnabled: boolean;
  relaySweepIntervalMs: number;
  requestTimeoutMs: number;
};

export function parseCommunicationRunnerConfig(
  source: NodeJS.ProcessEnv = process.env,
): CommunicationRunnerConfig {
  const parsed = RunnerEnvironment.parse(source);
  return {
    apiUrl: parsed.COMMUNICATION_API_URL.replace(/\/+$/, ''),
    token: parsed.COMMUNICATION_RECOVERY_TOKEN,
    registryDatabaseUrl: parsed.APP_DATABASE_URL,
    databaseSsl: parsed.DATABASE_SSL === 'true',
    workerIntervalMs: parsed.COMMUNICATION_WORKER_INTERVAL_MS,
    relayWakeupIntervalMs: parsed.COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS,
    relaySweepEnabled: parsed.COMMUNICATION_RELAY_SWEEP_ENABLED === 'true',
    relaySweepIntervalMs: parsed.COMMUNICATION_RELAY_SWEEP_INTERVAL_MS,
    requestTimeoutMs: parsed.COMMUNICATION_RUNNER_REQUEST_TIMEOUT_MS,
  };
}

export type CommunicationRunnerTask = 'worker' | 'relay-wakeups' | 'relay-sweep';
type Fetcher = typeof fetch;
type RunnerLogger = Pick<Console, 'info' | 'warn' | 'error'>;

type TaskRequestResult = {
  ok: boolean;
  attempts: number;
  status: number | null;
  payload?: unknown;
  error?: string;
  skipped?: boolean;
};

const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [1_000, 3_000, 7_000, 15_000];
// Allow a sleeping Railway PostgreSQL Registry time to wake before failing closed.
const REGISTRY_PREFLIGHT_RETRY_DELAYS_MS = [1_000, 3_000, 7_000, 15_000];
const TRANSIENT_REGISTRY_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
  '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006', '40001', '40P01', '55P03',
]);

export async function requestCommunicationTask(
  task: CommunicationRunnerTask,
  config: CommunicationRunnerConfig,
  dependencies: {
    fetcher?: Fetcher;
    sleep?: (ms: number) => Promise<void>;
    logger?: RunnerLogger;
  } = {},
): Promise<TaskRequestResult> {
  const fetcher = dependencies.fetcher ?? fetch;
  const sleep = dependencies.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const path = task === 'worker' ? '/internal/communication/worker'
    : task === 'relay-wakeups' ? '/internal/communication/relay-wakeups'
      : '/internal/communication/relay-sweep';
  const url = new URL(path, config.apiUrl).toString();
  let lastStatus: number | null = null;
  let lastPayload: unknown;
  let lastError = 'request_failed';

  for (let attempt = 1; attempt <= 5; attempt++) {
    dependencies.logger?.info('Communication runner ' + task + ' HTTP attempt ' + attempt + '/5.');
    try {
      const response = await fetcher(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + config.token,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(config.requestTimeoutMs),
      });
      lastStatus = response.status;
      lastPayload = await response.json().catch(() => null);
      const payloadOk = Boolean(
        lastPayload && typeof lastPayload === 'object' &&
        (lastPayload as { ok?: unknown }).ok === true,
      );
      if (response.ok && payloadOk) {
        return { ok: true, attempts: attempt, status: response.status, payload: lastPayload };
      }

      lastError = 'api_task_failed';
      dependencies.logger?.warn('Communication runner ' + task + ' received HTTP ' + response.status + ' on attempt ' + attempt + '.');
      if (!RETRYABLE_HTTP_STATUSES.has(response.status) && !response.ok) {
        return { ok: false, attempts: attempt, status: response.status, payload: lastPayload, error: lastError };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.name : 'network_error';
      lastStatus = null;
      dependencies.logger?.warn('Communication runner ' + task + ' request attempt ' + attempt + ' failed: ' + lastError + '.');
    }

    if (attempt < 5) await sleep(RETRY_DELAYS_MS[attempt - 1]);
  }

  return { ok: false, attempts: 5, status: lastStatus, payload: lastPayload, error: lastError };
}

export async function hasDueCommunicationWork(
  task: CommunicationRunnerTask,
  registry: Pick<pg.Pool, 'query'>,
  relaySweepIntervalMs = 72_000_000,
): Promise<boolean> {
  const requiredTable = task === 'worker'
    ? 'public.platform_communication_dispatch_queue'
    : task === 'relay-wakeups'
      ? 'public.platform_communication_relay_wakeups'
      : 'public.platform_communication_relay_state';
  const readiness = await registry.query(
    `SELECT to_regclass($1) IS NOT NULL AS queue_ready,
            CASE WHEN $2::text IS NULL THEN true ELSE to_regclass($2) IS NOT NULL END AS state_ready`,
    [requiredTable, task === 'worker' ? 'public.platform_communication_relay_state' : null],
  );
  if (!readiness.rows[0]?.queue_ready || !readiness.rows[0]?.state_ready) {
    throw new Error('Communication Registry queue schema is not ready.');
  }

  const sql = task === 'worker'
    ? `SELECT EXISTS (
         SELECT 1
           FROM public.platform_communication_dispatch_queue q
          WHERE (
            (
              (
                (q.status IN ('pending', 'waiting_for_capacity') AND q.available_at <= now())
                OR (q.status = 'processing' AND (q.locked_until IS NULL OR q.locked_until <= now()))
              )
              AND NOT EXISTS (
                SELECT 1
                  FROM public.platform_communication_dispatch_queue active
                 WHERE active.tenant_id = q.tenant_id
                   AND active.status = 'processing'
                   AND active.locked_until > now()
              )
            )
            OR (
              q.status = 'completed'
              AND q.provider_status IS NULL
              AND (q.locked_until IS NULL OR q.locked_until <= now())
              AND (
                (
                  q.provider_account_id IS NOT NULL
                  AND q.available_at <= now()
                  AND COALESCE(q.completed_at, q.created_at) > now() - interval '24 hours'
                )
                OR COALESCE(q.completed_at, q.created_at) <= now() - interval '24 hours'
              )
            )
            OR (
              q.status = 'completed'
              AND q.provider_status IN ('unknown', 'accepted', 'sent')
              AND q.provider_account_id IS NOT NULL
              AND q.provider_reconcile_manual_review_at IS NULL
              AND (
                (q.provider_status = 'unknown' AND q.provider_reconcile_attempt_count < 2)
                OR (q.provider_status IN ('accepted', 'sent') AND q.provider_reconcile_attempt_count < 3)
              )
              AND (q.provider_reconcile_after_at IS NULL OR q.provider_reconcile_after_at <= now())
              AND (q.locked_until IS NULL OR q.locked_until <= now())
            )
            OR (
              q.provider_inventory_reserved_units > 0
              AND q.provider_account_id IS NOT NULL
              AND q.provider_inventory_settlement_state IN ('reserved', 'settlement_pending')
              AND q.provider_status IN ('sent', 'delivered', 'failed', 'rejected')
            )
          )
       ) AS has_work`
    : task === 'relay-wakeups'
      ? `SELECT EXISTS (
           SELECT 1 FROM public.platform_communication_relay_wakeups
            WHERE available_at <= now()
              AND (locked_until IS NULL OR locked_until <= now())
         ) AS has_work`
      : `SELECT COALESCE(last_full_sweep_at <= now() - ($1::bigint * interval '1 millisecond'), true) AS has_work
           FROM public.platform_communication_relay_state WHERE id = 1`;
  const result = task === 'relay-sweep'
    ? await registry.query(sql, [Math.max(60_000, relaySweepIntervalMs)])
    : await registry.query(sql);
  return result.rows[0]?.has_work === true;
}

export function startCommunicationRunner(
  config: CommunicationRunnerConfig,
  dependencies: {
    fetcher?: Fetcher;
    sleep?: (ms: number) => Promise<void>;
    logger?: RunnerLogger;
    setIntervalFn?: typeof setInterval;
    clearIntervalFn?: typeof clearInterval;
    hasDueWork?: (task: CommunicationRunnerTask) => Promise<boolean>;
  } = {},
): {
  stop: () => void;
  trigger: (task: CommunicationRunnerTask) => Promise<TaskRequestResult | null>;
} {
  const logger = dependencies.logger ?? console;
  // The Runner performs only indexed, read-only checks in the central Registry.
  // It never opens tenant databases or reads message content/recipient data.
  const registry = dependencies.hasDueWork ? null : new pg.Pool({
    connectionString: config.registryDatabaseUrl,
    max: 1,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  });
  const checkForWork = dependencies.hasDueWork ?? ((task: CommunicationRunnerTask) => hasDueCommunicationWork(task, registry!, config.relaySweepIntervalMs));
  const inFlight: Record<CommunicationRunnerTask, boolean> = {
    worker: false,
    'relay-wakeups': false,
    'relay-sweep': false,
  };

  const trigger = async (task: CommunicationRunnerTask): Promise<TaskRequestResult | null> => {
    if (task === 'relay-sweep' && !config.relaySweepEnabled) {
      logger.info('Communication safety sweep trigger skipped because it is temporarily disabled.');
      return { ok: true, attempts: 0, status: null, skipped: true };
    }
    if (inFlight[task]) {
      logger.warn('Communication runner skipped overlapping ' + task + ' trigger.');
      return null;
    }
    inFlight[task] = true;
    try {
      let hasWork = false;
      for (let attempt = 1; attempt <= REGISTRY_PREFLIGHT_RETRY_DELAYS_MS.length + 1; attempt++) {
        try {
          hasWork = await checkForWork(task);
          break;
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code ?? '')
            : '';
          const transient = TRANSIENT_REGISTRY_ERROR_CODES.has(code);
          logger.warn(
            'Communication runner ' + task + ' Registry preflight failed on attempt ' +
            attempt + '/' + (REGISTRY_PREFLIGHT_RETRY_DELAYS_MS.length + 1) +
            ' (' + (code || 'non_transient') + ').',
          );
          if (!transient || attempt > REGISTRY_PREFLIGHT_RETRY_DELAYS_MS.length) {
            break;
          }
          await (dependencies.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(
            REGISTRY_PREFLIGHT_RETRY_DELAYS_MS[attempt - 1],
          );
        }
      }
      if (!hasWork) {
        logger.info('Communication runner skipped ' + task + ': no confirmed due work in the central Registry (or Registry preflight was unavailable).');
        return { ok: true, attempts: 0, status: null, skipped: true };
      }
      logger.info('Communication runner triggering ' + task + '.');
      const result = await requestCommunicationTask(task, config, {
        fetcher: dependencies.fetcher,
        sleep: dependencies.sleep,
        logger,
      });
      if (task === 'relay-sweep' && result.ok) {
        const sweepResult = result.payload && typeof result.payload === 'object'
          ? (result.payload as { result?: { hasMore?: unknown; sweepComplete?: unknown; skipped?: unknown } }).result
          : undefined;
        if (sweepResult?.hasMore === true) {
          logger.info('Communication safety sweep processed one batch only; remaining tenants will be picked up on the next scheduled run.');
        } else if (sweepResult?.sweepComplete === true) {
          logger.info('Communication safety sweep completed a full tenant rotation in this scheduled run.');
        } else if (sweepResult?.skipped === true) {
          logger.info('Communication safety sweep was skipped because another process holds the Registry sweep lock.');
        } else {
          logger.warn('Communication safety sweep finished this single batch; the persisted cursor and failure state determine the next scheduled run.');
        }
      }
      if (result.ok) {
        logger.info('Communication runner ' + task + ' completed after ' + result.attempts +
          ' request attempt(s): ' + JSON.stringify(result.payload));
      } else {
        logger.error('Communication runner ' + task + ' did not complete after ' + result.attempts +
          ' request attempt(s); status=' + (result.status ?? 'network') + '; error=' + result.error + '.');
      }
      return result;
    } finally {
      inFlight[task] = false;
    }
  };

  const schedule = dependencies.setIntervalFn ?? setInterval;
  const clear = dependencies.clearIntervalFn ?? clearInterval;
  const workerTimer = schedule(() => { void trigger('worker'); }, config.workerIntervalMs);
  const relayTimer = schedule(() => { void trigger('relay-wakeups'); }, config.relayWakeupIntervalMs);
  const sweepTimer = config.relaySweepEnabled
    ? schedule(() => { void trigger('relay-sweep'); }, config.relaySweepIntervalMs)
    : null;
  if (config.relaySweepEnabled) {
    logger.info('Communication safety sweep scheduled every ' + config.relaySweepIntervalMs + 'ms.');
  } else {
    logger.info('Communication safety sweep is temporarily disabled by configuration; targeted Relay Wakeups remain active.');
  }

  logger.info('BTime communication runner started. Worker interval: ' + config.workerIntervalMs +
    'ms; targeted Relay Wakeup interval: ' + config.relayWakeupIntervalMs +
    'ms; full safety sweep: ' + (config.relaySweepEnabled ? 'enabled every ' + config.relaySweepIntervalMs + 'ms' : 'temporarily disabled') +
    '. All enabled tasks perform an indexed Registry preflight and wake the API only when due work is confirmed; transient Registry connection failures receive bounded retries, then the task is deferred.');

  return {
    stop: () => {
      clear(workerTimer);
      clear(relayTimer);
      if (sweepTimer) clear(sweepTimer);
      if (registry) void registry.end().catch((error) => logger.warn('Communication runner Registry pool close failed: ' + (error instanceof Error ? error.message : 'unknown error') + '.'));
      logger.info('BTime communication runner stopped.');
    },
    trigger,
  };
}

