import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTenantAwareAppointmentOverlapDefinition } from '../src/appointmentOverlap';

const tenantAwareDefinition =
  "EXCLUDE USING gist (tenant_id WITH =, tstzrange(start_at, end_at, '[)'::text) WITH &&) WHERE (status = 'reserved'::text)";

test('postflight accepts the exact tenant-aware half-open appointment exclusion definition', () => {
  assert.equal(isTenantAwareAppointmentOverlapDefinition(tenantAwareDefinition), true);
});

test('postflight rejects the legacy cross-tenant exclusion definition', () => {
  assert.equal(isTenantAwareAppointmentOverlapDefinition(
    "EXCLUDE USING gist (tstzrange(start_at, end_at, '[)'::text) WITH &&) WHERE (status = 'reserved'::text)",
  ), false);
});

test('postflight rejects the wrong range bound and missing reserved predicate', () => {
  assert.equal(isTenantAwareAppointmentOverlapDefinition(
    "EXCLUDE USING gist (tenant_id WITH =, tstzrange(start_at, end_at, '[]'::text) WITH &&) WHERE (status = 'reserved'::text)",
  ), false);
  assert.equal(isTenantAwareAppointmentOverlapDefinition(
    "EXCLUDE USING gist (tenant_id WITH =, tstzrange(start_at, end_at, '[)'::text) WITH &&)",
  ), false);
});
