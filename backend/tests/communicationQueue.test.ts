import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { claimCommunicationDispatchJobsWithClient, communicationRetryDelaySeconds, COMMUNICATION_WORKER_LEASE_SECONDS, isRetryableCommunicationInfrastructureError, recordPlatformCommunicationSummaryEventWithClient, relayPendingCommunicationRows, resolveProviderInventoryReconciliation, shouldFinalizeCommunicationDispatchAttempt, mapCentralQueueStatusToTenantOutbox, mapTenantOutboxStatusToCentralQueue, shouldSuppressUnknownProviderReplay, shouldReplayUnknownProviderRequest, providerStatusReconciliationDelaySeconds, canReconcileProviderStatus, mapVibrateRunStatus, syncCommunicationProviderStateToRegistryWithClient } from '../src/communicationQueue';

function fakeTenantDb(rows: Array<{ id: string; channel: 'sms' | 'whatsapp'; event_type: string; quota_units: number; provider_quota_units_reserved?: number; dispatch_not_before?: Date | null }>) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('SELECT id, channel, event_type, quota_units')) return { rows, rowCount: rows.length };
      if (sql.includes("SET status = 'blocked'")) return { rows: [{ channel: rows[0]?.channel ?? 'sms', quota_period_start: new Date('2026-12-01T00:00:00Z'), created_at: new Date('2026-12-01T00:00:00Z') }], rowCount: 1 };
      return { rows: [], rowCount: rows.length };
    },
  };
  return { db: db as unknown as pg.PoolClient, calls };
}

function fakeRegistryClient(options: {
  cursor?: string | null;
  jobs?: Array<Record<string, unknown>>;
  failClaim?: boolean;
}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql === 'SELECT last_dispatched_tenant_id FROM public.platform_communication_relay_state WHERE id = 1 FOR UPDATE') {
        return { rows: [{ last_dispatched_tenant_id: options.cursor ?? null }], rowCount: 1 };
      }
      if (sql.includes('WITH tenant_head AS')) {
        if (options.failClaim) throw new Error('claim_failed');
        return { rows: options.jobs ?? [], rowCount: (options.jobs ?? []).length };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => {},
  };
  return { client: client as unknown as pg.PoolClient, calls };
}


test('Relay reads and preserves a future scheduled dispatch timestamp from Outbox', async () => {
  const dueAt = new Date('2026-12-22T11:00:00.000Z');
  const { db, calls } = fakeTenantDb([{
    id: 'reminder-a', channel: 'sms', event_type: 'appointment_reminder',
    quota_units: 1, provider_quota_units_reserved: 0, dispatch_not_before: dueAt,
  }]);
  let relayed: { dispatch_not_before?: Date | null } | null = null;
  const result = await relayPendingCommunicationRows(db, 'tenant-a', async (_tenantId, message) => {
    relayed = message;
    return null;
  });
  assert.equal(result.relayed, 1);
  assert.equal(relayed?.dispatch_not_before, dueAt);
  assert.match(calls[0].sql, /created_at, dispatch_not_before/);
});

test('provider mirror updates provider fields without changing internal queue status', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows: [{ id: 'job-a' }], rowCount: 1 };
    },
    release: () => {},
  } as unknown as pg.PoolClient;
  const mirrored = await syncCommunicationProviderStateToRegistryWithClient(client, {
    tenantId: 'tenant-a', communicationId: 'message-a', providerName: 'fake-provider',
    providerMessageId: 'provider-message-1', providerStatus: 'accepted',
    providerResponseCode: 'OK', providerResponseAt: new Date('2026-12-11T08:00:00.000Z'),
    providerStatusSource: 'api_response',
  });
  assert.equal(mirrored, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /SET provider_name/);
  assert.match(calls[0].sql, /provider_status = CASE/);
  assert.match(calls[0].sql, /provider_status NOT IN \('delivered', 'failed', 'rejected'\)/);
  assert.match(calls[0].sql, /CASE \$5::text/);
  assert.match(calls[0].sql, /GREATEST\(COALESCE\(provider_response_at/);
  assert.match(calls[0].sql, /provider_reconcile_after_at = CASE[\s\S]*WHEN \$5 IN \('delivered', 'failed', 'rejected'\) THEN NULL/);
  assert.match(calls[0].sql, /WHEN \$5 = 'sent' AND provider_status NOT IN/);
  assert.doesNotMatch(calls[0].sql, /SET status =/);
  assert.doesNotMatch(calls[0].sql, /\n\s+last_error_code =/);
  assert.equal(calls[0].values[4], 'accepted');
  assert.equal(calls[0].values[7], 'api_response');
});

