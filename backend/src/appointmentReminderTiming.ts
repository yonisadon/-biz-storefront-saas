/** Pure timing policy for appointment reminders. Dispatch must re-check the
 * current appointment, preferences, entitlement and quota independently.
 * A changed start time represents a new reminder, even if an earlier one
 * was already sent. Do not use appointment updated_at as the identity:
 * unrelated edits must not generate another reminder.
 */
export function appointmentReminderTiming(input: {
  startAt: Date;
  now: Date;
  leadMinutes: number;
  active: boolean;
}): { dueAt: Date; state: 'inactive' | 'scheduled' | 'due' | 'past' } {
  const start = input.startAt.getTime();
  const now = input.now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(now) ||
      !Number.isSafeInteger(input.leadMinutes) || input.leadMinutes < 1 ||
      input.leadMinutes > 10080) {
    throw new Error('invalid_appointment_reminder_timing');
  }
  const due = start - input.leadMinutes * 60_000;
  const dueAt = new Date(due);
  if (!input.active) return { dueAt, state: 'inactive' };
  if (now >= start) return { dueAt, state: 'past' };
  return { dueAt, state: now >= due ? 'due' : 'scheduled' };
}

/** Stable across retries, distinct for a new start time on the same appointment. */
export function appointmentReminderKey(appointmentId: string, startAt: Date): string {
  if (!appointmentId || !Number.isFinite(startAt.getTime())) {
    throw new Error('invalid_appointment_reminder_key');
  }
  return 'appointment:' + appointmentId + ':reminder:' + startAt.toISOString();
}
