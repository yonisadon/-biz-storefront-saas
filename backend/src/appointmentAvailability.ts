import type pg from 'pg';
import type { BusyMinuteRange } from './appointmentRules';

/** Load appointment + block occupancy as local minute ranges, clipped to each business day. */
export async function loadBusyMinuteRanges(
  db: pg.PoolClient,
  fromDate: string,
  toDate: string,
  timezone: string,
  excludeAppointmentId?: string,
): Promise<Map<string, BusyMinuteRange[]>> {
  const result = await db.query(
    `WITH days AS (
       SELECT day::date AS day
         FROM generate_series($1::date, $2::date, interval '1 day') AS day
     ), busy AS (
       SELECT d.day,
              GREATEST(a.start_at AT TIME ZONE $3, d.day::timestamp) AS starts_at,
              LEAST(a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute'),
                    (d.day + 1)::timestamp) AS ends_at
         FROM days d
         JOIN appointments a
           ON a.status = 'reserved'
          AND ($4::uuid IS NULL OR a.id <> $4::uuid)
          AND a.start_at < ((d.day + 1)::timestamp AT TIME ZONE $3)
          AND a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute') >
              (d.day::timestamp AT TIME ZONE $3)
       UNION ALL
       SELECT d.day,
              GREATEST(b.start_at AT TIME ZONE $3, d.day::timestamp),
              LEAST(b.end_at AT TIME ZONE $3, (d.day + 1)::timestamp)
         FROM days d
         JOIN appointment_blocks b
           ON b.start_at < ((d.day + 1)::timestamp AT TIME ZONE $3)
          AND b.end_at > (d.day::timestamp AT TIME ZONE $3)
     )
     SELECT to_char(day, 'YYYY-MM-DD') AS date,
            floor(extract(epoch FROM (starts_at - day::timestamp)) / 60)::int AS start_minute,
            floor(extract(epoch FROM (ends_at - day::timestamp)) / 60)::int AS end_minute
       FROM busy
      WHERE ends_at > starts_at
      ORDER BY day, start_minute`,
    [fromDate, toDate, timezone, excludeAppointmentId ?? null],
  );
  const byDate = new Map<string, BusyMinuteRange[]>();
  for (const row of result.rows as { date: string; start_minute: number; end_minute: number }[]) {
    const ranges = byDate.get(row.date) ?? [];
    ranges.push({ start: row.start_minute, end: row.end_minute });
    byDate.set(row.date, ranges);
  }
  return byDate;
}