test('four total technical attempts are allowed before terminalizing an active Outbox', () => {
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(1, 'processing'), false);
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(2, 'queued'), false);
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(3, 'processing'), false);
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(4, 'pending_dispatch'), false);
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(5, 'processing'), true);
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(5, 'ready_for_provider'), false,
    'an Outbox already prepared for the provider must be reconciled as success');
  assert.equal(shouldFinalizeCommunicationDispatchAttempt(5, 'failed'), false);
});

test('tenant Outbox terminal and expired states map to the correct central queue status', () => {
  assert.equal(mapTenantOutboxStatusToCentralQueue('ready_for_provider', null), 'completed');
  assert.equal(mapTenantOutboxStatusToCentralQueue('failed', 'technical_failure'), 'failed');
  assert.equal(mapTenantOutboxStatusToCentralQueue('blocked', 'no_active_provider_route'), 'blocked');
  assert.equal(mapTenantOutboxStatusToCentralQueue('cancelled', null), 'cancelled');
  assert.equal(mapTenantOutboxStatusToCentralQueue('expired', 'waiting_for_capacity_expired'), 'failed');
  assert.equal(mapTenantOutboxStatusToCentralQueue('expired', 'appointment_date_passed_before_dispatch'), 'failed');
  assert.equal(mapTenantOutboxStatusToCentralQueue('expired', 'appointment_reference_missing_before_dispatch'), 'failed');
  assert.equal(mapTenantOutboxStatusToCentralQueue('expired', 'provider_ready_expired'), 'cancelled');
  assert.equal(mapTenantOutboxStatusToCentralQueue('expired', 'appointment_date_passed_before_provider_dispatch'), 'cancelled');
  assert.equal(mapTenantOutboxStatusToCentralQueue('expired', 'appointment_reference_missing_before_provider_dispatch'), 'cancelled');
  assert.equal(mapTenantOutboxStatusToCentralQueue('waiting_for_capacity', null), null);
});

test('unknown provider requests are not replayed after appointment expiry when runId is missing', () => {
  assert.equal(shouldSuppressUnknownProviderReplay(null, false), true);
  assert.equal(shouldSuppressUnknownProviderReplay(null, null), true);
  assert.equal(shouldSuppressUnknownProviderReplay('   ', false), true);
  assert.equal(shouldSuppressUnknownProviderReplay(null, true), false);
  assert.equal(shouldSuppressUnknownProviderReplay('vibrate-run-1', false), false,
    'a known runId is queried read-only even after the appointment time passes');
});

test('only unknown sends without a runId may replay; accepted runs are never resent', () => {
  assert.equal(shouldReplayUnknownProviderRequest('unknown', null), true);
  assert.equal(shouldReplayUnknownProviderRequest('unknown', 'run-1'), false);
  assert.equal(shouldReplayUnknownProviderRequest('accepted', null), false);
  assert.equal(shouldReplayUnknownProviderRequest('accepted', 'run-1'), false);
  assert.equal(shouldReplayUnknownProviderRequest('sent', null), false);
});

