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

function readErrorField(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object') return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' && field.trim() ? field.trim().slice(0, 500) : null;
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
  const message = requireText(input.message, 'vibrate_sms_message_empty', 10000);
  const idempotencyKey = requireText(input.idempotencyKey, 'vibrate_sms_idempotency_key_invalid', 255);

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
