import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { env } from './config';
import { resolvePushNotification } from './pushLocalization';
import { queryRegistryWithRetry, withTenant } from './db';
import {
  derivePushCapabilityToken, decryptPushSecret, encryptPushSecret, hashPushCapability,
  isSupportedPushEndpoint, PushDeliveryError, sendWebPush, type BrowserPushSubscription,
} from './pushCrypto';

export type PushTargetType = 'appointment' | 'waitlist';
export type PushAudience = 'seller' | 'customer';
export type PushEventType =
  | 'seller.appointment_created'
  | 'seller.waitlist_created'
  | 'seller.appointment_cancelled_by_customer'
  | 'customer.waitlist_scheduled'
  | 'customer.appointment_updated'
  | 'customer.appointment_cancelled';

const CAPABILITY_TTL_DAYS = 7;
const MAX_DELIVERIES = 10;
// One initial delivery attempt plus exactly one automatic retry.
const MAX_ATTEMPTS = 2;

function runtimeConfigured(): boolean {
  return Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY &&
    env.WEB_PUSH_VAPID_SUBJECT && env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY && env.PUSH_CAPABILITY_HMAC_KEY);
}

export async function issuePushCapability(
  db: pg.PoolClient, tenantId: string, targetType: PushTargetType, targetId: string,
): Promise<string | null> {
  const signingKey = env.PUSH_CAPABILITY_HMAC_KEY;
  if (!signingKey) return null;

  const existing = (await db.query(
    "SELECT id, token_hash, expires_at, linked_at, revoked_at FROM public.push_target_link_capabilities " +
    "WHERE tenant_id = $1 AND target_type = $2 AND target_id = $3 FOR UPDATE",
    [tenantId, targetType, targetId],
  )).rows[0];

  if (existing?.linked_at || existing?.revoked_at) return null;
  if (existing) {
    const expiresAt = new Date(existing.expires_at as string | Date);
    if (expiresAt.getTime() > Date.now()) {
      const token = derivePushCapabilityToken(tenantId, targetType, targetId, existing.id, expiresAt, signingKey);
      const expectedHash = hashPushCapability(token);
      if (!expectedHash.equals(existing.token_hash as Buffer)) {
        throw new Error('Push capability signing key does not match the stored capability hash.');
      }
      return token;
    }
    const nextExpiry = new Date(Date.now() + CAPABILITY_TTL_DAYS * 24 * 60 * 60 * 1000);
    const token = derivePushCapabilityToken(tenantId, targetType, targetId, existing.id, nextExpiry, signingKey);
    await db.query(
      "UPDATE public.push_target_link_capabilities SET token_hash = $1, expires_at = $2, created_at = now() " +
      "WHERE id = $3 AND linked_at IS NULL AND revoked_at IS NULL",
      [hashPushCapability(token), nextExpiry, existing.id],
    );
    return token;
  }

  const id = randomUUID();
  const expiresAt = new Date(Date.now() + CAPABILITY_TTL_DAYS * 24 * 60 * 60 * 1000);
  const token = derivePushCapabilityToken(tenantId, targetType, targetId, id, expiresAt, signingKey);
  const saved = await db.query(
    "INSERT INTO public.push_target_link_capabilities (id, tenant_id, target_type, target_id, token_hash, expires_at) " +
    "VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, target_type, target_id) DO NOTHING RETURNING id",
    [id, tenantId, targetType, targetId, hashPushCapability(token), expiresAt],
  );
  if (saved.rows[0]) return token;

  // A concurrent idempotent request may have inserted the capability first.
  const raced = (await db.query(
    "SELECT id, token_hash, expires_at, linked_at, revoked_at FROM public.push_target_link_capabilities " +
    "WHERE tenant_id = $1 AND target_type = $2 AND target_id = $3 FOR UPDATE",
    [tenantId, targetType, targetId],
  )).rows[0];
  if (!raced || raced.linked_at || raced.revoked_at) return null;
  const racedExpiry = new Date(raced.expires_at as string | Date);
  if (racedExpiry.getTime() <= Date.now()) return null;
  const racedToken = derivePushCapabilityToken(tenantId, targetType, targetId, raced.id, racedExpiry, signingKey);
  if (!hashPushCapability(racedToken).equals(raced.token_hash as Buffer)) {
    throw new Error('Push capability signing key does not match the stored capability hash.');
  }
  return racedToken;
}