test('accepted and sent runs are checked through the provider validity window without broad polling', () => {
  assert.equal(providerStatusReconciliationDelaySeconds('unknown', 1), 600);
  assert.equal(providerStatusReconciliationDelaySeconds('unknown', 2), null);
  assert.equal(providerStatusReconciliationDelaySeconds('accepted', 1), 30 * 60);
  assert.equal(providerStatusReconciliationDelaySeconds('sent', 2), 24 * 60 * 60);
  assert.equal(providerStatusReconciliationDelaySeconds('accepted', 3), null);
});

test('known provider runs remain reconcilable after the account or route is disabled', () => {
  assert.equal(canReconcileProviderStatus({
    providerCode: 'vibrate', hasCredential: true, hasRunId: true,
    providerEnabled: false, accountEnabled: false,
  }), true, 'status lookup for an existing run is read-only and must still settle reservations');
  assert.equal(canReconcileProviderStatus({
    providerCode: 'vibrate', hasCredential: true, hasRunId: false,
    providerEnabled: false, accountEnabled: true,
  }), false, 'an unknown request without a runId must not replay after the provider is disabled');
  assert.equal(canReconcileProviderStatus({
    providerCode: 'vibrate', hasCredential: true, hasRunId: false,
    providerEnabled: true, accountEnabled: true,
  }), true);
  assert.equal(canReconcileProviderStatus({
    providerCode: 'vibrate', hasCredential: false, hasRunId: true,
    providerEnabled: true, accountEnabled: true,
  }), false);
});

test('Vibrate run status reconciliation maps queued, sent, delivered and failed states', () => {
  assert.equal(mapVibrateRunStatus({ allDelivered: false, nonDeliveredMessages: [{ status: 'queued' }] }), 'accepted');
  assert.equal(mapVibrateRunStatus({ allDelivered: false, nonDeliveredMessages: [{ status: 'in_progress' }] }), 'accepted');
  assert.equal(mapVibrateRunStatus({ allDelivered: false, nonDeliveredMessages: [{ status: 'sent' }] }), 'sent');
  assert.equal(mapVibrateRunStatus({ allDelivered: false, nonDeliveredMessages: [{ status: 'failed' }] }), 'failed');
  assert.equal(mapVibrateRunStatus({ allDelivered: true }), 'delivered');
  assert.equal(mapVibrateRunStatus({ allDelivered: false }), null);
});

