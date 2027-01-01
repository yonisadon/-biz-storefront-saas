export function isTenantAwareAppointmentOverlapDefinition(definition: string): boolean {
  return /\btenant_id\s+WITH\s+=/i.test(definition) &&
    /tstzrange\s*\(\s*start_at\s*,\s*end_at\s*,\s*'\[\)'(?:::\s*text)?\s*\)\s+WITH\s+&&/i.test(definition) &&
    /WHERE\s*\(\s*status\s*=\s*'reserved'(?:::\s*text)?\s*\)/i.test(definition);
}
