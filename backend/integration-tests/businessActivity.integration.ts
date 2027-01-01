import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { recordBusinessActivity } from '../src/businessActivity';

const connectionString = process.env.BUSINESS_ACTIVITY_TEST_DATABASE_URL;
const tenantId = '00000000-0000-0000-0000-000000000101';

test('business activity is idempotent and survives operational appointment and waitlist deletion', {
  skip: !connectionString,
}, async () => {
  const pool = new pg.Pool({ connectionString });
  const client = await pool.connect();
  const appointmentId = randomUUID();
  const waitlistEntryId = randomUUID();
  const serviceId = randomUUID();
  const idempotencyKey = 'business-activity-integration:' + randomUUID();

  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);

    const input = {
      eventType: 'appointment_booked_from_waitlist' as const,
      actor: 'business' as const,
      origin: 'waitlist' as const,
      timezone: 'Asia/Jerusalem',
      appointmentId,
      waitlistEntryId,
      serviceName: 'Integration service',
      idempotencyKey,
    };
    assert.equal(await recordBusinessActivity(client, input), true);
    assert.equal(await recordBusinessActivity(client, input), false,
      'a repeated idempotency key must not increment the aggregate twice');

    const beforeDelete = await client.query(
      `SELECT e.event_type, s.event_count
         FROM public.business_activity_events e
         JOIN public.business_activity_monthly_summaries s
           ON s.tenant_id = e.tenant_id
          AND s.event_type = e.event_type
          AND s.actor = e.actor
          AND s.origin = e.origin
          AND s.service_name_snapshot = e.service_name_snapshot
          AND s.period_start = date_trunc('month', e.local_date)::date
        WHERE e.tenant_id = $1 AND e.idempotency_key = $2`,
      [tenantId, idempotencyKey],
    );
    assert.equal(beforeDelete.rowCount, 1);
    assert.equal(Number(beforeDelete.rows[0].event_count), 1);

    await client.query(
      `INSERT INTO public.appointments (id, tenant_id, customer_phone, start_at, end_at, status)
       VALUES ($1, $2, $3, now() + interval '1 day', now() + interval '1 day 30 minutes', 'reserved')`,
      [appointmentId, tenantId, '+972500000001'],
    );
    await client.query(
      `INSERT INTO public.products (id, tenant_id, kind, name)
       VALUES ($1, $2, 'service', 'Integration service')`,
      [serviceId, tenantId],
    );
    await client.query(
      `INSERT INTO public.waitlist_entries
         (id, tenant_id, customer_name, customer_phone, service_ids, service_names, preferred_date, status)
       VALUES ($1, $2, 'Integration customer', '+972500000001', ARRAY[$3::uuid], ARRAY['Integration service'], CURRENT_DATE, 'closed')`,
      [waitlistEntryId, tenantId, serviceId],
    );
    await client.query('DELETE FROM public.appointments WHERE id = $1', [appointmentId]);
    await client.query('DELETE FROM public.waitlist_entries WHERE id = $1', [waitlistEntryId]);
    await client.query('DELETE FROM public.products WHERE id = $1', [serviceId]);

    const afterDelete = await client.query(
      `SELECT e.id, s.event_count
         FROM public.business_activity_events e
         JOIN public.business_activity_monthly_summaries s
           ON s.tenant_id = e.tenant_id
          AND s.event_type = e.event_type
          AND s.actor = e.actor
          AND s.origin = e.origin
          AND s.service_name_snapshot = e.service_name_snapshot
          AND s.period_start = date_trunc('month', e.local_date)::date
        WHERE e.tenant_id = $1 AND e.idempotency_key = $2`,
      [tenantId, idempotencyKey],
    );
    assert.equal(afterDelete.rowCount, 1,
      'historical event and monthly aggregate must not depend on operational rows');
    assert.equal(Number(afterDelete.rows[0].event_count), 1);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
});