export async function enqueuePushEvent(
  db: pg.PoolClient, tenantId: string,
  event: {
    audience: PushAudience; eventType: PushEventType; targetType: PushTargetType; targetId: string;
    payload: { title: string; body: string; url: string };
  },
): Promise<string> {
  const result = await db.query(
    "INSERT INTO public.push_outbox (tenant_id, audience, event_type, target_type, target_id, payload) " +
    "VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id",
    [tenantId, event.audience, event.eventType, event.targetType, event.targetId, JSON.stringify(event.payload)],
  );
  return result.rows[0].id as string;
}

type Delivery = {
  id: string; subscription_id: string; endpoint_ciphertext: string;
  p256dh_ciphertext: string; auth_ciphertext: string; attempts: number; language: string;
};

function backoff(attempt: number): Date {
  return new Date(Date.now() + Math.min(60_000 * (2 ** Math.max(0, attempt - 1)), 6 * 60 * 60 * 1000));
}

async function updateDelivery(
  tenantId: string, delivery: Delivery,
  result: { status: 'sent' | 'invalid' | 'pending' | 'failed'; code?: number; error?: string; retryAt?: Date },
): Promise<void> {
  await withTenant(tenantId, async (db) => {
    await db.query(
      "UPDATE public.push_deliveries SET status = $1, provider_status_code = $2, last_error = $3, " +
      "next_attempt_at = COALESCE($4::timestamptz, next_attempt_at), locked_until = NULL, " +
      "sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE sent_at END WHERE id = $5",
      [result.status, result.code ?? null, result.error ?? null, result.retryAt ?? null, delivery.id],
    );
    if (result.status === 'invalid') {
      await db.query(
        "UPDATE public.push_subscriptions SET disabled_at = COALESCE(disabled_at, now()), updated_at = now() WHERE id = $1",
        [delivery.subscription_id],
      );
    }
  });
}

export async function cleanupDeletedAppointmentPushTargets(tenantId: string, appointmentId: string): Promise<void> {
  await withTenant(tenantId, async (db) => {
    const appointmentExists = await db.query(
      "SELECT EXISTS (SELECT 1 FROM public.appointments WHERE id = $1) AS found",
      [appointmentId],
    );
    if (appointmentExists.rows[0]?.found === true) return;

    const workPending = await db.query(
      "SELECT EXISTS (SELECT 1 FROM public.push_outbox o WHERE o.tenant_id = app.current_tenant_id() " +
      "AND o.target_type = 'appointment' AND o.target_id = $1 AND (" +
      "o.status IN ('pending', 'processing') OR EXISTS (" +
      "SELECT 1 FROM public.push_deliveries d WHERE d.tenant_id = o.tenant_id AND d.outbox_id = o.id " +
      "AND d.status IN ('pending', 'processing')))) AS found",
      [appointmentId],
    );
    if (workPending.rows[0]?.found === true) return;

    await db.query(
      "DELETE FROM public.push_subscription_targets WHERE tenant_id = app.current_tenant_id() " +
      "AND target_type = 'appointment' AND target_id = $1",
      [appointmentId],
    );
    await db.query(
      "DELETE FROM public.push_target_link_capabilities WHERE tenant_id = app.current_tenant_id() " +
      "AND target_type = 'appointment' AND target_id = $1",
      [appointmentId],
    );
  });
}

async function finishEvent(tenantId: string, eventId: string): Promise<void> {
  const finished = await withTenant(tenantId, async (db) => {
    const result = await db.query(
      "UPDATE public.push_outbox e SET " +
      "status = CASE WHEN EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.tenant_id = e.tenant_id " +
      "AND d.outbox_id = e.id AND d.status IN ('pending', 'processing')) THEN 'pending' ELSE 'done' END, " +
      "next_attempt_at = COALESCE((SELECT min(d.next_attempt_at) FROM public.push_deliveries d " +
      "WHERE d.tenant_id = e.tenant_id AND d.outbox_id = e.id AND d.status IN ('pending', 'processing')), now()), " +
      "locked_until = NULL, processed_at = CASE WHEN EXISTS (SELECT 1 FROM public.push_deliveries d " +
      "WHERE d.tenant_id = e.tenant_id AND d.outbox_id = e.id AND d.status IN ('pending', 'processing')) " +
      "THEN NULL ELSE now() END WHERE e.id = $1 RETURNING target_type, target_id, status",
      [eventId],
    );
    return result.rows[0] as { target_type: string; target_id: string; status: string } | undefined;
  });
  // A deferred retry may finish after the appointment row has already been
  // hard-deleted. Remove its orphaned routing link only after every related
  // outbox event and delivery has reached a terminal state.
  if (finished?.target_type === 'appointment' && finished.status === 'done') {
    await cleanupDeletedAppointmentPushTargets(tenantId, finished.target_id);
  }
}

