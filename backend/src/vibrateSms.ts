export const VIBRATE_API_BASE_URL = 'https://api.vibrate.co.il/v1';
export const VIBRATE_SMS_SEND_BULK_PATH = '/sms/sendBulk';
export const VIBRATE_SMS_UNIT_CHARACTERS = 256;

export type VibrateSmsSendInput = {
  token: string;
  sender: string;
  recipient: string;
  message: string;
  idempotencyKey: string;
};

export type VibrateSmsAccepted = {
  provider: 'vibrate';
  runId: string;
  httpStatus: 202;
  providerStatus: 'accepted';
  providerBilledUnits: number;
};

export type VibrateFailureCertainty = 'not_accepted' | 'unknown';

export class VibrateApiError extends Error {
  readonly provider = 'vibrate';
  constructor(
    message: string,
    readonly httpStatus: number | null,
    readonly code: string,
    readonly hints: string | null,
    readonly certainty: VibrateFailureCertainty,
  ) {
    super(message);
    this.name = 'VibrateApiError';
  }
}

/** Vibrate bills each trimmed SMS body in units of up to 256 Unicode code points. */
export function calculateVibrateSmsUnits(message: string): number {
  const normalized = message.trim();
  if (!normalized) throw new Error('vibrate_sms_message_empty');
  return Math.max(1, Math.ceil(Array.from(normalized).length / VIBRATE_SMS_UNIT_CHARACTERS));
}

function requireText(value: string, code: string, maxLength: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) throw new Error(code);
  return normalized;
}

/**
 * Send one personalized message through Vibrate's idempotent bulk endpoint.
 * The caller must persist the same idempotency key before attempting a retry.
 */
