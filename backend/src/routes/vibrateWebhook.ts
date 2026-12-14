import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';

export type VibrateSmsWebhookStatus = 'sent' | 'delivered' | 'failed';

export type VibrateSmsWebhookEvent = {
  apiVersion: 'v1';
  event: 'sms.status';
  messageId: string;
  runId: string | null;
  status: 'queued' | 'in_progress' | VibrateSmsWebhookStatus;
  final: boolean;
  error: { message?: string; code?: string | null } | null;
  sentAt?: string | null;
  occurredAt: string;
};

export type VibrateWebhookCommunication = {
  tenantId: string;
  communicationId: string;
};

type VibrateWebhookDependencies = {
  secret?: string;
  now?: () => number;
  findCommunication: (runId: string) => Promise<VibrateWebhookCommunication | null>;
  recordRefund?: (input: { tenantId: string; communicationId: string; providerMessageId: string; eventId: string; responseAt: Date }) => Promise<boolean>;
  recordEvent: (input: {
    tenantId: string;
    communicationId: string;
    providerName: 'vibrate';
    providerMessageId: string;
    providerRunId: string;
    providerStatus: VibrateSmsWebhookStatus;
    responseCode: string | null;
    responseAt: Date;
    source: 'webhook';
    eventId: string;
    metadata: Record<string, string | number | boolean | null>;
  }) => Promise<boolean>;
};

export function isRefundableVibrateSmsFailureCode(code: string | null | undefined): boolean {
  const normalized = code?.trim().toUpperCase() ?? '';
  return normalized.startsWith('SMPP_') ||
    normalized === 'SMS_CANCELLED' ||
    normalized === 'SMS_GATEWAY_ERROR';
}

export function vibrateWebhookSignature(secret: string, timestamp: string, rawBody: Buffer | string): string {
  return 'sha256=' + createHmac('sha256', secret)
    .update(timestamp + '.')
    .update(rawBody)
    .digest('hex');
}

export function isValidVibrateWebhookSignature(input: {
  secret?: string;
  timestamp: string;
  signature: string;
  rawBody: Buffer;
  nowMs?: number;
}): boolean {
  if (!input.secret || !/^\d{10}$/.test(input.timestamp) || !/^sha256=[0-9a-f]{64}$/i.test(input.signature)) return false;
  const timestampSeconds = Number(input.timestamp);
  const nowSeconds = (input.nowMs ?? Date.now()) / 1000;
  if (!Number.isFinite(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > 300) return false;
  const expected = Buffer.from(vibrateWebhookSignature(input.secret, input.timestamp, input.rawBody));
  const supplied = Buffer.from(input.signature.toLowerCase());
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function createVibrateWebhookRoutes(
  dependencies: VibrateWebhookDependencies,
): FastifyPluginAsync {
  return async (app) => {
    // This parser is scoped to the Vibrate webhook plugin. Keeping the raw bytes
    // is required because HMAC verification must happen before JSON parsing.
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });

    app.post('/sms-status', async (request, reply) => {
      if (!dependencies.secret) return reply.code(503).send({ error: 'webhook_not_configured' });
      const rawBody = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.from(String(request.body ?? ''), 'utf8');
      const timestamp = String(request.headers['x-vibrate-timestamp'] ?? '');
      const signature = String(request.headers['x-vibrate-signature'] ?? '');
      if (!isValidVibrateWebhookSignature({
        secret: dependencies.secret,
        timestamp,
        signature,
        rawBody,
        nowMs: dependencies.now?.(),
      })) {
        return reply.code(401).send({ error: 'invalid_signature' });
      }

      let event: VibrateSmsWebhookEvent;
      try {
        event = JSON.parse(rawBody.toString('utf8')) as VibrateSmsWebhookEvent;
      } catch {
        return reply.code(400).send({ error: 'invalid_json' });
      }

      const headerEvent = String(request.headers['x-vibrate-event'] ?? '');
      const headerMessageId = String(request.headers['x-vibrate-message-id'] ?? '');
      if (event.apiVersion !== 'v1' || event.event !== 'sms.status' ||
          headerEvent !== event.event || !event.messageId || event.messageId.length > 255 ||
          headerMessageId !== event.messageId) {
        return reply.code(400).send({ error: 'invalid_event' });
      }

      // Vibrate's dashboard test event is signed but is not attached to a real run.
      if (event.messageId.startsWith('test_')) return { received: true, test: true, updated: 0 };

      if (!event.runId || event.runId.length > 255 ||
          (event.status !== 'sent' && event.status !== 'delivered' && event.status !== 'failed')) {
        return { received: true, updated: 0 };
      }
      const providerStatus: VibrateSmsWebhookStatus = event.status;
      const occurredAt = new Date(event.occurredAt);
      if (Number.isNaN(occurredAt.getTime())) return reply.code(400).send({ error: 'invalid_event_time' });

      const communication = await dependencies.findCommunication(event.runId);
      if (!communication) {
        // A delivery receipt can race the central mirror of the initial 202.
        // A 503 asks Vibrate to retry while preserving a recovery path.
        request.log.warn({ runId: event.runId, messageId: event.messageId }, 'Vibrate webhook run id has not been mirrored yet.');
        return reply.code(503).send({ error: 'communication_not_found' });
      }

      const errorCode = typeof event.error?.code === 'string' ? event.error.code.slice(0, 128) : null;
      const saved = await dependencies.recordEvent({
        tenantId: communication.tenantId,
        communicationId: communication.communicationId,
        providerName: 'vibrate',
        providerMessageId: event.messageId,
        providerRunId: event.runId,
        providerStatus,
        responseCode: errorCode,
        responseAt: occurredAt,
        source: 'webhook',
        eventId: 'vibrate:' + createHash('sha256').update(event.messageId + ':' + event.status).digest('hex'),
        metadata: {
          provider_status: event.status,
          ...(errorCode ? { provider_error_code: errorCode } : {}),
        },
      });
      if (!saved) return reply.code(503).send({ error: 'communication_update_failed' });
      if (event.status === 'failed' && isRefundableVibrateSmsFailureCode(errorCode) && dependencies.recordRefund) {
        await dependencies.recordRefund({
          tenantId: communication.tenantId,
          communicationId: communication.communicationId,
          providerMessageId: event.messageId,
          eventId: 'vibrate:' + createHash('sha256').update(event.messageId + ':' + event.status).digest('hex'),
          responseAt: occurredAt,
        });
      }
      return { received: true, updated: 1 };
    });
  };
}

export const vibrateWebhookRoutes = createVibrateWebhookRoutes({
  secret: process.env.VIBRATE_WEBHOOK_SECRET,
  findCommunication: async (runId) => {
    const { queryRegistryWithRetry } = await import('../db');
    const result = await queryRegistryWithRetry(
      `SELECT tenant_id, communication_id
         FROM public.platform_communication_dispatch_queue
        WHERE provider_name = 'vibrate' AND provider_run_id = $1 AND channel = 'sms'
        ORDER BY created_at DESC
        LIMIT 2`,
      [runId],
    );
    if (result.rowCount !== 1) return null;
    return {
      tenantId: String(result.rows[0].tenant_id),
      communicationId: String(result.rows[0].communication_id),
    };
  },
  recordEvent: async (input) => {
    const { recordCommunicationProviderResponse } = await import('../communicationOutbox');
    return recordCommunicationProviderResponse(input);
  },
  recordRefund: async (input) => {
    const { recordCommunicationProviderRefund } = await import('../communicationOutbox');
    return recordCommunicationProviderRefund(input);
  },
});