export async function processPushOutboxEvent(tenantId: string, eventId: string): Promise<void> {
  // A suspended tenant (including one approved for deletion) must not emit
  // delayed notifications while its resources are being frozen or removed.
  const business = await queryRegistryWithRetry(
    'SELECT status FROM public.businesses WHERE id = $1',
    [tenantId],
  );
  if (business.rows[0]?.status !== 'active') return;

  const entitlement = await queryRegistryWithRetry(
    "SELECT enabled FROM public.platform_channel_entitlements WHERE tenant_id = $1 AND channel = 'push'",
    [tenantId],
  );
  const entitled = entitlement.rows[0]?.enabled === true;

  const claimed = await withTenant(tenantId, async (db) => {
    const event = (await db.query(
      "SELECT id, audience, event_type, target_type, target_id, payload FROM public.push_outbox " +
      "WHERE id = $1 AND status <> 'done' AND (locked_until IS NULL OR locked_until < now()) " +
      "FOR UPDATE SKIP LOCKED",
      [eventId],
    )).rows[0];
    if (!event) return null;

    if (!entitled) {
      await db.query(
        "UPDATE public.push_deliveries SET status = 'invalid', locked_until = NULL, last_error = 'channel_not_entitled' " +
        "WHERE tenant_id = app.current_tenant_id() AND outbox_id = $1 AND status IN ('pending', 'processing')",
        [eventId],
      );
      await db.query("UPDATE public.push_outbox SET status = 'done', locked_until = NULL, processed_at = now(), last_error = 'channel_not_entitled' WHERE id = $1", [eventId]);
      return null;
    }
    const settings = (await db.query(
      "SELECT seller_enabled, customer_enabled FROM public.push_settings WHERE tenant_id = app.current_tenant_id()",
    )).rows[0];
    const audienceEnabled = event.audience === 'seller' ? settings?.seller_enabled === true : settings?.customer_enabled === true;
    if (!audienceEnabled) {
      await db.query(
        "UPDATE public.push_deliveries SET status = 'invalid', locked_until = NULL, last_error = 'audience_disabled' " +
        "WHERE tenant_id = app.current_tenant_id() AND outbox_id = $1 AND status IN ('pending', 'processing')",
        [eventId],
      );
      await db.query("UPDATE public.push_outbox SET status = 'done', locked_until = NULL, processed_at = now(), last_error = 'audience_disabled' WHERE id = $1", [eventId]);
      return null;
    }
    await db.query(
      "UPDATE public.push_deliveries d SET status = 'invalid', locked_until = NULL, last_error = 'subscription_disabled' " +
      "FROM public.push_subscriptions s WHERE d.tenant_id = app.current_tenant_id() AND d.outbox_id = $1 " +
      "AND d.subscription_id = s.id AND s.tenant_id = d.tenant_id AND s.disabled_at IS NOT NULL AND d.status IN ('pending', 'processing')",
      [eventId],
    );
    if (event.audience === 'customer') {
      await db.query(
        "UPDATE public.push_deliveries d SET status = 'invalid', locked_until = NULL, last_error = 'consent_revoked' " +
        "FROM public.push_subscriptions s WHERE d.tenant_id = app.current_tenant_id() AND d.outbox_id = $1 " +
        "AND d.subscription_id = s.id AND s.tenant_id = d.tenant_id AND d.status IN ('pending', 'processing') AND NOT EXISTS (" +
        "SELECT 1 FROM public.push_subscription_targets c WHERE c.tenant_id = d.tenant_id AND c.subscription_id = d.subscription_id " +
        "AND c.target_type = $2 AND c.target_id = $3 AND c.revoked_at IS NULL)",
        [eventId, event.target_type, event.target_id],
      );
    }
    const subscriptions = event.audience === 'seller'
      ? (await db.query(
          "SELECT id FROM public.push_subscriptions WHERE tenant_id = app.current_tenant_id() AND audience = 'seller' AND disabled_at IS NULL",
        )).rows
      : (await db.query(
          "SELECT s.id FROM public.push_subscriptions s JOIN public.push_subscription_targets c " +
          "ON c.tenant_id = s.tenant_id AND c.subscription_id = s.id " +
          "WHERE s.tenant_id = app.current_tenant_id() AND s.audience = 'customer' AND s.disabled_at IS NULL " +
          "AND c.target_type = $1 AND c.target_id = $2 AND c.revoked_at IS NULL " +
          "AND (EXISTS (SELECT 1 FROM public.push_device_consents dc WHERE dc.tenant_id = s.tenant_id " +
          "AND dc.subscription_id = s.id AND dc.revoked_at IS NULL) OR NOT EXISTS (" +
          "SELECT 1 FROM public.push_device_consents dc WHERE dc.tenant_id = s.tenant_id AND dc.subscription_id = s.id))",
          [event.target_type, event.target_id],
        )).rows;

    if (!subscriptions.length) {
      if (event.audience === 'customer' && event.event_type === 'customer.waitlist_scheduled' && runtimeConfigured()) {
        const capability = (await db.query(
          "SELECT expires_at FROM public.push_target_link_capabilities " +
          "WHERE tenant_id = app.current_tenant_id() AND target_type = 'appointment' AND target_id = $1 " +
          "AND linked_at IS NULL AND revoked_at IS NULL AND expires_at > now()",
          [event.target_id],
        )).rows[0];
        if (capability) {
          await db.query(
            "UPDATE public.push_outbox SET status = 'pending', next_attempt_at = now() + interval '24 hours', " +
            "locked_until = NULL, last_error = 'awaiting_customer_consent' WHERE id = $1",
            [eventId],
          );
          return null;
        }
      }
      await db.query("UPDATE public.push_outbox SET status = 'done', locked_until = NULL, processed_at = now() WHERE id = $1", [eventId]);
      return null;
    }
    if (!runtimeConfigured()) {
      await db.query("UPDATE public.push_outbox SET status = 'pending', next_attempt_at = now() + interval '24 hours', locked_until = NULL, last_error = 'push_runtime_not_configured' WHERE id = $1", [eventId]);
      return null;
    }
    await db.query("UPDATE public.push_outbox SET status = 'processing', attempts = attempts + 1, locked_until = now() + interval '1 minute' WHERE id = $1", [eventId]);
    await db.query(
      "INSERT INTO public.push_deliveries (tenant_id, outbox_id, subscription_id) " +
      "SELECT app.current_tenant_id(), $1, selected.subscription_id " +
      "FROM (SELECT DISTINCT unnest($2::uuid[]) AS subscription_id) selected " +
      "WHERE selected.subscription_id IS NOT NULL ON CONFLICT (tenant_id, outbox_id, subscription_id) DO NOTHING",
      [eventId, subscriptions.map((sub: { id: string }) => sub.id)],
    );
    const deliveries = (await db.query(
      "SELECT d.id, d.subscription_id, d.attempts, s.endpoint_ciphertext, s.p256dh_ciphertext, s.auth_ciphertext, " +
      "COALESCE(CASE WHEN s.audience = 'seller' THEN s.language ELSE target.language END, 'he') AS language " +
      "FROM public.push_deliveries d JOIN public.push_subscriptions s " +
      "ON s.tenant_id = d.tenant_id AND s.id = d.subscription_id " +
      "LEFT JOIN public.push_subscription_targets target ON target.tenant_id = s.tenant_id " +
      "AND target.subscription_id = s.id AND target.target_type = $2 AND target.target_id = $3 AND target.revoked_at IS NULL " +
      "WHERE d.tenant_id = app.current_tenant_id() AND d.outbox_id = $1 AND s.disabled_at IS NULL " +
      "AND ((d.status = 'pending' AND d.next_attempt_at <= now()) OR (d.status = 'processing' AND d.locked_until < now())) " +
      "ORDER BY d.created_at LIMIT $4 FOR UPDATE OF d SKIP LOCKED",
      [eventId, event.target_type, event.target_id, MAX_DELIVERIES],
    )).rows as Delivery[];
    if (!deliveries.length) {
      await db.query(
        "UPDATE public.push_outbox SET status = CASE WHEN EXISTS (SELECT 1 FROM public.push_deliveries " +
        "WHERE tenant_id = app.current_tenant_id() AND outbox_id = $1 AND status IN ('pending', 'processing')) " +
        "THEN 'pending' ELSE 'done' END, locked_until = NULL WHERE id = $1",
        [eventId],
      );
      return null;
    }
    await db.query(
      "UPDATE public.push_deliveries SET status = 'processing', attempts = attempts + 1, " +
      "locked_until = now() + interval '30 seconds' WHERE id = ANY($1::uuid[])",
      [deliveries.map((d) => d.id)],
    );
    return {
      eventType: event.event_type as PushEventType,
      payload: event.payload as Record<string, unknown>,
      deliveries: deliveries.map((d) => ({ ...d, attempts: d.attempts + 1 })),
    };
  });

  if (!claimed) return;
  const key = env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY!;
  const results = await Promise.allSettled(claimed.deliveries.map(async (delivery) => {
    try {
      const subscription: BrowserPushSubscription = {
        endpoint: decryptPushSecret(delivery.endpoint_ciphertext, key),
        keys: {
          p256dh: decryptPushSecret(delivery.p256dh_ciphertext, key),
          auth: decryptPushSecret(delivery.auth_ciphertext, key),
        },
      };
      const localizedPayload = resolvePushNotification(claimed.eventType, delivery.language, claimed.payload);
      const status = await sendWebPush(subscription, localizedPayload, {
        vapidPublicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY!,
        vapidPrivateKey: env.WEB_PUSH_VAPID_PRIVATE_KEY!,
        vapidSubject: env.WEB_PUSH_VAPID_SUBJECT!,
        timeoutMs: 8000,
      });
      await updateDelivery(tenantId, delivery, { status: 'sent', code: status });
    } catch (error) {
      const pushError = error instanceof PushDeliveryError ? error : null;
      const code = pushError?.statusCode ?? null;
      if (code === 404 || code === 410) {
        await updateDelivery(tenantId, delivery, { status: 'invalid', code, error: 'subscription_gone' });
        return;
      }
      const transient = Boolean(pushError) && (code === null || code === 408 || code === 429 || (code !== null && code >= 500));
      const retry = transient && delivery.attempts < MAX_ATTEMPTS;
      await updateDelivery(tenantId, delivery, {
        status: retry ? 'pending' : 'failed',
        code: code ?? undefined,
        error: pushError?.message ?? 'push_delivery_failed',
        retryAt: retry ? backoff(delivery.attempts) : undefined,
      });
    }
  }));
  const failedWrite = results.find((r) => r.status === 'rejected');
  if (failedWrite?.status === 'rejected') throw failedWrite.reason;
  await finishEvent(tenantId, eventId);
}