test('central terminal states preserve Outbox expiry semantics during reconciliation', () => {
  assert.equal(mapCentralQueueStatusToTenantOutbox('completed', null), 'ready_for_provider');
  assert.equal(mapCentralQueueStatusToTenantOutbox('failed', 'waiting_for_capacity_expired'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('failed', 'appointment_date_passed_before_dispatch'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('failed', 'appointment_reference_missing_before_dispatch'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('failed', 'appointment_reminder_window_expired'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('failed', 'appointment_reminder_schedule_invalid'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('cancelled', 'provider_ready_expired'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('cancelled', 'appointment_date_passed_before_provider_dispatch'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('cancelled', 'appointment_reference_missing_before_provider_dispatch'), 'expired');
  assert.equal(mapCentralQueueStatusToTenantOutbox('failed', 'technical_failure'), 'failed');
  assert.equal(mapCentralQueueStatusToTenantOutbox('blocked', 'no_active_provider_route'), 'blocked');
  assert.equal(mapCentralQueueStatusToTenantOutbox('cancelled', null), 'cancelled');
});

test('central claim takes one due job per tenant with a lease and fair cursor', async () => {
  const jobs = [
    { id: 'job-a', tenant_id: 'tenant-a', communication_id: 'message-a', channel: 'sms', event_type: 'appointment_confirmation', priority: 5, attempt_count: 1, capacity_attempt_count: 0 },
    { id: 'job-b', tenant_id: 'tenant-b', communication_id: 'message-b', channel: 'sms', event_type: 'appointment_cancelled', priority: 20, attempt_count: 1, capacity_attempt_count: 0 },
  ];
  const { client, calls } = fakeRegistryClient({ cursor: 'tenant-0', jobs });
  const claimed = await claimCommunicationDispatchJobsWithClient(client, 20, 'worker-ci', 45);
  assert.deepEqual(claimed, jobs);
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls[1].sql, /FOR UPDATE/);
  assert.match(calls[2].sql, /SELECT DISTINCT ON \(q\.tenant_id\)/);
  assert.match(calls[2].sql, /ORDER BY q\.tenant_id, q\.created_at, q\.priority DESC/);
  assert.match(calls[2].sql, /FOR UPDATE OF q SKIP LOCKED/);
  assert.match(calls[2].sql, /locked_until = now\(\) \+ make_interval/);
  assert.match(calls[2].sql, /attempt_count = q.attempt_count \+ CASE WHEN p.previous_status = 'waiting_for_capacity' THEN 0 ELSE 1 END/);
  assert.match(calls[2].sql, /capacity_attempt_count/);
  assert.match(calls[2].sql, /q.status IN \('pending', 'waiting_for_capacity', 'processing'\)/);
  assert.ok(calls[2].sql.includes('last_dispatched_tenant_id'));
  assert.ok(calls[2].sql.includes("active.status = 'processing'"));
  assert.ok(calls[2].sql.includes('active.locked_until > now()'));
  assert.match(calls[2].sql, /NOT \(q\.event_type = 'appointment_reminder' AND q\.status = 'pending' AND q\.available_at > now\(\)\)/);
  assert.deepEqual(calls[2].values, [20, 'tenant-0', 45, 'worker-ci']);
  assert.equal(calls.at(-1)?.sql, 'COMMIT');
});

test('failed central claim rolls back its transaction', async () => {
  const { client, calls } = fakeRegistryClient({ failClaim: true });
  const { claimCommunicationDispatchJobsWithClient } = await import('../src/communicationQueue');
  await assert.rejects(
    () => claimCommunicationDispatchJobsWithClient(client, 10, 'worker-ci'),
    /claim_failed/,
  );
  assert.equal(calls.at(-1)?.sql, 'ROLLBACK');
});

test('relay inserts central references before marking tenant outbox rows', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000001', channel: 'sms' as const, event_type: 'appointment_confirmation', quota_units: 2, provider_quota_units_reserved: 2 },
    { id: '00000000-0000-0000-0000-000000000002', channel: 'sms' as const, event_type: 'appointment_cancelled', quota_units: 1, provider_quota_units_reserved: 1 },
  ];
  const { db, calls } = fakeTenantDb(rows);
  const inserted: Array<{ tenantId: string; messageId: string; channel: string; quotaUnits: number }> = [];

  const count = await relayPendingCommunicationRows(db, 'tenant-a', async (tenantId, message) => {
    inserted.push({ tenantId, messageId: message.id, channel: message.channel, quotaUnits: message.quota_units });
    return null;
  });

  assert.equal(count.relayed, 2);
  assert.deepEqual(inserted, [
    { tenantId: 'tenant-a', messageId: rows[0].id, channel: 'sms', quotaUnits: 2 },
    { tenantId: 'tenant-a', messageId: rows[1].id, channel: 'sms', quotaUnits: 1 },
  ]);
  assert.match(calls[0].sql, /status = 'pending_dispatch'/);
  assert.match(calls[0].sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(calls[1].sql, /SET status = 'queued', dispatch_enqueued_at = now()/);
  assert.deepEqual(calls[1].values, [rows.map((row) => row.id)]);
});


test('relay blocks legacy WhatsApp Outbox rows without creating a central queue row', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000005', channel: 'whatsapp' as const,
      event_type: 'appointment_confirmation', quota_units: 1, provider_quota_units_reserved: 0 },
  ];
  const { db, calls } = fakeTenantDb(rows);
  let centralInsertCount = 0;
  const result = await relayPendingCommunicationRows(db, 'tenant-a', async () => {
    centralInsertCount++;
    return null;
  });
  assert.equal(result.relayed, 0);
  assert.equal(result.blocked.length, 1);
  assert.equal(result.blocked[0].blockedReason, 'provider_channel_not_supported');
  assert.equal(centralInsertCount, 0);
  assert.match(calls[1].sql, /SET status = 'blocked'/);
  assert.match(calls[1].sql, /provider_quota_period_start/);
});

test('relay queues eligible Outbox intent without checking or reserving quota', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000004', channel: 'sms' as const,
      event_type: 'appointment_confirmation', quota_units: 2, provider_quota_units_reserved: 0 },
  ];
  const { db, calls } = fakeTenantDb(rows);
  const count = await relayPendingCommunicationRows(db, 'tenant-a', async () => null);
  assert.equal(count.relayed, 1);
  assert.equal(count.blocked.length, 0);
  assert.ok(calls.some((call) => call.sql.includes("SET status = 'queued'")));
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
});