export async function sendVibrateSms(
  input: VibrateSmsSendInput,
  dependencies: { fetcher?: typeof fetch } = {},
): Promise<VibrateSmsAccepted> {
  const token = requireText(input.token, 'vibrate_api_token_missing', 4096);
  const sender = requireText(input.sender, 'vibrate_sms_sender_missing', 120);
  const recipient = requireText(input.recipient, 'vibrate_sms_recipient_missing', 64);
  const message = requireText(input.message, 'vibrate_sms_message_empty', Number.MAX_SAFE_INTEGER);
  const idempotencyKey = requireText(input.idempotencyKey, 'vibrate_sms_idempotency_key_invalid', 255);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    throw new Error('vibrate_sms_idempotency_key_invalid');
  }

  const fetcher = dependencies.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(VIBRATE_API_BASE_URL + VIBRATE_SMS_SEND_BULK_PATH, {
      method: 'POST',
      headers: {
        Authorization: token,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        sender,
        messages: [{ recipient, message }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new VibrateApiError(
      error instanceof Error ? error.message.slice(0, 300) : 'Vibrate request outcome is unknown',
      null,
      'VIBRATE_NETWORK_OUTCOME_UNKNOWN',
      null,
      'unknown',
    );
  }

  const payload = await response.json().catch(() => null) as {
    success?: unknown;
    data?: { runId?: unknown };
    code?: unknown;
    hints?: unknown;
    message?: unknown;
  } | null;

  if (response.status !== 202 || !response.ok || payload?.success !== true) {
    const code = typeof payload?.code === 'string' ? payload.code.slice(0, 128) : 'VIBRATE_UNEXPECTED_RESPONSE';
    const hints = typeof payload?.hints === 'string' ? payload.hints.slice(0, 500) : null;
    const messageText = typeof payload?.message === 'string' ? payload.message.slice(0, 300) : 'Vibrate did not confirm acceptance';
    // Vibrate documents 400 validation/credit/sender errors and 403 account
    // errors as rejected before queueing. All other outcomes remain ambiguous.
    const certainty: VibrateFailureCertainty =
      response.status === 400 || response.status === 403 ? 'not_accepted' : 'unknown';
    throw new VibrateApiError(messageText, response.status, code, hints, certainty);
  }

  const runId = typeof payload.data?.runId === 'string' ? payload.data.runId.trim() : '';
  if (!runId || runId.length > 255) {
    throw new VibrateApiError(
      'Vibrate accepted the request but returned no usable runId',
      response.status,
      'VIBRATE_ACCEPTED_WITHOUT_RUN_ID',
      null,
      'unknown',
    );
  }

  return {
    provider: 'vibrate',
    runId,
    httpStatus: 202,
    providerStatus: 'accepted',
    providerBilledUnits: calculateVibrateSmsUnits(message),
  };
}


export type VibrateSmsBalance = { smsAmount: number };

export type VibrateSmsRunStatus = {
  runId: string;
  allDelivered: boolean;
  summary: { total: number; delivered: number; pending: number };
  deliveryTimes?: Array<{ messageId: string; status: string; deliveredAt?: string }>;
  nonDeliveredMessages?: Array<{ messageId: string; status: string; lastUpdated?: string }>;
};

async function vibrateGet<T>(
  path: string,
  tokenValue: string,
  dependencies: { fetcher?: typeof fetch } = {},
): Promise<T> {
  const token = requireText(tokenValue, 'vibrate_api_token_missing', 4096);
  const fetcher = dependencies.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(VIBRATE_API_BASE_URL + path, {
      method: 'GET',
      headers: { Authorization: token, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new VibrateApiError(
      error instanceof Error ? error.message.slice(0, 300) : 'Vibrate query failed',
      null, 'VIBRATE_QUERY_NETWORK_ERROR', null, 'unknown',
    );
  }
  const payload = await response.json().catch(() => null) as {
    success?: unknown; data?: unknown; code?: unknown; hints?: unknown; message?: unknown;
  } | null;
  if (!response.ok || payload?.success !== true || !payload.data || typeof payload.data !== 'object') {
    throw new VibrateApiError(
      typeof payload?.message === 'string' ? payload.message.slice(0, 300) : 'Vibrate query was not successful',
      response.status,
      typeof payload?.code === 'string' ? payload.code.slice(0, 128) : 'VIBRATE_QUERY_FAILED',
      typeof payload?.hints === 'string' ? payload.hints.slice(0, 500) : null,
      'unknown',
    );
  }
  return payload.data as T;
}

/** Reads the current SMS balance for exactly the account represented by this token. */
export async function getVibrateSmsBalance(
  token: string,
  dependencies: { fetcher?: typeof fetch } = {},
): Promise<VibrateSmsBalance> {
  const data = await vibrateGet<{ smsAmount?: unknown }>('/user/info', token, dependencies);
  const rawBalance = data.smsAmount;
  const validBalanceType = typeof rawBalance === 'number' ||
    (typeof rawBalance === 'string' && /^\d+$/.test(rawBalance));
  const smsAmount = validBalanceType ? Number(rawBalance) : Number.NaN;
  if (!Number.isSafeInteger(smsAmount) || smsAmount < 0) {
    throw new VibrateApiError('Vibrate returned an invalid SMS balance', 200,
      'VIBRATE_BALANCE_RESPONSE_INVALID', null, 'unknown');
  }
  return { smsAmount };
}

/** Reads the status of a previously accepted send; this endpoint never sends a message. */
export async function getVibrateSmsRunStatus(
  token: string,
  runId: string,
  dependencies: { fetcher?: typeof fetch } = {},
): Promise<VibrateSmsRunStatus> {
  const safeRunId = requireText(runId, 'vibrate_run_id_missing', 255);
  return vibrateGet<VibrateSmsRunStatus>(
    '/sms/run/' + encodeURIComponent(safeRunId) + '/delivery-status',
    token,
    dependencies,
  );
}

export type VibrateSmsMessageHistoryEntry = {
  state?: string;
  occurredAt?: string;
  error?: { code?: string | null; message?: string };
  errorCodes?: string[] | string;
};

export type VibrateSmsMessage = {
  id: string;
  runId?: string;
  status?: string;
  statusHistory?: VibrateSmsMessageHistoryEntry[];
};

/** Reads the provider message log for one run, including failure error codes. */
export async function getVibrateSmsMessages(
  token: string,
  runId: string,
  dependencies: { fetcher?: typeof fetch } = {},
): Promise<VibrateSmsMessage[]> {
  const safeRunId = requireText(runId, 'vibrate_run_id_missing', 255);
  const data = await vibrateGet<{ messages?: unknown }>(
    '/sms/messages?runId=' + encodeURIComponent(safeRunId) + '&page=1&limit=10',
    token,
    dependencies,
  );
  if (!Array.isArray(data.messages)) {
    throw new VibrateApiError('Vibrate returned an invalid message list', 200,
      'VIBRATE_MESSAGES_RESPONSE_INVALID', null, 'unknown');
  }
  return data.messages.filter((item): item is VibrateSmsMessage =>
    Boolean(item && typeof item === 'object' &&
      typeof (item as { id?: unknown }).id === 'string' &&
      (item as { id: string }).id.trim()),
  );
}

/** Return the error code attached to the latest failed status-history entry, if present. */
export function getVibrateSmsFailureCode(message: VibrateSmsMessage | null | undefined): string | null {
  const failed = [...(message?.statusHistory ?? [])].reverse().find((entry) => entry.state === 'failed');
  if (!failed) return null;
  const direct = failed.error?.code?.trim();
  if (direct) return direct.toUpperCase();
  const codes = Array.isArray(failed.errorCodes)
    ? failed.errorCodes
    : typeof failed.errorCodes === 'string' ? [failed.errorCodes] : [];
  return codes.find((code) => typeof code === 'string' && code.trim())?.trim().toUpperCase() ?? null;
}

export function isRefundableVibrateSmsFailureCode(code: string | null | undefined): boolean {
  const normalized = code?.trim().toUpperCase() ?? '';
  return normalized.startsWith('SMPP_') ||
    normalized === 'SMS_CANCELLED' ||
    normalized === 'SMS_GATEWAY_ERROR';
}
