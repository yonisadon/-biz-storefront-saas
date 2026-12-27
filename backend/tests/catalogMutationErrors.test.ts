import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError } from '../src/errors';
import { normalizeCatalogMutationError } from '../src/catalogMutationErrors';

test('waitlist-referenced service mutation becomes a clear 409 conflict', () => {
  const result = normalizeCatalogMutationError({
    code: '23503',
    message: 'service_referenced_by_waitlist_entries',
  });
  assert.ok(result instanceof HttpError);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'service_referenced_by_waitlist_entries');
});

test('unrelated database errors are preserved unchanged', () => {
  const error = Object.assign(new Error('foreign key violation'), { code: '23503' });
  assert.equal(normalizeCatalogMutationError(error), error);
});

test('other PostgreSQL constraint errors are preserved unchanged', () => {
  const error = Object.assign(new Error('waitlist_service_ids_must_belong_to_tenant'), { code: '23514' });
  assert.equal(normalizeCatalogMutationError(error), error);
});
