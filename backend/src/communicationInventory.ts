import type pg from 'pg';

export type CommunicationInventoryChannel = 'sms' | 'whatsapp';
export type InventoryUnitPolicy = 'btime_sms_segments' | 'vibrate_256_chars' | 'single_message';
export type InventoryMovementType =
  | 'purchase' | 'opening_balance' | 'reserve' | 'consume' | 'release'
  | 'credit' | 'refund' | 'debit' | 'purchase_reversal' | 'consumption_adjustment';

type InventoryDeltas = {
  availableDelta: number;
  reservedDelta: number;
  consumedDelta: number;
  purchasedDelta: number;
};

export type InventoryMovementInput = {
  accountId: string;
  eventType: InventoryMovementType;
  idempotencyKey: string;
  units: number;
  tenantId?: string | null;
  communicationId?: string | null;
  communicationPeriodStart?: string | Date | null;
  externalReference?: string | null;
  invoiceReference?: string | null;
  amountMinor?: number | null;
  vatAmountMinor?: number | null;
  currency?: string;
  reason: string;
  actorPlatformAccountId?: string | null;
  consumedDelta?: number;
  metadata?: Record<string, unknown>;
};

export type InventoryReservationResult =
  | { reserved: true; duplicate: boolean; accountId: string; units: number }
  | { reserved: false; reason: 'no_active_provider_route' | 'insufficient_inventory' | 'already_settled' | 'provider_channel_not_supported' };