test('relay leaves tenant rows eligible when the central insert fails', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000003', channel: 'sms' as const, event_type: 'appointment_updated', quota_units: 1 },
  ];
  const { db, calls } = fakeTenantDb(rows);
  await assert.rejects(
    () => relayPendingCommunicationRows(db, 'tenant-a', async () => {
      throw new Error('registry temporarily unavailable');
    }),
    /registry temporarily unavailable/,
  );
  assert.equal(calls.length, 1, 'tenant dispatch marker must not be updated after a failed central insert');
});

test('relay does not issue central inserts or marker updates when no tenant messages are pending', async () => {
  const { db, calls } = fakeTenantDb([]);
  let centralInsertCount = 0;
  const count = await relayPendingCommunicationRows(db, 'tenant-a', async () => {
    centralInsertCount++;
    return null;
  });
  assert.equal(count.relayed, 0);
  assert.equal(count.blocked.length, 0);
  assert.equal(centralInsertCount, 0);
  assert.equal(calls.length, 1);
});

test('Worker lease exceeds the bounded Tenant DB cold-start readiness retry window', () => {
  assert.equal(COMMUNICATION_WORKER_LEASE_SECONDS, 120);
  assert.ok(COMMUNICATION_WORKER_LEASE_SECONDS > 45,
    'a 45-second lease leaves too little room for six connection attempts plus transaction processing');
});

test('provider inventory recovery respects sent history and explicit supplier billing evidence', () => {
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'accepted', providerBilledUnits: 2, providerBillingConfirmed: true, providerSentEver: false, outboxFound: true,
  }), 'consume', 'accepted can already be billable for a supplier such as Vibrate');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'failed', providerBilledUnits: 1, providerBillingConfirmed: true, providerSentEver: false, outboxFound: true,
  }), 'consume', 'a later failure must not release inventory already billed');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'failed', providerBilledUnits: 0, providerBillingConfirmed: true, providerSentEver: false, outboxFound: true,
  }), 'release', 'a definitive failure can release only with explicit zero-billing evidence');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'failed', providerBilledUnits: 0, providerBillingConfirmed: false, providerSentEver: false, outboxFound: true,
  }), 'retain', 'zero units without an explicit billing decision is unknown, not proof of no charge');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'failed', providerBilledUnits: 0, providerBillingConfirmed: false, providerSentEver: true, outboxFound: true,
  }), 'consume', 'a prior sent/delivered event remains consumption evidence after a later failure');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'rejected', providerBilledUnits: null, providerBillingConfirmed: false, providerSentEver: false, outboxFound: false,
  }), 'retain', 'missing Tenant evidence is ambiguous and must not release inventory');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'accepted', providerBilledUnits: 0, providerBillingConfirmed: false, providerSentEver: false, outboxFound: true,
  }), 'retain', 'accepted without billing evidence is not yet a settlement');
  assert.equal(resolveProviderInventoryReconciliation({
    providerStatus: 'delivered', providerBilledUnits: 0, providerBillingConfirmed: false, providerSentEver: false, outboxFound: false,
  }), 'consume', 'sent/delivered is sufficient consumption evidence even if Outbox was retained elsewhere');
});

