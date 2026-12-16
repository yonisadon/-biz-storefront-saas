import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { claimCommunicationDispatchJobsWithClient } from '../src/communicationQueue';
import { recordProviderInventoryMovementWithClient, reserveProviderInventoryWithClient, settleProviderInventoryReservationWithClient } from '../src/communicationInventory';
import { measureSms } from '../src/smsTemplates';
import { calculateVibrateSmsUnits } from '../src/vibrateSms';

test('central communication queue claims fairly, leases jobs and recovers expired leases', async () => {
  const connectionString = process.env.APP_DATABASE_URL;
  if (!connectionString) throw new Error('APP_DATABASE_URL is required for communication queue integration tests');
  const pool = new pg.Pool({ connectionString });
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  const tenantAJob1 = randomUUID();
  const tenantAJob2 = randomUUID();
  const tenantBJob1 = randomUUID();
  const ids = [tenantA, tenantB, tenantC];
  let inventoryAccountId: string | null = null;
  let raceInventoryAccountId: string | null = null;
  let retainedCommunicationId: string | null = null;
  let testError: unknown = null;
  let cleanupError: unknown = null;

  try {
    // The migration deliberately leaves Vibrate disabled. Enable it only in
    // this disposable integration-test database so inventory routing can be
    // exercised without credentials, network calls or real provider sends.
    await pool.query(
      `UPDATE public.platform_communication_providers
          SET enabled = true, supported_channels = ARRAY['sms']::text[]
        WHERE provider_code = 'vibrate'`,
    );
    await pool.query(
      `INSERT INTO public.businesses (id, slug, name)
       VALUES ($1, $2, 'Communication Queue Integration A'),
              ($3, $4, 'Communication Queue Integration B'),
              ($5, $6, 'Communication Queue Integration C')`,
      [tenantA, 'queue-a-' + tenantA.slice(0, 8), tenantB, 'queue-b-' + tenantB.slice(0, 8), tenantC, 'queue-c-' + tenantC.slice(0, 8)],
    );
    const inventoryAccount = await pool.query(
      `INSERT INTO public.platform_communication_provider_accounts
         (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
       VALUES ('vibrate', 'sms', 'Queue deletion retention test', $1, true, 'vibrate_256_chars')
       RETURNING id`,
      ['queue-test-' + randomUUID()],
    );
    inventoryAccountId = inventoryAccount.rows[0].id as string;
    await pool.query(
      `INSERT INTO public.platform_communication_provider_tenant_routes
         (tenant_id, channel, account_id, enabled)
       VALUES ($1, 'sms', $2, true)`,
      [tenantA, inventoryAccountId],
    );
    await pool.query(
      `INSERT INTO public.platform_communication_provider_inventory_events
         (account_id, tenant_id, event_type, idempotency_key, units,
          available_delta, purchased_delta, reason)
       VALUES ($1, $2::uuid, 'opening_balance', 'queue-retention-opening-' || $2::uuid::text, 77, 77, 77,
               'Integration test inventory retained after business deletion')`,
      [inventoryAccountId, tenantA],
    );
    // Topic 5.2: provider/account disable uses the same advisory-lock key
    // as the Worker. An admin disable must not win between the final fresh
    // account check and the provider request.
    const dispatchLockOwner = await pool.connect();
    const adminDisableClient = await pool.connect();
    try {
      await dispatchLockOwner.query(
        'SELECT pg_advisory_lock(hashtextextended($1::text, 0))',
        [inventoryAccountId],
      );
      const blockedDisable = await adminDisableClient.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) AS locked',
        [inventoryAccountId],
      );
      assert.equal(blockedDisable.rows[0]?.locked, false,
        'admin account disable must wait while a Worker owns the account dispatch lock');
      await dispatchLockOwner.query(
        'SELECT pg_advisory_unlock(hashtextextended($1::text, 0))',
        [inventoryAccountId],
      );
      await adminDisableClient.query('BEGIN');
      const allowedDisable = await adminDisableClient.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) AS locked',
        [inventoryAccountId],
      );
      assert.equal(allowedDisable.rows[0]?.locked, true,
        'admin account disable may acquire the shared lock after the Worker releases it');
      await adminDisableClient.query('COMMIT');
    } finally {
      await adminDisableClient.query('ROLLBACK').catch(() => {});
      await dispatchLockOwner.query(
        'SELECT pg_advisory_unlock(hashtextextended($1::text, 0))',
        [inventoryAccountId],
      ).catch(() => {});
      dispatchLockOwner.release();
      adminDisableClient.release();
    }

    const routeTestCommunicationId = randomUUID();
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending')`,
      [tenantA, routeTestCommunicationId],
    );
    const inventoryClient = await pool.connect();
    try {
      const reservation = await reserveProviderInventoryWithClient(inventoryClient, {
        channel: 'sms',
        tenantId: tenantA,
        communicationId: routeTestCommunicationId,
        idempotencyKey: 'tenant-route-reserve-' + routeTestCommunicationId,
        btimeQuotaUnits: 1,
        messageLength: 120,
      });
      assert.equal(reservation.reserved, true,
        'the tenant-specific provider sub-account route must be used for this business');
      if (reservation.reserved) {
        assert.equal(reservation.accountId, inventoryAccountId,
          'the reservation must use the exact account assigned to the business');
        const released = await settleProviderInventoryReservationWithClient(inventoryClient, {
          accountId: reservation.accountId,
          tenantId: tenantA,
          communicationId: routeTestCommunicationId,
          idempotencyKey: 'tenant-route-release-' + routeTestCommunicationId,
          units: reservation.units,
          outcome: 'release',
        });
        assert.equal(released.applied, true, 'integration test reservation must be released exactly once');
        const periodEvidence = await pool.query(
          `SELECT event_type, communication_period_start
             FROM public.platform_communication_provider_inventory_events
            WHERE tenant_id = $1 AND communication_id = $2
              AND event_type IN ('reserve', 'release')
            ORDER BY created_at, id`,
          [tenantA, routeTestCommunicationId],
        );
        assert.equal(periodEvidence.rowCount, 2, 'reservation and release movements must both be written');
        assert.ok(periodEvidence.rows[0].communication_period_start,
          'inventory reservation must persist the communication cohort month');
        assert.equal(String(periodEvidence.rows[0].communication_period_start),
          String(periodEvidence.rows[1].communication_period_start),
          'settlement must inherit the original reservation month');
      }
      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'completed', completed_at = now()
          WHERE tenant_id = $1 AND communication_id = $2`,
        [tenantA, routeTestCommunicationId],
      );
    } finally {
      inventoryClient.release();
    }
    // Topic 5.1: run the same message through BTime quota measurement,
    // Vibrate's inventory policy, the central reservation ledger and the
    // adapter's billing calculation. No credentials or provider request occur.
    const mappingCommunicationId = randomUUID();
    const mappingMessage = 'א'.repeat(257);
    const mappingBTime = measureSms(mappingMessage);
    const mappingVibrateUnits = calculateVibrateSmsUnits(mappingMessage);
    assert.equal(mappingBTime.units, 4);
    assert.equal(mappingVibrateUnits, 2);
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending')`,
      [tenantA, mappingCommunicationId],
    );
    const mappingClient = await pool.connect();
    try {
      const mappingReservation = await reserveProviderInventoryWithClient(mappingClient, {
        channel: 'sms',
        tenantId: tenantA,
        communicationId: mappingCommunicationId,
        idempotencyKey: 'unit-mapping-reserve-' + mappingCommunicationId,
        btimeQuotaUnits: mappingBTime.units,
        messageLength: Array.from(mappingMessage.trim()).length,
      });
      assert.equal(mappingReservation.reserved, true);
      if (mappingReservation.reserved) {
        assert.equal(mappingReservation.accountId, inventoryAccountId);
        assert.equal(mappingReservation.units, mappingVibrateUnits,
          'central inventory must reserve the exact number of units returned by the Vibrate billing calculation');
        const movement = await pool.query(
          `SELECT units FROM public.platform_communication_provider_inventory_events
            WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3 AND event_type = 'reserve'`,
          [inventoryAccountId, tenantA, mappingCommunicationId],
        );
        assert.equal(Number(movement.rows[0]?.units), mappingVibrateUnits);
        await settleProviderInventoryReservationWithClient(mappingClient, {
          accountId: mappingReservation.accountId,
          tenantId: tenantA,
          communicationId: mappingCommunicationId,
          idempotencyKey: 'unit-mapping-release-' + mappingCommunicationId,
          units: mappingVibrateUnits,
          outcome: 'release',
        });
      }
    } finally {
      mappingClient.release();
    }
    await pool.query(
      `UPDATE public.platform_communication_dispatch_queue
          SET status = 'completed', completed_at = now()
        WHERE tenant_id = $1 AND communication_id = $2`,
      [tenantA, mappingCommunicationId],
    );

    // Topic 5.3 Fault Injection: simulate a process stop immediately after
    // the internal provider reservation commits, before its account reference
    // is attached to the central queue row. A recovered Worker must discover
    // and reuse that same reservation instead of reserving a second time.
    const crashRecoveryCommunicationId = randomUUID();
    const crashRecoveryKey = 'crash-recovery-reserve-' + crashRecoveryCommunicationId;
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'processing')`,
      [tenantA, crashRecoveryCommunicationId],
    );
    const crashClients = await Promise.all([pool.connect(), pool.connect()]);
    try {
      const firstAttempt = await reserveProviderInventoryWithClient(crashClients[0], {
        channel: 'sms',
        tenantId: tenantA,
        communicationId: crashRecoveryCommunicationId,
        idempotencyKey: crashRecoveryKey,
        btimeQuotaUnits: 4,
        messageLength: 257,
      });
      assert.equal(firstAttempt.reserved, true);
      if (!firstAttempt.reserved) throw new Error('fault-injection initial reservation unexpectedly failed');

      // No queue pointer was written: this is the crash boundary under test.
      // Change the business route before recovery. The in-flight message must
      // still reuse the account that originally reserved it, not the new route.
      const alternateRouteAccount = await pool.query(
        `INSERT INTO public.platform_communication_provider_accounts
           (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
         VALUES ('vibrate', 'sms', 'Alternate route during crash recovery', $1, true, 'vibrate_256_chars')
         RETURNING id`,
        ['queue-crash-alternate-' + randomUUID()],
      );
      const alternateRouteAccountId = alternateRouteAccount.rows[0].id as string;
      await pool.query(
        `UPDATE public.platform_communication_provider_tenant_routes
            SET account_id = $2, enabled = true, updated_at = now()
          WHERE tenant_id = $1 AND channel = 'sms'`,
        [tenantA, alternateRouteAccountId],
      );
      const recoveredAttempt = await reserveProviderInventoryWithClient(crashClients[1], {
        channel: 'sms',
        tenantId: tenantA,
        communicationId: crashRecoveryCommunicationId,
        idempotencyKey: crashRecoveryKey,
        btimeQuotaUnits: 4,
        messageLength: 257,
      });
      assert.equal(recoveredAttempt.reserved, true);
      if (!recoveredAttempt.reserved) throw new Error('fault-injection reservation was not recovered');
      assert.equal(recoveredAttempt.duplicate, true);
      assert.equal(recoveredAttempt.accountId, firstAttempt.accountId);
      assert.equal(recoveredAttempt.units, firstAttempt.units);

      const recoveredMovements = await pool.query(
        `SELECT count(*)::int AS count
           FROM public.platform_communication_provider_inventory_events
          WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3 AND event_type = 'reserve'`,
        [firstAttempt.accountId, tenantA, crashRecoveryCommunicationId],
      );
      assert.equal(Number(recoveredMovements.rows[0].count), 1,
        'recovery after a crash must reuse the one original reserve movement');
      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET provider_account_id = $3, provider_inventory_reserved_units = $4,
                provider_inventory_reservation_key = $5
          WHERE tenant_id = $1 AND communication_id = $2`,
        [tenantA, crashRecoveryCommunicationId, recoveredAttempt.accountId, recoveredAttempt.units, crashRecoveryKey],
      );
      await settleProviderInventoryReservationWithClient(crashClients[1], {
        accountId: recoveredAttempt.accountId,
        tenantId: tenantA,
        communicationId: crashRecoveryCommunicationId,
        idempotencyKey: crashRecoveryKey + ':release',
        units: recoveredAttempt.units,
        outcome: 'release',
      });
      await pool.query(
        `UPDATE public.platform_communication_provider_tenant_routes
            SET account_id = $2, enabled = true, updated_at = now()
          WHERE tenant_id = $1 AND channel = 'sms'`,
        [tenantA, inventoryAccountId],
      );
      await pool.query(
        'DELETE FROM public.platform_communication_provider_accounts WHERE id = $1',
        [alternateRouteAccountId],
      );
    } finally {
      crashClients.forEach((client) => client.release());
    }
    await pool.query(
      `UPDATE public.platform_communication_dispatch_queue
          SET status = 'completed', completed_at = now(), provider_inventory_reserved_units = 0
        WHERE tenant_id = $1 AND communication_id = $2`,
      [tenantA, crashRecoveryCommunicationId],
    );

    // Two independent Workers racing for the final unit must serialize on the
    // provider account row. Exactly one communication may reserve that unit.
    const raceAccount = await pool.query(
      `INSERT INTO public.platform_communication_provider_accounts
         (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
       VALUES ('vibrate', 'sms', 'Concurrent inventory race test', $1, true, 'vibrate_256_chars')
       RETURNING id`,
      ['queue-race-' + randomUUID()],
    );
    raceInventoryAccountId = raceAccount.rows[0].id as string;
    await pool.query(
      `INSERT INTO public.platform_communication_provider_tenant_routes
         (tenant_id, channel, account_id, enabled)
       VALUES ($1, 'sms', $2, true)`,
      [tenantB, raceInventoryAccountId],
    );
    await pool.query(
      `INSERT INTO public.platform_communication_provider_inventory_events
         (account_id, tenant_id, event_type, idempotency_key, units,
          available_delta, purchased_delta, reason)
       VALUES ($1, $2::uuid, 'opening_balance', 'queue-race-opening-' || $2::uuid::text, 1, 1, 1,
               'Single unit for concurrent reservation integration test')`,
      [raceInventoryAccountId, tenantB],
    );
    const immutableMovement = await pool.query(
      `SELECT id FROM public.platform_communication_provider_inventory_events
        WHERE account_id = $1 AND idempotency_key = 'queue-race-opening-' || $2::uuid::text`,
      [raceInventoryAccountId, tenantB],
    );
    assert.equal(immutableMovement.rowCount, 1);
    await assert.rejects(
      pool.query(
        `UPDATE public.platform_communication_provider_inventory_events
            SET reason = 'attempted history rewrite' WHERE id = $1`,
        [immutableMovement.rows[0].id],
      ),
      /platform_communication_inventory_ledger_immutable/,
      'inventory history must reject UPDATE even when the cached balance would not change',
    );
    await assert.rejects(
      pool.query(
        `DELETE FROM public.platform_communication_provider_inventory_events WHERE id = $1`,
        [immutableMovement.rows[0].id],
      ),
      /platform_communication_inventory_ledger_immutable/,
      'inventory history must reject DELETE',
    );
    const immutableMovementAfter = await pool.query(
      `SELECT reason FROM public.platform_communication_provider_inventory_events WHERE id = $1`,
      [immutableMovement.rows[0].id],
    );
    assert.equal(immutableMovementAfter.rows[0].reason,
      'Single unit for concurrent reservation integration test',
      'failed attempts to rewrite history must leave the original movement intact');

    const raceCommunicationIds = [randomUUID(), randomUUID()];
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending'),
              ($1, $3, 'sms', 'appointment_confirmation', 'pending')`,
      [tenantB, ...raceCommunicationIds],
    );
    const raceClients = await Promise.all([pool.connect(), pool.connect()]);
    let raceResults: Awaited<ReturnType<typeof reserveProviderInventoryWithClient>>[];
    try {
      raceResults = await Promise.all(raceClients.map((client, index) =>
        reserveProviderInventoryWithClient(client, {
          channel: 'sms',
          tenantId: tenantB,
          communicationId: raceCommunicationIds[index],
          idempotencyKey: 'queue-race-reserve-' + raceCommunicationIds[index],
          btimeQuotaUnits: 1,
          messageLength: 100,
        }),
      ));
    } finally {
      raceClients.forEach((client) => client.release());
    }
    assert.equal(raceResults.filter((result) => result.reserved).length, 1,
      'only one concurrent communication may reserve the final provider inventory unit');
    assert.equal(raceResults.filter((result) => !result.reserved && result.reason === 'insufficient_inventory').length, 1,
      'the losing concurrent reservation must receive insufficient_inventory');
    const raceBalance = await pool.query(
      `SELECT available_units, reserved_units, consumed_units
         FROM public.platform_communication_provider_accounts WHERE id = $1`,
      [raceInventoryAccountId],
    );
    assert.equal(Number(raceBalance.rows[0].available_units), 0,
      'concurrent reservation must not make available inventory negative');
    assert.equal(Number(raceBalance.rows[0].reserved_units), 1,
      'the single available unit must be reserved exactly once');
    const raceMovements = await pool.query(
      `SELECT count(*)::int AS count
         FROM public.platform_communication_provider_inventory_events
        WHERE account_id = $1 AND event_type = 'reserve'`,
      [raceInventoryAccountId],
    );
    assert.equal(Number(raceMovements.rows[0].count), 1,
      'the concurrent race must append exactly one reservation movement');

    // The database trigger is a final guard even if an internal caller attempts
    // to bypass the reservation service and append a negative-balance movement.
    await assert.rejects(
      pool.query(
        `INSERT INTO public.platform_communication_provider_inventory_events
           (account_id, tenant_id, event_type, idempotency_key, units,
            available_delta, reason)
         VALUES ($1, $2, 'debit', 'queue-race-negative-guard', 1, -1,
                 'Must be rejected because no available inventory remains')`,
        [raceInventoryAccountId, tenantB],
      ),
      /provider_inventory_balance_would_be_negative|check constraint/i,
    );
    const afterNegativeGuard = await pool.query(
      `SELECT available_units, reserved_units
         FROM public.platform_communication_provider_accounts WHERE id = $1`,
      [raceInventoryAccountId],
    );
    assert.equal(Number(afterNegativeGuard.rows[0].available_units), 0,
      'rejected negative movement must leave available inventory unchanged');
    assert.equal(Number(afterNegativeGuard.rows[0].reserved_units), 1,
      'rejected negative movement must leave the active reservation unchanged');

    // An admin debit and a Worker reservation must serialize on the same
    // provider-account row. Whichever wins first, the other must not drive
    // available inventory below zero.
    const adminRaceAccount = await pool.query(
      `INSERT INTO public.platform_communication_provider_accounts
         (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
       VALUES ('vibrate', 'sms', 'Admin debit vs worker reservation race', $1, true, 'vibrate_256_chars')
       RETURNING id`,
      ['queue-admin-race-' + randomUUID()],
    );
    const adminRaceAccountId = adminRaceAccount.rows[0].id as string;
    await pool.query(
      `INSERT INTO public.platform_communication_provider_tenant_routes
         (tenant_id, channel, account_id, enabled)
       VALUES ($1, 'sms', $2, true)`,
      [tenantC, adminRaceAccountId],
    );
    await pool.query(
      `INSERT INTO public.platform_communication_provider_inventory_events
         (account_id, event_type, idempotency_key, units, available_delta, purchased_delta, reason)
       VALUES ($1, 'opening_balance', 'queue-admin-race-opening', 4, 4, 4,
               'Four units for admin debit concurrency integration test')`,
      [adminRaceAccountId],
    );
    const adminRaceCommunicationId = randomUUID();
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending')`,
      [tenantC, adminRaceCommunicationId],
    );
    const adminRaceClients = await Promise.all([pool.connect(), pool.connect()]);
    let adminRaceReservation: Awaited<ReturnType<typeof reserveProviderInventoryWithClient>>;
    let adminRaceDebit: { applied: boolean } | null = null;
    let adminRaceDebitError: unknown = null;
    try {
      const [reservationOutcome, debitOutcome] = await Promise.all([
        reserveProviderInventoryWithClient(adminRaceClients[0], {
          channel: 'sms', tenantId: tenantC, communicationId: adminRaceCommunicationId,
          idempotencyKey: 'queue-admin-race-reserve', btimeQuotaUnits: 4, messageLength: 769,
        }).then((value) => ({ ok: true as const, value })),
        recordProviderInventoryMovementWithClient(adminRaceClients[1], {
          accountId: adminRaceAccountId, eventType: 'debit', idempotencyKey: 'queue-admin-race-debit',
          units: 1, reason: 'Concurrent admin stock correction test',
          metadata: { actor_email: 'integration-test@example.invalid' },
        }).then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ]);
      adminRaceReservation = reservationOutcome.value;
      if (debitOutcome.ok) adminRaceDebit = debitOutcome.value;
      else adminRaceDebitError = debitOutcome.error;
    } finally {
      adminRaceClients.forEach((client) => client.release());
    }
    assert.ok(adminRaceDebit || adminRaceDebitError,
      'admin debit must either apply first or be rejected after the Worker reservation');
    if (adminRaceDebit?.applied) {
      assert.equal(adminRaceReservation.reserved, false,
        'if admin debit wins, the Worker must observe insufficient inventory');
      if (!adminRaceReservation.reserved) assert.equal(adminRaceReservation.reason, 'insufficient_inventory');
    } else {
      assert.equal(adminRaceDebitError instanceof Error &&
        /provider_inventory_balance_would_be_negative|check constraint/i.test(adminRaceDebitError.message), true,
        'if Worker reservation wins, admin debit must be rejected by the balance guard');
      assert.equal(adminRaceReservation.reserved, true,
        'if admin debit loses, Worker must retain the four-unit reservation');
    }
    const adminRaceBalance = await pool.query(
      `SELECT available_units, reserved_units
         FROM public.platform_communication_provider_accounts WHERE id = $1`,
      [adminRaceAccountId],
    );
    assert.ok(Number(adminRaceBalance.rows[0].available_units) >= 0,
      'admin debit and Worker reservation must never create negative available inventory');
    assert.ok(Number(adminRaceBalance.rows[0].reserved_units) >= 0,
      'admin debit and Worker reservation must never create negative reserved inventory');
    await pool.query(
      `UPDATE public.platform_communication_dispatch_queue
          SET status = 'completed', completed_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND communication_id = $2`,
      [tenantC, adminRaceCommunicationId],
    );
    // Keep inventory ledger fixtures: the ledger is intentionally immutable.
    await pool.query(
      `DELETE FROM public.platform_communication_provider_tenant_routes WHERE account_id = $1`,
      [adminRaceAccountId],
    );
    // Provider account and its historical events remain in this disposable test schema.

    // Verify same-message idempotency under concurrent calls, including
    // conflicting attempt keys. Add enough stock so the test detects duplicate
    // reservations by communication identity rather than merely exhausting stock.
    await pool.query(
      `INSERT INTO public.platform_communication_provider_inventory_events
         (account_id, tenant_id, event_type, idempotency_key, units,
          available_delta, purchased_delta, reason)
       VALUES ($1, $2::uuid, 'opening_balance', 'queue-race-extra-opening-' || $2::uuid::text, 4, 4, 4,
               'Additional stock for same-message idempotency race test')`,
      [raceInventoryAccountId, tenantB],
    );
    const sameCommunicationId = randomUUID();
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending')`,
      [tenantB, sameCommunicationId],
    );
    const sameKey = 'queue-race-same-key-' + sameCommunicationId;
    const sameKeyClients = await Promise.all([pool.connect(), pool.connect()]);
    let sameKeyResults: Awaited<ReturnType<typeof reserveProviderInventoryWithClient>>[];
    try {
      sameKeyResults = await Promise.all(sameKeyClients.map((client) =>
        reserveProviderInventoryWithClient(client, {
          channel: 'sms', tenantId: tenantB, communicationId: sameCommunicationId,
          idempotencyKey: sameKey, btimeQuotaUnits: 1, messageLength: 100,
        }),
      ));
    } finally {
      sameKeyClients.forEach((client) => client.release());
    }
    assert.equal(sameKeyResults.filter((result) => result.reserved).length, 2,
      'concurrent same-key retries must both resolve to the same active reservation');
    assert.equal(sameKeyResults.filter((result) => result.reserved && result.duplicate).length, 1,
      'exactly one concurrent same-key retry must be identified as a duplicate');
    const sameKeyMovementCount = await pool.query(
      `SELECT count(*)::int AS count
         FROM public.platform_communication_provider_inventory_events
        WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3 AND event_type = 'reserve'`,
      [raceInventoryAccountId, tenantB, sameCommunicationId],
    );
    assert.equal(Number(sameKeyMovementCount.rows[0].count), 1,
      'same-key concurrent retries must append only one reserve movement');
    const sameKeyReservation = sameKeyResults.find((result) => result.reserved);
    assert.ok(sameKeyReservation?.reserved);
    const releaseClient = await pool.connect();
    try {
      const released = await settleProviderInventoryReservationWithClient(releaseClient, {
        accountId: raceInventoryAccountId,
        tenantId: tenantB,
        communicationId: sameCommunicationId,
        idempotencyKey: 'queue-race-same-key-release-' + sameCommunicationId,
        units: 1,
        outcome: 'release',
      });
      assert.equal(released.applied, true, 'same-message reservation must be released before the explicit retry test');
    } finally {
      releaseClient.release();
    }

    const differentKeyClients = await Promise.all([pool.connect(), pool.connect()]);
    const differentKeyResults = await Promise.all(differentKeyClients.map((client, index) =>
      reserveProviderInventoryWithClient(client, {
        channel: 'sms', tenantId: tenantB, communicationId: sameCommunicationId,
        idempotencyKey: 'queue-race-different-key-' + index + '-' + sameCommunicationId,
        btimeQuotaUnits: 1, messageLength: 100,
      }).then((value) => ({ value }), (error: unknown) => ({ error })),
    ));
    differentKeyClients.forEach((client) => client.release());
    assert.equal(differentKeyResults.filter((result) => 'value' in result && result.value.reserved).length, 1,
      'only one different-key concurrent retry may reserve a released communication again');
    assert.equal(differentKeyResults.filter((result) => 'error' in result &&
      String((result as { error: unknown }).error).includes('provider_inventory_idempotency_conflict')).length, 1,
      'the competing different-key attempt must be rejected as an idempotency conflict');
    const sameCommunicationMovements = await pool.query(
      `SELECT event_type, idempotency_key
         FROM public.platform_communication_provider_inventory_events
        WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3
          AND event_type IN ('reserve', 'release')
        ORDER BY created_at, id`,
      [raceInventoryAccountId, tenantB, sameCommunicationId],
    );
    assert.equal(sameCommunicationMovements.rows.filter((row) => row.event_type === 'reserve').length, 2,
      'the communication must have one original reservation and one explicit post-release retry');
    assert.equal(sameCommunicationMovements.rows.filter((row) => row.event_type === 'release').length, 1,
      'the original reservation must be released exactly once');

    // Keep these inventory-only fixtures out of the later fairness/lease test.
    await pool.query(
      `UPDATE public.platform_communication_dispatch_queue
          SET status = 'completed', completed_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])`,
      [tenantB, [...raceCommunicationIds, sameCommunicationId]],
    );

    await pool.query(
      `UPDATE public.platform_communication_relay_state
          SET last_tenant_id = NULL, last_dispatched_tenant_id = NULL
        WHERE id = 1`,
    );
    await pool.query(
      `INSERT INTO public.platform_communication_relay_wakeups (tenant_id, generation)
       VALUES ($1, 1)`,
      [tenantA],
    );
    await pool.query(
      `INSERT INTO public.platform_communication_relay_wakeups (tenant_id, generation)
       VALUES ($1, 1)
       ON CONFLICT (tenant_id) DO UPDATE
         SET generation = public.platform_communication_relay_wakeups.generation + 1`,
      [tenantA],
    );
    const wakeupGeneration = await pool.query(
      `SELECT generation FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1`,
      [tenantA],
    );
    assert.equal(Number(wakeupGeneration.rows[0].generation), 2,
      'a concurrent wakeup must increment the generation rather than disappear');
    const staleWakeupDelete = await pool.query(
      `DELETE FROM public.platform_communication_relay_wakeups
        WHERE tenant_id = $1 AND generation = 1`,
      [tenantA],
    );
    assert.equal(staleWakeupDelete.rowCount, 0,
      'an older relay generation must not delete a newer wakeup');
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, priority)
       VALUES
         ($1, $3::uuid, 'sms', 'appointment_confirmation', 5),
         ($1, $4::uuid, 'sms', 'appointment_updated', 10),
         ($2, $5, 'whatsapp', 'appointment_cancelled', 20)`,
      [tenantA, tenantB, tenantAJob1, tenantAJob2, tenantBJob1],
    );

    const client = await pool.connect();
    try {
      const firstBatch = await claimCommunicationDispatchJobsWithClient(client, 2, 'integration-worker-1', 30);
      assert.equal(firstBatch.length, 2, 'a batch must claim one job from each eligible tenant');
      assert.equal(new Set(firstBatch.map((job) => job.tenant_id)).size, 2,
        'one busy tenant must not occupy the entire first batch');
      assert.ok(firstBatch.every((job) => job.attempt_count === 1));
      const firstIds = firstBatch.map((job) => job.communication_id);
      assert.ok(firstIds.includes(tenantAJob1) || firstIds.includes(tenantAJob2));
      assert.ok(firstIds.includes(tenantBJob1));

      const secondBatch = await claimCommunicationDispatchJobsWithClient(client, 2, 'integration-worker-2', 30);
      assert.equal(secondBatch.length, 0,
        'a tenant with an unexpired processing lease must not receive another in-flight job');

      const expiredId = firstBatch.find((job) => job.tenant_id === tenantA)!.id;
      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET locked_until = now() - interval '1 second'
          WHERE id = $1`,
        [expiredId],
      );
      const recovered = await claimCommunicationDispatchJobsWithClient(client, 1, 'integration-worker-3', 30);
      assert.equal(recovered.length, 1, 'expired processing lease must be reclaimable');
      assert.equal(recovered[0].id, expiredId);
      assert.equal(recovered[0].attempt_count, 2, 'lease recovery must increment the attempt counter');

      const ownership = await pool.query(
        `SELECT status, locked_by, attempt_count
           FROM public.platform_communication_dispatch_queue
          WHERE id = $1`,
        [expiredId],
      );
      assert.equal(ownership.rows[0].status, 'processing');
      assert.equal(ownership.rows[0].locked_by, 'integration-worker-3');
      assert.equal(Number(ownership.rows[0].attempt_count), 2);

      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'completed', locked_by = NULL, locked_until = NULL
          WHERE id = $1`,
        [expiredId],
      );
      const nextTenantABatch = await claimCommunicationDispatchJobsWithClient(client, 2, 'integration-worker-4', 30);
      assert.equal(nextTenantABatch.length, 1,
        'the next event for a tenant becomes claimable only after its active lease is completed');
      assert.equal(nextTenantABatch[0].tenant_id, tenantA);
      assert.equal(nextTenantABatch[0].communication_id, tenantAJob1 === firstBatch.find((job) => job.tenant_id === tenantA)!.communication_id ? tenantAJob2 : tenantAJob1);

      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'completed', locked_by = NULL, locked_until = NULL
          WHERE tenant_id = $1 AND communication_id = $2`,
        [tenantB, tenantBJob1],
      );
      const capacityWaitId = randomUUID();
      await pool.query(
        `INSERT INTO public.platform_communication_dispatch_queue
           (tenant_id, communication_id, channel, event_type, status, attempt_count,
            capacity_attempt_count, available_at)
         VALUES ($1, $2, 'sms', 'appointment_confirmation', 'waiting_for_capacity',
                 1, 2, now() - interval '1 second')`,
        [tenantB, capacityWaitId],
      );
      const capacityClaim = await claimCommunicationDispatchJobsWithClient(client, 1, 'capacity-worker', 30);
      assert.equal(capacityClaim.length, 1);
      assert.equal(capacityClaim[0].communication_id, capacityWaitId);
      assert.equal(capacityClaim[0].previous_status, 'waiting_for_capacity');
      assert.equal(capacityClaim[0].attempt_count, 1,
        'capacity waits must not consume technical retry attempts');
      assert.equal(capacityClaim[0].capacity_attempt_count, 2,
        'capacity wait count is maintained separately from technical attempts');
      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'waiting_for_capacity',
                capacity_attempt_count = capacity_attempt_count + 1,
                available_at = now() + interval '10 minutes',
                locked_by = NULL, locked_until = NULL
          WHERE id = $1 AND status = 'processing' AND locked_by = 'capacity-worker'`,
        [capacityClaim[0].id],
      );
      const deferredCapacity = await pool.query(
        `SELECT status, attempt_count, capacity_attempt_count,
                available_at > now() AS scheduled_in_future
           FROM public.platform_communication_dispatch_queue WHERE id = $1`,
        [capacityClaim[0].id],
      );
      assert.equal(deferredCapacity.rows[0].status, 'waiting_for_capacity');
      assert.equal(Number(deferredCapacity.rows[0].attempt_count), 1);
      assert.equal(Number(deferredCapacity.rows[0].capacity_attempt_count), 3);
      assert.equal(deferredCapacity.rows[0].scheduled_in_future, true,
        'capacity retry must be delayed through available_at, not polled every minute');

      const newerPendingId = randomUUID();
      await pool.query(
        `INSERT INTO public.platform_communication_dispatch_queue
           (tenant_id, communication_id, channel, event_type, status, available_at)
         VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending', now())`,
        [tenantB, newerPendingId],
      );
      const blockedByOlderWait = await claimCommunicationDispatchJobsWithClient(client, 1, 'fifo-worker', 30);
      assert.equal(blockedByOlderWait.length, 0,
        'a newer message for the same business must not bypass an older capacity-waiting message');

      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET available_at = now() - interval '1 second'
          WHERE id = $1 AND status = 'waiting_for_capacity'`,
        [capacityClaim[0].id],
      );
      const fifoClaim = await claimCommunicationDispatchJobsWithClient(client, 1, 'fifo-worker', 30);
      assert.equal(fifoClaim.length, 1);
      assert.equal(fifoClaim[0].communication_id, capacityWaitId,
        'when capacity retry becomes due, the older message is claimed before the newer pending message');

      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'completed', locked_by = NULL, locked_until = NULL
          WHERE id = $1`,
        [fifoClaim[0].id],
      );

      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'failed', attempt_count = 5, last_error_code = 'ECONNRESET'
          WHERE id = $1`,
        [nextTenantABatch[0].id],
      );
      await pool.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'failed', attempt_count = 5, last_error_code = 'communication_blocked'
          WHERE tenant_id = $1`,
        [tenantB],
      );
      const adminRetry = await pool.query(
        `WITH retryable AS (
           SELECT id FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND status = 'failed'
              AND last_error_code = ANY($2::text[])
            ORDER BY updated_at, created_at
            LIMIT 100
            FOR UPDATE SKIP LOCKED
         )
         UPDATE public.platform_communication_dispatch_queue q
            SET status = 'pending', attempt_count = 0, available_at = now(),
                locked_until = NULL, locked_by = NULL, last_error_code = NULL, updated_at = now()
           FROM retryable r
          WHERE q.id = r.id
          RETURNING q.id`,
        [tenantA, ['ECONNRESET', 'ETIMEDOUT', 'tenant_database_unavailable']],
      );
      assert.equal(adminRetry.rowCount, 1, 'admin retry may requeue known transient database failures');
      const permanentFailure = await pool.query(
        `SELECT status FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1`,
        [tenantB],
      );
      assert.equal(permanentFailure.rows[0].status, 'failed',
        'admin retry must not requeue permanent logical failures');
    } finally {
      client.release();
    }

    // Exercise the approved retention windows and prove that message cleanup
    // does not delete the independent monthly summary read model.
    const agedCompleted = randomUUID();
    retainedCommunicationId = agedCompleted;
    const agedBlocked = randomUUID();
    const unresolvedProviderOutcome = randomUUID();
    const unsettledInventoryReservation = randomUUID();
    const acceptedProviderOutcome = randomUUID();
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status, last_error_code,
          provider_status, provider_account_id, provider_inventory_reserved_units,
          provider_inventory_reservation_key, updated_at)
       VALUES
         ($1, $2::uuid, 'sms', 'appointment_confirmation', 'completed', NULL,
          'delivered', $6, 0, 'retention-reserve-' || $2::uuid::text, now() - interval '8 days'),
         ($1, $3, 'sms', 'appointment_confirmation', 'blocked', 'channel_blocked',
          NULL, NULL, 0, NULL, now() - interval '25 hours'),
         ($1, $4, 'sms', 'appointment_confirmation', 'failed', 'provider_outcome_unknown',
          'unknown', NULL, 0, NULL, now() - interval '30 days'),
         ($1, $5::uuid, 'sms', 'appointment_confirmation', 'completed', NULL,
          'failed', $6, 1, 'retention-unsettled-' || $5::uuid::text, now() - interval '8 days'),
         ($1, $7::uuid, 'sms', 'appointment_confirmation', 'completed', NULL,
          'accepted', $6, 0, 'retention-accepted-' || $7::uuid::text, now() - interval '8 days')`,
      [tenantA, agedCompleted, agedBlocked, unresolvedProviderOutcome, unsettledInventoryReservation, inventoryAccountId, acceptedProviderOutcome],
    );
    const periodStart = await pool.query(
      `SELECT date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS value
         FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND communication_id = $2`,
      [tenantA, agedCompleted],
    );
    const period = periodStart.rows[0].value;
    const retentionInventoryClient = await pool.connect();
    try {
      const retentionReservation = await reserveProviderInventoryWithClient(retentionInventoryClient, {
        channel: 'sms',
        tenantId: tenantA,
        communicationId: agedCompleted,
        idempotencyKey: 'retention-reserve-' + agedCompleted,
        btimeQuotaUnits: 1,
        messageLength: 120,
      });
      assert.equal(retentionReservation.reserved, true,
        'retention fixture must reserve provider inventory through the production reservation path');
      if (retentionReservation.reserved) {
        assert.equal(retentionReservation.accountId, inventoryAccountId,
          'retention settlement must use the business-routed provider account');
        const afterRetentionReserve = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(afterRetentionReserve.rows[0].available_units), 76,
          'a provider inventory reservation must reduce available units immediately');
        assert.equal(Number(afterRetentionReserve.rows[0].reserved_units), 1,
          'a provider inventory reservation must increase reserved units immediately');
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET provider_inventory_reserved_units = $3
            WHERE tenant_id = $1 AND communication_id = $2`,
          [tenantA, agedCompleted, retentionReservation.units],
        );
        const retentionConsumption = await settleProviderInventoryReservationWithClient(retentionInventoryClient, {
          accountId: retentionReservation.accountId,
          tenantId: tenantA,
          communicationId: agedCompleted,
          idempotencyKey: 'retention-consume-' + agedCompleted,
          units: retentionReservation.units,
          outcome: 'consume',
        });
        assert.equal(retentionConsumption.applied, true,
          'retention fixture must consume provider inventory through the production settlement path');
        const afterRetentionConsume = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(afterRetentionConsume.rows[0].available_units), 76,
          'consuming a reservation must not restore available inventory');
        assert.equal(Number(afterRetentionConsume.rows[0].reserved_units), 0,
          'consuming a reservation must clear reserved inventory');
        assert.equal(Number(afterRetentionConsume.rows[0].consumed_units), 1,
          'consuming a reservation must increment consumed inventory exactly once');
        const consumedLedgerEvent = await pool.query(
          `SELECT count(*)::int AS count
             FROM public.platform_communication_provider_inventory_events
            WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3 AND event_type = 'consume'`,
          [inventoryAccountId, tenantA, agedCompleted],
        );
        assert.equal(Number(consumedLedgerEvent.rows[0].count), 1,
          'provider inventory consumption must be durable in the append-only ledger');
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET provider_inventory_reserved_units = 0
            WHERE tenant_id = $1 AND communication_id = $2`,
          [tenantA, agedCompleted],
        );
      }
    } finally {
      retentionInventoryClient.release();
    }
    await pool.query(
      `INSERT INTO public.platform_communication_monthly_summaries
         (tenant_id, period_start, channel, provider_accepted_count, provider_quota_units_consumed)
       VALUES ($1, $2::date, 'sms', 3, 7)
       ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
         SET provider_accepted_count = 3, provider_quota_units_consumed = 7`,
      [tenantA, period],
    );
    await pool.query(
      `INSERT INTO public.platform_communication_summary_events
         (tenant_id, event_key, communication_id, period_start, channel, event_type, units)
       VALUES ($1, 'retention-test:unknown', $3, $2::date, 'sms', 'provider_unknown', 1)`,
      [tenantA, period, unresolvedProviderOutcome],
    );
    const retainedEvent = await pool.query(
      `INSERT INTO public.platform_communication_summary_events
         (tenant_id, event_key, communication_id, period_start, channel, event_type, units, created_at)
       VALUES
         ($1, 'retention-test:old', $3, $2::date, 'sms', 'created', 1, now() - interval '91 days'),
         ($1, 'retention-test:unresolved-old', $4, $2::date, 'sms', 'provider_unknown', 1, now() - interval '91 days')
       RETURNING event_key`,
      [tenantA, period, agedCompleted, unresolvedProviderOutcome],
    );
    assert.equal(retainedEvent.rowCount, 2, 'the platform ledger accepts old events tied to resolved and unresolved messages');

    const expiredQueueRows = await pool.query(
      `DELETE FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1
          AND (
            (
              (status = 'blocked' AND updated_at <= now() - interval '24 hours')
              OR (status IN ('completed', 'failed', 'cancelled')
                  AND updated_at <= now() - interval '7 days'
                  AND (status <> 'failed' OR last_error_code IS DISTINCT FROM 'provider_outcome_unknown'))
            )
          )
          AND provider_status IS DISTINCT FROM 'accepted'
          AND provider_inventory_reserved_units = 0
        RETURNING communication_id`,
      [tenantA],
    );
    const expiredIds = new Set(expiredQueueRows.rows.map((row: { communication_id: string }) => row.communication_id));
    assert.ok(expiredIds.has(agedCompleted), 'terminal queue rows are removed after seven days');
    assert.ok(expiredIds.has(agedBlocked), 'blocked queue rows are removed after 24 hours');
    assert.ok(!expiredIds.has(unresolvedProviderOutcome), 'unknown provider outcomes are retained until resolved');
    assert.ok(!expiredIds.has(unsettledInventoryReservation),
      'provider queue rows with an unsettled inventory reservation are retained even after the terminal retention window');
    assert.ok(!expiredIds.has(acceptedProviderOutcome),
      'accepted provider outcomes are retained until delivery reconciliation resolves them');

    const oldLedgerRows = await pool.query(
      `DELETE FROM public.platform_communication_summary_events e
        WHERE e.tenant_id = $1
          AND e.created_at <= now() - interval '90 days'
          AND (
            e.communication_id IS NULL
            OR NOT EXISTS (
              SELECT 1
                FROM public.platform_communication_dispatch_queue q
               WHERE q.tenant_id = e.tenant_id
                 AND q.communication_id = e.communication_id
            )
          )
        RETURNING e.event_key`,
      [tenantA],
    );
    assert.ok(oldLedgerRows.rows.some((row: { event_key: string }) => row.event_key === 'retention-test:old'),
      'old idempotency ledger events for resolved messages are removed after 90 days');
    assert.ok(!oldLedgerRows.rows.some((row: { event_key: string }) => row.event_key === 'retention-test:unresolved-old'),
      'idempotency events remain while their communication is unresolved');

    const retainedSummary = await pool.query(
      `SELECT provider_accepted_count, provider_quota_units_consumed, provider_units_consumed
         FROM public.platform_communication_monthly_summaries
        WHERE tenant_id = $1 AND period_start = $2::date AND channel = 'sms'`,
      [tenantA, period],
    );
    assert.equal(Number(retainedSummary.rows[0]?.provider_accepted_count), 3,
      'monthly admin summaries survive queue retention');
    assert.equal(Number(retainedSummary.rows[0]?.provider_quota_units_consumed), 7,
      'monthly consumed quota survives queue retention');
    await pool.query(
      `INSERT INTO public.platform_communication_monthly_summaries (tenant_id, period_start, channel)
       SELECT e.tenant_id, e.communication_period_start, a.channel
         FROM public.platform_communication_provider_inventory_events e
         JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
        WHERE e.tenant_id = $1 AND e.event_type = 'consume'
          AND e.communication_period_start IS NOT NULL
          AND e.created_at >= now() - interval '90 days'
        GROUP BY e.tenant_id, e.communication_period_start, a.channel
       ON CONFLICT (tenant_id, period_start, channel) DO NOTHING`,
      [tenantA],
    );
    await pool.query(
      `WITH affected_periods AS (
         SELECT DISTINCT e.tenant_id, e.communication_period_start, a.channel
           FROM public.platform_communication_provider_inventory_events e
           JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
          WHERE e.tenant_id = $1
            AND e.event_type = 'consume'
            AND e.communication_period_start IS NOT NULL
            AND e.created_at >= now() - interval '90 days'
       )
       UPDATE public.platform_communication_monthly_summaries s
          SET provider_units_consumed = COALESCE((
                SELECT sum(e.units)::int
                  FROM public.platform_communication_provider_inventory_events e
                  JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
                 WHERE e.tenant_id = s.tenant_id
                   AND e.communication_period_start = s.period_start
                   AND a.channel = s.channel
                   AND e.event_type = 'consume'
              ), 0)
         FROM affected_periods p
        WHERE s.tenant_id = p.tenant_id
          AND s.period_start = p.communication_period_start
          AND s.channel = p.channel`,
      [tenantA],
    );
    const reconciledSummary = await pool.query(
      `SELECT provider_units_consumed FROM public.platform_communication_monthly_summaries
        WHERE tenant_id = $1 AND period_start = $2::date AND channel = 'sms'`,
      [tenantA, period],
    );
    assert.equal(Number(reconciledSummary.rows[0]?.provider_units_consumed), 1,
      'inventory consumption can be reconciled from its own ledger after the queue row has been deleted');

    // Deleting one business must not affect another tenant's central queue rows.
    const otherTenantQueueMarker = randomUUID();
    await pool.query(
      `INSERT INTO public.platform_communication_dispatch_queue
         (tenant_id, communication_id, channel, event_type, status)
       VALUES ($1, $2, 'sms', 'appointment_confirmation', 'pending')`,
      [tenantB, otherTenantQueueMarker],
    );
    await pool.query('DELETE FROM public.businesses WHERE id = $1', [tenantA]);
    const isolatedOtherTenantQueue = await pool.query(
      `SELECT status FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND communication_id = $2`,
      [tenantB, otherTenantQueueMarker],
    );
    assert.equal(isolatedOtherTenantQueue.rowCount, 1,
      'deleting tenant A must not delete or mutate tenant B central queue records');
    assert.equal(isolatedOtherTenantQueue.rows[0].status, 'pending');
  } catch (error) {
    testError = error;
  } finally {
    try {
      await pool.query(
      'DELETE FROM public.platform_communication_summary_events WHERE tenant_id = ANY($1::uuid[])',
      [ids],
    );
    await pool.query(
      'DELETE FROM public.platform_communication_monthly_summaries WHERE tenant_id = ANY($1::uuid[])',
      [ids],
    );
    await pool.query(
      'DELETE FROM public.businesses WHERE id = ANY($1::uuid[])',
      [ids],
    );
    if (raceInventoryAccountId) {
      // Keep account and movements; only tenant routes are removed by business cleanup.
    }
    if (inventoryAccountId) {
      const retainedConsume = await pool.query(
        `SELECT count(*)::int AS count
           FROM public.platform_communication_provider_inventory_events
          WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3 AND event_type = 'consume'`,
        [inventoryAccountId, tenantA, retainedCommunicationId],
      );
      assert.equal(Number(retainedConsume.rows[0].count), 1,
        'the inventory consumption ledger survives queue and business deletion');
    }
    const orphanWakeups = await pool.query(
      'SELECT count(*)::int AS count FROM public.platform_communication_relay_wakeups WHERE tenant_id = ANY($1::uuid[])',
      [ids],
    );
    assert.equal(Number(orphanWakeups.rows[0].count), 0,
      'business deletion must cascade its targeted relay wakeup');
    if (inventoryAccountId) {
      const deletedTenantRoute = await pool.query(
        `SELECT count(*)::int AS count
           FROM public.platform_communication_provider_tenant_routes
          WHERE tenant_id = $1 AND channel = 'sms'`,
        [tenantA],
      );
      assert.equal(Number(deletedTenantRoute.rows[0].count), 0,
        'deleting a business must remove its provider sub-account route');
      const retainedInventory = await pool.query(
        `SELECT e.tenant_id, e.units, a.available_units
           FROM public.platform_communication_provider_inventory_events e
           JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
          WHERE e.account_id = $1 AND e.event_type = 'opening_balance'`,
        [inventoryAccountId],
      );
      assert.equal(retainedInventory.rowCount, 1,
        'admin inventory ledger must survive deletion of the business referenced by a movement');
      assert.equal(retainedInventory.rows[0].tenant_id, tenantA,
        'the historical tenant reference remains available for audit after business deletion');
      assert.equal(Number(retainedInventory.rows[0].available_units), 76,
        'the independent provider account balance must survive business deletion after one consumed unit');
      await assert.rejects(
        pool.query('DELETE FROM public.platform_communication_provider_accounts WHERE id = $1', [inventoryAccountId]),
        /foreign key constraint|violates foreign key/i,
        'an account referenced by immutable inventory history must not be deleted',
      );
      const retainedAfterAccountDeleteAttempt = await pool.query(
        `SELECT count(*)::int AS count
           FROM public.platform_communication_provider_inventory_events
          WHERE account_id = $1 AND tenant_id = $2`,
        [inventoryAccountId, tenantA],
      );
      assert.ok(Number(retainedAfterAccountDeleteAttempt.rows[0].count) > 0,
        'the provider account and its inventory history must remain available for audit');
      // Keep the ledger and account after proving they survive business deletion.
    }
    await pool.query(
      `UPDATE public.platform_communication_relay_state
          SET last_dispatched_tenant_id = NULL
        WHERE id = 1`,
    );
    } catch (error) {
      cleanupError = error;
    }
    await pool.end();
  }
  if (testError) throw testError;
  if (cleanupError) throw cleanupError;
});