async function inTransaction<T>(client: pg.PoolClient, operation: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await operation();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

function positiveUnits(units: number): number {
  if (!Number.isSafeInteger(units) || units <= 0) throw new Error('provider_inventory_units_invalid');
  return units;
}

function validateKey(key: string): string {
  const normalized = key.trim();
  if (!normalized || normalized.length > 256) throw new Error('provider_inventory_idempotency_key_invalid');
  return normalized;
}

export function calculateProviderInventoryUnits(
  policy: InventoryUnitPolicy,
  channel: CommunicationInventoryChannel,
  btimeQuotaUnits: number,
  messageLength: number,
): number {
  if (!Number.isSafeInteger(btimeQuotaUnits) || btimeQuotaUnits < 1) {
    throw new Error('provider_inventory_btime_units_invalid');
  }
  if (!Number.isSafeInteger(messageLength) || messageLength < 1) {
    throw new Error('provider_inventory_message_length_invalid');
  }
  switch (policy) {
    case 'btime_sms_segments':
      return channel === 'sms' ? btimeQuotaUnits : 1;
    case 'vibrate_256_chars':
      if (channel !== 'sms') throw new Error('provider_inventory_policy_channel_mismatch');
      return Math.max(1, Math.ceil(messageLength / 256));
    case 'single_message':
      return 1;
    default:
      throw new Error('provider_inventory_unit_policy_invalid');
  }
}

export function calculateProviderInventoryDeltas(input: InventoryMovementInput): InventoryDeltas {
  const units = positiveUnits(input.units);
  switch (input.eventType) {
    case 'purchase':
    case 'opening_balance':
      return { availableDelta: units, reservedDelta: 0, consumedDelta: 0, purchasedDelta: units };
    case 'credit':
    case 'refund':
      return { availableDelta: units, reservedDelta: 0, consumedDelta: 0, purchasedDelta: 0 };
    case 'debit':
      return { availableDelta: -units, reservedDelta: 0, consumedDelta: 0, purchasedDelta: 0 };
    case 'purchase_reversal':
      return { availableDelta: -units, reservedDelta: 0, consumedDelta: 0, purchasedDelta: -units };
    case 'reserve':
      return { availableDelta: -units, reservedDelta: units, consumedDelta: 0, purchasedDelta: 0 };
    case 'consume':
      return { availableDelta: 0, reservedDelta: -units, consumedDelta: units, purchasedDelta: 0 };
    case 'release':
      return { availableDelta: units, reservedDelta: -units, consumedDelta: 0, purchasedDelta: 0 };
    case 'consumption_adjustment': {
      const consumedDelta = input.consumedDelta;
      if (typeof consumedDelta !== 'number' || !Number.isSafeInteger(consumedDelta) || consumedDelta === 0 || Math.abs(consumedDelta) !== units) {
        throw new Error('provider_inventory_consumption_adjustment_invalid');
      }
      return { availableDelta: -consumedDelta, reservedDelta: 0, consumedDelta, purchasedDelta: 0 };
    }
    default:
      throw new Error('provider_inventory_event_type_invalid');
  }
}

async function readExistingMovement(
  client: pg.PoolClient,
  accountId: string,
  idempotencyKey: string,
): Promise<Record<string, unknown> | undefined> {
  const result = await client.query(
    `SELECT event_type, units, available_delta, reserved_delta, consumed_delta, purchased_delta,
            tenant_id, communication_id, communication_period_start, external_reference, invoice_reference,
            amount_minor, vat_amount_minor, currency, reason, actor_platform_account_id
       FROM public.platform_communication_provider_inventory_events
      WHERE account_id = $1 AND idempotency_key = $2`,
    [accountId, idempotencyKey],
  );
  return result.rows[0] as Record<string, unknown> | undefined;
}

function assertSameMovement(
  existing: Record<string, unknown>,
  input: InventoryMovementInput,
  deltas: InventoryDeltas,
): void {
  const expected: Record<string, unknown> = {
    event_type: input.eventType,
    units: input.units,
    available_delta: deltas.availableDelta,
    reserved_delta: deltas.reservedDelta,
    consumed_delta: deltas.consumedDelta,
    purchased_delta: deltas.purchasedDelta,
    tenant_id: input.tenantId ?? null,
    communication_id: input.communicationId ?? null,
    communication_period_start: input.communicationPeriodStart ?? null,
    external_reference: input.externalReference ?? null,
    invoice_reference: input.invoiceReference ?? null,
    amount_minor: input.amountMinor ?? null,
    vat_amount_minor: input.vatAmountMinor ?? null,
    currency: input.currency ?? 'ILS',
    reason: input.reason,
    actor_platform_account_id: input.actorPlatformAccountId ?? null,
  };
  for (const [key, value] of Object.entries(expected)) {
    const actual = existing[key];
    if (String(actual ?? '') !== String(value ?? '')) {
      throw new Error('provider_inventory_idempotency_conflict');
    }
  }
}

async function insertMovement(
  client: pg.PoolClient,
  input: InventoryMovementInput,
  deltas: InventoryDeltas,
): Promise<{ inserted: boolean }> {
  const key = validateKey(input.idempotencyKey);
  const existing = await readExistingMovement(client, input.accountId, key);
  if (existing) {
    assertSameMovement(existing, input, deltas);
    return { inserted: false };
  }

  const inserted = await client.query(
    `INSERT INTO public.platform_communication_provider_inventory_events
       (account_id, tenant_id, communication_id, communication_period_start, event_type, idempotency_key, units,
        available_delta, reserved_delta, consumed_delta, purchased_delta,
        external_reference, invoice_reference, amount_minor, vat_amount_minor,
        currency, reason, actor_platform_account_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb)
     ON CONFLICT (account_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [
      input.accountId, input.tenantId ?? null, input.communicationId ?? null,
      input.communicationPeriodStart ?? null, input.eventType, key, input.units, deltas.availableDelta, deltas.reservedDelta,
      deltas.consumedDelta, deltas.purchasedDelta, input.externalReference ?? null,
      input.invoiceReference ?? null, input.amountMinor ?? null, input.vatAmountMinor ?? null,
      input.currency ?? 'ILS', input.reason, input.actorPlatformAccountId ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  if (inserted.rowCount) return { inserted: true };

  // A concurrent duplicate may have won after the initial lookup.
  const concurrent = await readExistingMovement(client, input.accountId, key);
  if (!concurrent) throw new Error('provider_inventory_event_missing_after_conflict');
  assertSameMovement(concurrent, input, deltas);
  return { inserted: false };
}

/**
 * Atomically reserves inventory from the admin-selected active account for a
 * channel. The account row is locked before checking balance and inserting the
 * ledger event; the database trigger applies the balance deltas in this same
 * transaction and rejects negative balances.
 */
export async function reserveProviderInventoryWithClient(
  client: pg.PoolClient,
  input: {
    channel: CommunicationInventoryChannel;
    tenantId: string;
    communicationId: string;
    idempotencyKey: string;
    btimeQuotaUnits: number;
    messageLength: number;
  },
): Promise<InventoryReservationResult> {
  // Only SMS has an implemented provider adapter today. Keep this guard even if
  // a stale or manually-created WhatsApp route exists in the registry.
  if (input.channel !== 'sms') return { reserved: false, reason: 'provider_channel_not_supported' };
  const key = validateKey(input.idempotencyKey);
  return inTransaction(client, async () => {
    // Serialize all reservation attempts for the same business/message before
    // checking the ledger. Account-row locking alone is insufficient when two
    // concurrent attempts use different idempotency keys and stock is plentiful.
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [input.tenantId + ':' + input.communicationId],
    );
    // Resolve an earlier reservation by business/message before looking at the
    // current route. A route change must never charge a retry to a second account.
    const prior = await client.query(
      `SELECT e.account_id, e.idempotency_key, e.units, e.communication_period_start,
              (SELECT s.event_type
                 FROM public.platform_communication_provider_inventory_events s
                WHERE s.account_id = e.account_id
                  AND s.tenant_id = e.tenant_id
                  AND s.communication_id = e.communication_id
                  AND s.created_at >= e.created_at
                  AND s.event_type IN ('consume', 'release')
                ORDER BY s.created_at DESC, s.id DESC LIMIT 1) AS settlement_type
         FROM public.platform_communication_provider_inventory_events e
         JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
        WHERE e.tenant_id = $1 AND e.communication_id = $2 AND e.event_type = 'reserve'
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT 1
        FOR UPDATE OF e, a`,
      [input.tenantId, input.communicationId],
    );
    const priorReservation = prior.rows[0] as {
      account_id: string; idempotency_key: string; units: number; communication_period_start: string | null; settlement_type: string | null;
    } | undefined;
    if (priorReservation) {
      if (priorReservation.settlement_type === 'consume') {
        return { reserved: false, reason: 'already_settled' };
      }
      if (!priorReservation.settlement_type) {
        if (priorReservation.idempotency_key !== key) {
          throw new Error('provider_inventory_idempotency_conflict');
        }
        return { reserved: true, duplicate: true, accountId: priorReservation.account_id, units: Number(priorReservation.units) };
      }
      // A definitive release allows an explicit later retry with a new key.
      if (priorReservation.idempotency_key === key) {
        return { reserved: false, reason: 'already_settled' };
      }
    }

    const communicationPeriod = await client.query(
      `SELECT date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS communication_period_start
         FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND communication_id = $2`,
      [input.tenantId, input.communicationId],
    );
    if (!communicationPeriod.rowCount || !communicationPeriod.rows[0].communication_period_start) {
      throw new Error('provider_inventory_communication_period_missing');
    }
    const communicationPeriodStart = communicationPeriod.rows[0].communication_period_start as string;

    const route = await client.query(
      `SELECT a.id, a.available_units, a.inventory_unit_policy
         FROM (
           SELECT tr.account_id, tr.enabled
             FROM public.platform_communication_provider_tenant_routes tr
            WHERE tr.tenant_id = $2 AND tr.channel = $1
           UNION ALL
           SELECT r.account_id, r.enabled
             FROM public.platform_communication_provider_channel_routes r
            WHERE r.channel = $1
              AND NOT EXISTS (
                SELECT 1 FROM public.platform_communication_provider_tenant_routes tr
                 WHERE tr.tenant_id = $2 AND tr.channel = $1
              )
         ) selected_route
         JOIN public.platform_communication_provider_accounts a
           ON a.id = selected_route.account_id AND a.channel = $1
         JOIN public.platform_communication_providers p
           ON p.provider_code = a.provider_code
        WHERE selected_route.enabled = true
          AND a.enabled = true AND p.enabled = true
          AND p.supported_channels @> ARRAY[$1]::text[]
          AND (p.provider_code <> 'vibrate' OR a.inventory_unit_policy = 'vibrate_256_chars')
        FOR UPDATE OF a, p`,
      [input.channel, input.tenantId],
    );
    const account = route.rows[0] as {
      id: string; available_units: number; inventory_unit_policy: InventoryUnitPolicy;
    } | undefined;
    if (!account) return { reserved: false, reason: 'no_active_provider_route' };
    const units = calculateProviderInventoryUnits(
      account.inventory_unit_policy, input.channel, input.btimeQuotaUnits, input.messageLength,
    );
    if (Number(account.available_units) < units) {
      return { reserved: false, reason: 'insufficient_inventory' };
    }
    const inserted = await client.query(
      `INSERT INTO public.platform_communication_provider_inventory_events
         (account_id, tenant_id, communication_id, communication_period_start, event_type, idempotency_key, units,
          available_delta, reserved_delta, consumed_delta, purchased_delta, reason)
       VALUES ($1, $2, $3, $4, 'reserve', $5, $6, $7, $6, 0, 0, 'Reserved for queued communication')
       ON CONFLICT (account_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [account.id, input.tenantId, input.communicationId, communicationPeriodStart, key, units, -units],
    );
    if (!inserted.rowCount) {
      const concurrent = await readExistingMovement(client, account.id, key);
      if (!concurrent || concurrent.event_type !== 'reserve' ||
          Number(concurrent.units) !== units ||
          concurrent.tenant_id !== input.tenantId ||
          concurrent.communication_id !== input.communicationId ||
          String(concurrent.communication_period_start ?? '') !== communicationPeriodStart) {
        throw new Error('provider_inventory_idempotency_conflict');
      }
      return { reserved: true, duplicate: true, accountId: account.id, units };
    }
    return { reserved: true, duplicate: false, accountId: account.id, units };
  });
}

