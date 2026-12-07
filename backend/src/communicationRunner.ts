import { z } from 'zod';

const RunnerEnvironment = z.object({
  COMMUNICATION_API_URL: z.string().url().refine((value) => new URL(value).protocol === 'https:', 'COMMUNICATION_API_URL must use HTTPS'),
  COMMUNICATION_RECOVERY_TOKEN: z.string().min(32),
  COMMUNICATION_WORKER_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(120_000),
  COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(1_800_000),
  COMMUNICATION_RUNNER_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(120_000).default(60_000),
});

export type CommunicationRunnerConfig = {
  apiUrl: string;
  token: string;
  workerIntervalMs: number;
  relayWakeupIntervalMs: number;
  requestTimeoutMs: number;
};

export function parseCommunicationRunnerConfig(
  source: NodeJS.ProcessEnv = process.env,
): CommunicationRunnerConfig {
  const parsed = RunnerEnvironment.parse(source);
  return {
    apiUrl: parsed.COMMUNICATION_API_URL.replace(/\/+$/, ''),
    token: parsed.COMMUNICATION_RECOVERY_TOKEN,
    workerIntervalMs: parsed.COMMUNICATION_WORKER_INTERVAL_MS,
    relayWakeupIntervalMs: parsed.COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS,
    requestTimeoutMs: parsed.COMMUNICATION_RUNNER_REQUEST_TIMEOUT_MS,
  };
}

export type CommunicationRunnerTask = 'worker' | 'relay-wakeups';
type Fetcher = typeof fetch;
type RunnerLogger = Pick<Console, 'info' | 'warn' | 'error'>;

type TaskRequestResult = {
  ok: boolean;
  attempts: number;
  status: number | null;
  payload?: unknown;
  error?: string;
};

const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [1_000, 3_000, 7_000, 15_000];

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
  const path = task === 'worker' ? '/internal/communication/worker' : '/internal/communication/relay-wakeups';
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

export function startCommunicationRunner(
  config: CommunicationRunnerConfig,
  dependencies: {
    fetcher?: Fetcher;
    sleep?: (ms: number) => Promise<void>;
    logger?: RunnerLogger;
    setIntervalFn?: typeof setInterval;
    clearIntervalFn?: typeof clearInterval;
  } = {},
): {
  stop: () => void;
  trigger: (task: CommunicationRunnerTask) => Promise<TaskRequestResult | null>;
} {
  const logger = dependencies.logger ?? console;
  const inFlight: Record<CommunicationRunnerTask, boolean> = {
    worker: false,
    'relay-wakeups': false,
  };

  const trigger = async (task: CommunicationRunnerTask): Promise<TaskRequestResult | null> => {
    if (inFlight[task]) {
      logger.warn('Communication runner skipped overlapping ' + task + ' trigger.');
      return null;
    }
    inFlight[task] = true;
    logger.info('Communication runner triggering ' + task + '.');
    try {
      const result = await requestCommunicationTask(task, config, {
        fetcher: dependencies.fetcher,
        sleep: dependencies.sleep,
        logger,
      });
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

  logger.info('BTime communication runner started. Worker interval: ' + config.workerIntervalMs +
    'ms; targeted Relay Wakeup interval: ' + config.relayWakeupIntervalMs +
    'ms. First triggers will run after their respective intervals.');

  return {
    stop: () => {
      clear(workerTimer);
      clear(relayTimer);
      logger.info('BTime communication runner stopped.');
    },
    trigger,
  };
}

if (require.main === module) {
  try {
    const config = parseCommunicationRunnerConfig();
    const runner = startCommunicationRunner(config);
    const stop = (signal: NodeJS.Signals) => {
      runner.stop();
      console.info('BTime communication runner received ' + signal + '.');
    };
    process.once('SIGTERM', () => stop('SIGTERM'));
    process.once('SIGINT', () => stop('SIGINT'));
  } catch (error) {
    console.error('BTime communication runner configuration/startup failed:', error);
    process.exit(1);
  }
}
