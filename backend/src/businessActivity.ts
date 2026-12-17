import type pg from 'pg';

export type BusinessActivityEventType =
  | 'appointment_booked'
  | 'appointment_created_manually'
  | 'appointment_booked_from_waitlist'
  | 'appointment_cancelled_by_customer'
  | 'appointment_cancelled_by_business'
  | 'appointment_rescheduled'
  | 'waitlist_requested'
  | 'waitlist_rejected'
  | 'waitlist_converted'
  | 'waitlist_closed_without_booking';

export type BusinessActivityActor = 'customer' | 'business' | 'system';
export type BusinessActivityOrigin = 'website' | 'manual' | 'waitlist';

export type BusinessActivityInput = {
  eventType: BusinessActivityEventType;
  actor: BusinessActivityActor;
  origin: BusinessActivityOrigin;
  timezone: string;
  idempotencyKey: string;
  appointmentId?: string | null;
  waitlistEntryId?: string | null;
  serviceName?: string | null;
  occurredAt?: Date | string;
  metadata?: Record<string, unknown>;
};

/**
 * Records an append-only event and its business-local monthly aggregate in one
 * SQL statement. A duplicate tenant-scoped idempotency key changes neither.
 * Call inside the same withTenant transaction as the business state change.
 */
export async function recordBusinessActivity(
  db: Pick<pg.PoolClient, 'query'>,
  input: BusinessActivityInput,
): Promise<boolean> {
  if (!input.timezone.trim()) throw new Error('business_activity_timezone_required');
  if (!input.idempotencyKey.trim()) throw new Error('business_activity_idempotency_key_required');
  const result = await db.query(
    `WITH inserted AS (
       INSERT INTO public.business_activity_events
         (tenant_id, event_type, actor, origin, occurred_at, local_date, timezone,
          appointment_id, waitlist_entry_id, service_name_snapshot, idempotency_key, metadata)
       SELECT app.current_tenant_id(), $1, $2, $3,
              COALESCE($4::timestamptz, now()),
              (COALESCE($4::timestamptz, now()) AT TIME ZONE $5)::date,
              $5, $6::uuid, $7::uuid, COALESCE($8, ''), $9, COALESCE($10::jsonb, '{}'::jsonb)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
       RETURNING tenant_id, event_type, actor, origin, local_date, service_name_snapshot
     )
     INSERT INTO public.business_activity_monthly_summaries
       (tenant_id, period_start, event_type, actor, origin, service_name_snapshot, event_count, updated_at)
     SELECT tenant_id, date_trunc('month', local_date)::date, event_type, actor, origin,
            service_name_snapshot, 1, now()
       FROM inserted
     ON CONFLICT (tenant_id, period_start, event_type, actor, origin, service_name_snapshot)
     DO UPDATE SET event_count = public.business_activity_monthly_summaries.event_count + 1,
                   updated_at = now()
     RETURNING event_count`,
    [
      input.eventType, input.actor, input.origin, input.occurredAt ?? null, input.timezone,
      input.appointmentId ?? null, input.waitlistEntryId ?? null, input.serviceName ?? '',
      input.idempotencyKey, JSON.stringify(input.metadata ?? {}),
    ],
  );
  return (result.rowCount ?? 0) > 0;
}