export async function settleProviderInventoryReservationWithClient(
  client: pg.PoolClient,
  input: {
    accountId: string;
    tenantId: string;
    communicationId: string;
    idempotencyKey: string;
    units: number;
    outcome: 'consume' | 'release';
  },
): Promise<{ applied: boolean }> {
  const units = positiveUnits(input.units);
  const key = validateKey(input.idempotencyKey);
  return inTransaction(client, async () => {
    const account = await client.query(
      'SELECT id FROM public.platform_communication_provider_accounts WHERE id = $1 FOR UPDATE',
      [input.accountId],
    );
    if (!account.rowCount) throw new Error('provider_inventory_account_not_found');
    const deltas: InventoryDeltas = input.outcome === 'consume'
      ? { availableDelta: 0, reservedDelta: -units, consumedDelta: units, purchasedDelta: 0 }
      : { availableDelta: units, reservedDelta: -units, consumedDelta: 0, purchasedDelta: 0 };
    const existingSettlement = await readExistingMovement(client, input.accountId, key);
    if (existingSettlement) {
      const expected: Record<string, unknown> = {
        event_type: input.outcome, units, available_delta: deltas.availableDelta,
        reserved_delta: deltas.reservedDelta, consumed_delta: deltas.consumedDelta,
        purchased_delta: deltas.purchasedDelta, tenant_id: input.tenantId,
        communication_id: input.communicationId,
      };
      for (const [field, value] of Object.entries(expected)) {
        if (String(existingSettlement[field] ?? '') !== String(value ?? '')) {
          throw new Error('provider_inventory_idempotency_conflict');
        }
      }
      return { applied: false };
    }
    const activeReservation = await client.query(
      `SELECT r.units, r.communication_period_start
         FROM public.platform_communication_provider_inventory_events r
        WHERE r.account_id = $1 AND r.tenant_id = $2 AND r.communication_id = $3
          AND r.event_type = 'reserve'
          AND NOT EXISTS (
            SELECT 1 FROM public.platform_communication_provider_inventory_events s
             WHERE s.account_id = r.account_id
               AND s.tenant_id = r.tenant_id
               AND s.communication_id = r.communication_id
               AND s.event_type IN ('consume', 'release')
               AND s.created_at >= r.created_at
          )
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 1
        FOR UPDATE OF r`,
      [input.accountId, input.tenantId, input.communicationId],
    );
    if (!activeReservation.rowCount || Number(activeReservation.rows[0].units) !== units) {
      throw new Error('provider_inventory_reservation_not_active');
    }
    const communicationPeriodStart = activeReservation.rows[0].communication_period_start as string | null;
    if (!communicationPeriodStart) throw new Error('provider_inventory_communication_period_missing');
    const eventInput: InventoryMovementInput = {
      accountId: input.accountId,
      eventType: input.outcome,
      idempotencyKey: key,
      units,
      tenantId: input.tenantId,
      communicationId: input.communicationId,
      communicationPeriodStart,
      reason: input.outcome === 'consume' ? 'Provider accepted communication' : 'Provider did not accept communication',
      actorPlatformAccountId: null,
    };
    const result = await insertMovement(client, eventInput, deltas);
    return { applied: result.inserted };
  });
}

