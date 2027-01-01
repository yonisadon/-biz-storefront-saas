import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeleteObjectsCommand } from '@aws-sdk/client-s3';
// storage.ts validates the application environment at module load. These tests
// exercise only the injected S3 client and must not require a real database.
process.env.APP_DATABASE_URL ??= 'postgres://test:test@127.0.0.1:5432/btime_test';
process.env.MEDIA_BASE_URL ??= 'https://media.example.test';

test('S3 storage treats per-object DeleteObjects errors as a failed deletion', async () => {
  const { createS3Storage } = await import('../src/storage');
  const sent: unknown[] = [];
  const storage = createS3Storage({
    async send(command: any) {
      sent.push(command);
      return {
        Errors: [{ Key: 'tenant-a/asset.jpg', Code: 'AccessDenied', Message: 'denied' }],
      };
    },
  }, 'integration-bucket');

  await assert.rejects(
    storage.remove(['tenant-a/asset.jpg', 'tenant-a/asset.og.jpg']),
    /storage_delete_partial_failure:1/,
  );
  assert.equal(sent.length, 1);
  assert.ok(sent[0] instanceof DeleteObjectsCommand);
  assert.deepEqual(
    (sent[0] as DeleteObjectsCommand).input.Delete?.Objects,
    [{ Key: 'tenant-a/asset.jpg' }, { Key: 'tenant-a/asset.og.jpg' }],
  );
});

test('S3 storage accepts a complete DeleteObjects response and skips empty batches', async () => {
  const { createS3Storage } = await import('../src/storage');
  let calls = 0;
  const storage = createS3Storage({
    async send() {
      calls += 1;
      return { Deleted: [{ Key: 'tenant-a/asset.jpg' }] };
    },
  }, 'integration-bucket');

  await storage.remove([]);
  assert.equal(calls, 0);
  await storage.remove(['tenant-a/asset.jpg']);
  assert.equal(calls, 1);
});