test('communication retries only transient infrastructure errors with capped exponential backoff', () => {
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'ECONNRESET' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'ETIMEDOUT' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '40001' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '57P01' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '57P02' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '57P03' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'EAI_AGAIN' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'ENETUNREACH' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '08000' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '08003' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'invalid_phone' }), false);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'channel_not_entitled' }), false);
  assert.equal(isRetryableCommunicationInfrastructureError(new Error('unknown')), false);
  assert.equal(communicationRetryDelaySeconds(1), 300, 'the first central dispatch retry waits five minutes');
  assert.equal(communicationRetryDelaySeconds(2), 600);
  assert.equal(communicationRetryDelaySeconds(3), 900);
  assert.equal(communicationRetryDelaySeconds(4), 900, 'retry delay remains capped at 15 minutes');
});

function fakeSummaryClient(inserted = true) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('INSERT INTO public.platform_communication_summary_events')) {
        return { rows: inserted ? [{ event_key: values[1] }] : [], rowCount: inserted ? 1 : 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => {},
  };
  return { client: client as unknown as pg.PoolClient, calls };
}

test('central summary event ledger applies unknown and reservation deltas transactionally', async () => {
  const unknown = fakeSummaryClient();
  const communicationId = '00000000-0000-4000-8000-000000000001';
  assert.equal(await recordPlatformCommunicationSummaryEventWithClient(unknown.client, {
    tenantId: 'tenant-a', eventKey: 'communication:' + communicationId + ':unknown', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'provider_unknown',
  }), true);
  assert.equal(unknown.calls[1].values[2], communicationId,
    'communication-prefixed event keys persist their communication reference for retention');
  const unknownUpdate = unknown.calls.find((call) => call.sql.includes('SET unknown_count'));
  assert.deepEqual(unknownUpdate?.values, ['tenant-a', '2026-12-01', 'sms', 1]);
  assert.equal(unknown.calls.at(-1)?.sql, 'COMMIT');

  const resolved = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(resolved.client, {
    tenantId: 'tenant-a', eventKey: 'message-a:unknown-resolved', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'provider_unknown_resolved',
  });
  const resolvedUpdate = resolved.calls.find((call) => call.sql.includes('SET unknown_count'));
  assert.deepEqual(resolvedUpdate?.values, ['tenant-a', '2026-12-01', 'sms', -1]);

  const quota = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(quota.client, {
    tenantId: 'tenant-a', eventKey: 'message-b:quota-release', periodStart: '2026-12-01',
    channel: 'whatsapp', eventType: 'quota_released', units: 3,
  });
  const quotaUpdate = quota.calls.find((call) => call.sql.includes('SET provider_quota_units_reserved'));
  assert.deepEqual(quotaUpdate?.values, ['tenant-a', '2026-12-01', 'whatsapp', -3]);

  const supplier = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(supplier.client, {
    tenantId: 'tenant-a', eventKey: 'message-b:supplier-release', periodStart: '2026-12-01',
    channel: 'whatsapp', eventType: 'provider_released', units: 4,
  });
  const supplierUpdate = supplier.calls.find((call) => call.sql.includes('SET provider_units_reserved'));
  assert.deepEqual(supplierUpdate?.values, ['tenant-a', '2026-12-01', 'whatsapp', -4]);
});

test('central summary event ledger does not apply a duplicate event twice', async () => {
  const { client, calls } = fakeSummaryClient(false);
  assert.equal(await recordPlatformCommunicationSummaryEventWithClient(client, {
    tenantId: 'tenant-a', eventKey: 'message-a:created', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'created',
  }), false);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls[1].sql, /INSERT INTO public.platform_communication_summary_events/);
  assert.equal(calls.at(-1)?.sql, 'COMMIT');
});