export async function recordProviderInventoryMovementWithClient(
  client: pg.PoolClient,
  input: InventoryMovementInput,
): Promise<{ applied: boolean }> {
  const units = positiveUnits(input.units);
  const key = validateKey(input.idempotencyKey);
  if (['reserve', 'consume', 'release'].includes(input.eventType)) {
    throw new Error('provider_inventory_lifecycle_event_managed_internally');
  }
  if (!input.reason.trim()) throw new Error('provider_inventory_reason_required');
  if (!input.actorPlatformAccountId?.trim() && !String(input.metadata?.actor_email ?? '').trim()) {
    throw new Error('provider_inventory_actor_required');
  }
  if (input.currency && !/^[A-Z]{3}$/.test(input.currency)) throw new Error('provider_inventory_currency_invalid');
  if (input.amountMinor != null && (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0)) throw new Error('provider_inventory_amount_invalid');
  if (input.vatAmountMinor != null && (!Number.isSafeInteger(input.vatAmountMinor) || input.vatAmountMinor < 0)) throw new Error('provider_inventory_vat_invalid');
  return inTransaction(client, async () => {
    const account = await client.query(
      'SELECT id FROM public.platform_communication_provider_accounts WHERE id = $1 FOR UPDATE',
      [input.accountId],
    );
    if (!account.rowCount) throw new Error('provider_inventory_account_not_found');
    const deltas = calculateProviderInventoryDeltas({ ...input, units });
    const result = await insertMovement(client, { ...input, units, idempotencyKey: key }, deltas);
    return { applied: result.inserted };
  });
}

export async function reserveProviderInventory(input: Parameters<typeof reserveProviderInventoryWithClient>[1]) {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try { return await reserveProviderInventoryWithClient(client, input); }
  finally { client.release(); }
}

export async function settleProviderInventoryReservation(input: Parameters<typeof settleProviderInventoryReservationWithClient>[1]) {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try { return await settleProviderInventoryReservationWithClient(client, input); }
  finally { client.release(); }
}

export async function recordProviderInventoryMovement(input: InventoryMovementInput) {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try { return await recordProviderInventoryMovementWithClient(client, input); }
  finally { client.release(); }
}
