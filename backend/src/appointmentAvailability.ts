import type pg from 'pg';
import type { BusyMinuteRange } from './appointmentRules';

type LocalBusyRow = {
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
};

/** Load appointment + block occupancy as local minute ranges, clipped to each business day. */
export async function loadBusyMinuteRanges(
  db: pg.PoolClient,
  fromDate: string,
  toDate: string,
  timezone: string,
  excludeAppointmentId?: string,
): Promise<Map<string, BusyMinuteRange[]>> {
  const result = await db.query(
    `SELECT to_char(a.start_at AT TIME ZONE $3, 'YYYY-MM-DD') AS start_date,
            to_char(a.start_at AT TIME ZONE $3, 'HH24:MI') AS start_time,
            to_char((a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute')) AT TIME ZONE $3, 'YYYY-MM-DD') AS end_date,
            to_char((a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute')) AT TIME ZONE $3, 'HH24:MI') AS end_time
       FROM appointments a
      WHERE a.tenant_id = app.current_tenant_id()
        AND a.status = 'reserved'
        AND ($4::uuid IS NULL OR a.id <> $4::uuid)
        AND a.start_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE $3)
        AND a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute') >
            ($1::date::timestamp AT TIME ZONE $3)
     UNION ALL
     SELECT to_char(b.start_at AT TIME ZONE $3, 'YYYY-MM-DD'),
            to_char(b.start_at AT TIME ZONE $3, 'HH24:MI'),
            to_char(b.end_at AT TIME ZONE $3, 'YYYY-MM-DD'),
            to_char(b.end_at AT TIME ZONE $3, 'HH24:MI')
       FROM appointment_blocks b
      WHERE b.tenant_id = app.current_tenant_id()
        AND b.start_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE $3)
        AND b.end_at > ($1::date::timestamp AT TIME ZONE $3)
      ORDER BY start_date, start_time`,
    [fromDate, toDate, timezone, excludeAppointmentId ?? null],
  );

  const byDate = new Map<string, BusyMinuteRange[]>();
  const toMinute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const dateAtOrBefore = (left: string, right: string) => left <= right;
  const rows = result.rows as LocalBusyRow[];
  const cursor = new Date(`${fromDate}T12:00:00Z`);
  const last = new Date(`${toDate}T12:00:00Z`);
  while (cursor <= last) {
    const date = cursor.toISOString().slice(0, 10);
    const ranges: BusyMinuteRange[] = [];
    for (const row of rows) {
      if (!dateAtOrBefore(row.start_date, date) || !dateAtOrBefore(date, row.end_date)) continue;
      const start = row.start_date < date ? 0 : toMinute(row.start_time);
      const end = row.end_date > date ? 24 * 60 : toMinute(row.end_time);
      if (end > start) ranges.push({ start, end });
    }
    if (ranges.length) byDate.set(date, ranges);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return byDate;
}