test('cancelling an internally completed job decrements completed and increments cancelled', async () => {
  const { client, calls } = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(client, {
    tenantId: 'tenant-a', eventKey: 'job-a:superseded-after-provider-readiness', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'queue_cancelled_completed',
  });
  const cancelled = calls.find((call) => call.sql.includes('SET queue_cancelled_count'));
  assert.deepEqual(cancelled?.values, ['tenant-a', '2026-12-01', 'sms', 1]);
  const completed = calls.find((call) => call.sql.includes('SET queue_completed_count'));
  assert.deepEqual(completed?.values, ['tenant-a', '2026-12-01', 'sms', -1]);
});

test('blocking a queue job updates only the central queue gauge, not the Outbox count', async () => {
  const { client, calls } = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(client, {
    tenantId: 'tenant-a', eventKey: 'job-a:blocked', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'queue_blocked',
  });
  const queueBlocked = calls.find((call) => call.sql.includes('SET queue_blocked_count'));
  assert.deepEqual(queueBlocked?.values, ['tenant-a', '2026-12-01', 'sms', 1]);
  const processing = calls.find((call) => call.sql.includes('SET queue_processing_count'));
  assert.deepEqual(processing?.values, ['tenant-a', '2026-12-01', 'sms', -1]);
  assert.equal(calls.some((call) => call.sql.includes('SET blocked_count')), false);
});

test('superseding a failed or blocked pre-provider job removes its old queue gauge', async () => {
  for (const [eventType, counter] of [
    ['queue_cancelled_failed', 'queue_failed_count'],
    ['queue_cancelled_blocked', 'queue_blocked_count'],
  ] as const) {
    const { client, calls } = fakeSummaryClient();
    await recordPlatformCommunicationSummaryEventWithClient(client, {
      tenantId: 'tenant-a', eventKey: 'job-a:' + eventType, periodStart: '2026-12-01',
      channel: 'sms', eventType,
    });
    const cancelled = calls.find((call) => call.sql.includes('SET queue_cancelled_count'));
    assert.deepEqual(cancelled?.values, ['tenant-a', '2026-12-01', 'sms', 1]);
    const prior = calls.find((call) => call.sql.includes('SET ' + counter));
    assert.deepEqual(prior?.values, ['tenant-a', '2026-12-01', 'sms', -1]);
  }
});

test('manual queue requeue moves one job from failed back to pending', async () => {
  const { client, calls } = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(client, {
    tenantId: 'tenant-a', eventKey: 'job-a:manual-requeue', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'queue_requeued',
  });
  const failed = calls.find((call) => call.sql.includes('SET queue_failed_count'));
  assert.deepEqual(failed?.values, ['tenant-a', '2026-12-01', 'sms', -1]);
  const pending = calls.find((call) => call.sql.includes('SET queue_pending_count'));
  assert.deepEqual(pending?.values, ['tenant-a', '2026-12-01', 'sms', 1]);
});

test('central queue failure summary updates queue gauge and retains error diagnostics', async () => {
  const { client, calls } = fakeSummaryClient();
  await recordPlatformCommunicationSummaryEventWithClient(client, {
    tenantId: 'tenant-a', eventKey: 'job-a:failed', periodStart: '2026-12-01',
    channel: 'sms', eventType: 'queue_failed', attemptCount: 2, errorCode: 'ETIMEDOUT',
  });
  const failedUpdate = calls.find((call) => call.sql.includes('SET queue_failed_count'));
  assert.deepEqual(failedUpdate?.values, ['tenant-a', '2026-12-01', 'sms', 1]);
  const processingUpdate = calls.find((call) => call.sql.includes('SET queue_processing_count'));
  assert.deepEqual(processingUpdate?.values, ['tenant-a', '2026-12-01', 'sms', -1]);
  assert.ok(calls.some((call) => call.sql.includes('max_failed_attempts')));
});