export async function processPushOutboxForTenant(tenantId: string, limit = 20): Promise<number> {
  const ids = await withTenant(tenantId, async (db) => {
    const result = await db.query(
      "SELECT id FROM public.push_outbox WHERE status IN ('pending', 'processing') " +
      "AND next_attempt_at <= now() AND (locked_until IS NULL OR locked_until < now()) " +
      "ORDER BY created_at LIMIT $1",
      [limit],
    );
    return result.rows.map((row) => row.id as string);
  });
  let count = 0;
  for (const id of ids) {
    await processPushOutboxEvent(tenantId, id);
    count++;
  }
  return count;
}

export async function dispatchPushEventAfterCommit(
  tenantId: string, eventId: string, logger: FastifyBaseLogger,
): Promise<void> {
  try {
    await processPushOutboxEvent(tenantId, eventId);
  } catch (error) {
    logger.warn({ err: error, eventId }, 'Web Push dispatch deferred to recovery');
  }
}

export async function savePushSubscription(
  db: pg.PoolClient, tenantId: string, audience: PushAudience, subscription: BrowserPushSubscription,
  language: 'he' | 'en' | 'ru' = 'he',
): Promise<string> {
  if (!isSupportedPushEndpoint(subscription.endpoint)) throw new Error('Unsupported Push service endpoint.');
  if (!/^[A-Za-z0-9_-]+$/.test(subscription.keys.p256dh) ||
      !/^[A-Za-z0-9_-]+$/.test(subscription.keys.auth)) {
    throw new Error('Invalid Push subscription keys.');
  }
  const p256dh = Buffer.from(subscription.keys.p256dh, 'base64url');
  const auth = Buffer.from(subscription.keys.auth, 'base64url');
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) {
    throw new Error('Invalid Push subscription keys.');
  }
  const key = env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY;
  if (!key) throw new Error('Push subscription encryption is not configured.');
  const endpointHash = hashPushCapability(subscription.endpoint);
  const result = await db.query(
    "INSERT INTO public.push_subscriptions (tenant_id, audience, endpoint_hash, endpoint_ciphertext, p256dh_ciphertext, auth_ciphertext, language) " +
    "VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tenant_id, audience, endpoint_hash) DO UPDATE SET " +
    "endpoint_ciphertext = EXCLUDED.endpoint_ciphertext, p256dh_ciphertext = EXCLUDED.p256dh_ciphertext, " +
    "auth_ciphertext = EXCLUDED.auth_ciphertext, language = EXCLUDED.language, disabled_at = NULL, updated_at = now() RETURNING id",
    [tenantId, audience, endpointHash, encryptPushSecret(subscription.endpoint, key),
      encryptPushSecret(subscription.keys.p256dh, key), encryptPushSecret(subscription.keys.auth, key), language],
  );
  return result.rows[0].id as string;
}
