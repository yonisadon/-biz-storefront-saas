import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveTxt } from 'node:dns/promises';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import pg from 'pg';
import sharp from 'sharp';
import { z } from 'zod';
import { env } from '../config';
import { HttpError } from '../errors';
import {
  startBusinessSyncOperation,
  claimBusinessSyncOperation,
  completeBusinessSyncOperation,
  failBusinessSyncOperation,
  cancelBusinessSyncOperation,
} from '../businessSync';
import { normalizeILPhone } from '../util';
import { applyTenantMigrations } from '../tenantMigrations';
import { adminConnectionStringForTarget, adminServerConnectionString } from '../storageAdminResolver';
import { configureTenantRuntimeRole, runtimeConnectionStringForTarget, runtimeCredentialsForTarget } from '../storageTargetResolver';
import { assertTenantRlsSecurity } from '../tenantRlsPostflight';
import { assertProvisioningTargetReady, planProvisioningStorage } from '../provisioningStoragePlan';
import { isSafePrimaryDedicatedDeletionTarget, isStorageAssignmentReady } from '../storageTargetResolver';
import { normalizeDomain } from '../domain';
import { storage, variantKeys } from '../storage';
import { isTenantStorageKey } from '../tenantStorageKeys';
import { sendBrevoEmail } from '../email';
import { resolvePlatformMessageTranslation } from '../platformMessageLocalization';
import { decryptGoogleToken, isGoogleCalendarConfigured } from '../googleCalendarService';
import { createManagementToken, decryptManagementToken, encryptManagementToken, extractManagementTokenFromUrl, managementTokenMatches } from '../managementTokenCrypto';
import { monthlyAllowanceDelta, monthlyAllowanceTarget, monthlyAllowanceValidationError } from '../communicationQuota';

const StorageServerInput = z.object({
  server_id: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  display_name: z.string().trim().min(1).max(120),
  provider: z.string().trim().max(80).nullable().optional(),
}).strict();

const StorageDefaultPolicyInput = z.object({
  default_mode: z.enum(['shared', 'dedicated']),
  default_server_id: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  default_shared_target_id: z.string().uuid().nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.default_mode === 'shared' && !value.default_shared_target_id) {
    ctx.addIssue({ code: 'custom', path: ['default_shared_target_id'], message: 'shared_default_target_required' });
  }
  if (value.default_mode === 'dedicated' && value.default_shared_target_id) {
    ctx.addIssue({ code: 'custom', path: ['default_shared_target_id'], message: 'dedicated_default_must_not_include_shared_target' });
  }
});

const CreateBusiness = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().min(2).max(63).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  phone: z.string().trim().max(40).optional(),
  whatsapp_number: z.string().trim().max(40).optional(),
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  storage_mode: z.enum(['shared', 'dedicated']).optional(),
  storage_server_id: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/).optional(),
  branding: z.object({ colors: z.object({
    primary: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i), secondary: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i),
    accent: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i), background: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i),
    text: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i),
  }).strict(),
    business_title_color: z.enum(['brand', 'black']).optional(),
    storefront_theme: z.enum(['soft', 'flat', 'editorial', 'creative']).optional(),
    hero_gallery_layout: z.enum(['slider', 'thumbnails']).optional(),
    product_layout: z.enum(['cards', 'gallery', 'list', 'grid', 'carousel', 'luxury_catalog']).optional(),
    service_layout: z.enum(['cards', 'gallery', 'list', 'grid', 'carousel', 'luxury_catalog']).optional(),
  }).strict().optional(),
}).strict().refine((value) => Boolean(value.storage_mode) === Boolean(value.storage_server_id), {
  message: 'storage_mode_and_server_must_be_selected_together',
  path: ['storage_server_id'],
});


const BusinessStatusInput = z.object({
  status: z.enum(['active', 'suspended', 'archived']),
  reason: z.string().trim().max(500).optional(),
}).strict();

const SubscriptionInput = z.object({
  status: z.enum(['trialing', 'active', 'past_due', 'canceled', 'suspended']),
  plan_code: z.enum(['standard', 'plus']).optional(),
  trial_ends_at: z.string().datetime().optional().nullable(),
  current_period_ends_at: z.string().datetime().optional().nullable(),
}).strict();

const DeletionReviewInput = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(1000).optional(),
}).strict();

const ExecuteDeletionInput = z.object({
  backupVerified: z.literal(true),
  backupReference: z.string().trim().min(8).max(500),
}).strict();

const DomainInput = z.object({
  domain: z.string().trim().min(4).max(253),
}).strict();

const ManagementLinkAssociationInput = z.object({ management_url: z.string().url().max(2000) }).strict();

const RETRYABLE_COMMUNICATION_QUEUE_ERRORS = [
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
  '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006',
  'tenant_database_unavailable', '40001', '40P01', '55P03',
] as const;


const RetentionPolicyRowInput = z.object({
  plan_code: z.enum(['standard', 'plus']),
  record_type: z.enum(['lead', 'appointment', 'waitlist', 'push']),
  record_status: z.enum(['open', 'closed', 'reserved', 'cancelled', 'waiting', 'rejected', 'scheduled_without_booking', 'completed']),
  delete_enabled: z.boolean(),
  retention_days: z.number().int().min(1).max(3650).nullable(),
}).strict().refine(
  (value) => value.delete_enabled ? value.retention_days !== null : value.retention_days === null,
  { message: 'retention_days_must_match_delete_enabled' },
);

const RetentionPoliciesInput = z.object({
  policies: z.array(RetentionPolicyRowInput).length(18),
}).strict().superRefine(({ policies }, ctx) => {
  const expected = ['lead:open', 'lead:closed', 'appointment:reserved', 'appointment:cancelled',
    'waitlist:waiting', 'waitlist:rejected', 'waitlist:closed', 'waitlist:scheduled_without_booking', 'push:completed'];
  const seen = new Set<string>();
  for (const policy of policies) {
    const key = policy.plan_code + ':' + policy.record_type + ':' + policy.record_status;
    if (seen.has(key)) ctx.addIssue({ code: 'custom', message: 'duplicate_retention_policy', path: ['policies'] });
    seen.add(key);
    if (!expected.includes(policy.record_type + ':' + policy.record_status)) {
      ctx.addIssue({ code: 'custom', message: 'invalid_record_status_for_type', path: ['policies'] });
    }
  }
  for (const plan of ['standard', 'plus']) {
    for (const item of expected) {
      if (!seen.has(plan + ':' + item)) ctx.addIssue({ code: 'custom', message: 'missing_retention_policy_' + plan + '_' + item, path: ['policies'] });
    }
  }
});


const PLATFORM_MEDIA_NAMESPACE = '00000000-0000-4000-8000-000000000001';

const PlatformMediaUrl = z.string().url().max(2000).refine((value) => {
  try {
    const url = new URL(value);
    const base = new URL(env.MEDIA_BASE_URL);
    return url.origin === base.origin && url.pathname.startsWith(`/media/${PLATFORM_MEDIA_NAMESPACE}/`);
  } catch {
    return false;
  }
}, 'platform_media_url_required');

const PlatformMarketingTranslationInput = z.object({
  heroEyebrow: z.string().trim().max(100),
  heroTitle: z.string().trim().max(180),
  heroDescription: z.string().trim().max(700),
  announcements: z.array(z.object({ title: z.string().trim().max(100), body: z.string().trim().max(500) }).strict()).max(5),
  demoBusinessTitle: z.string().trim().max(100),
  demoBusinessDescription: z.string().trim().max(300),
}).strict();

const PlatformMarketingContentInput = z.object({
  defaultLanguage: z.enum(['he', 'en', 'ru']).default('he'),
  heroEyebrow: z.string().trim().max(100),
  heroTitle: z.string().trim().min(5).max(180),
  heroDescription: z.string().trim().min(10).max(700),
  announcementEnabled: z.boolean(),
  announcementTitle: z.string().trim().max(100),
  announcementBody: z.string().trim().max(500),
  announcements: z.array(z.object({ title: z.string().trim().max(100), body: z.string().trim().max(500) }).strict()).max(5),
  heroImageUrl: PlatformMediaUrl.nullable(),
  heroImageUrls: z.array(PlatformMediaUrl).max(5).default([]),
  screenshotUrls: z.array(PlatformMediaUrl).max(7),
  demoBusinessEnabled: z.boolean(),
  demoBusinessSlug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).nullable(),
  demoBusinessTitle: z.string().trim().max(100),
  demoBusinessDescription: z.string().trim().max(300),
  translations: z.object({
    he: PlatformMarketingTranslationInput,
    en: PlatformMarketingTranslationInput,
    ru: PlatformMarketingTranslationInput,
  }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  const defaultTranslation = value.defaultLanguage === 'he' ? null : value.translations?.[value.defaultLanguage];
  const defaultText = (field: keyof z.infer<typeof PlatformMarketingTranslationInput>, source: string, path: (string | number)[], minimum = 1) => {
    if (!source.trim()) return;
    const translated = value.defaultLanguage === 'he' ? source : defaultTranslation?.[field];
    if (typeof translated !== 'string' || translated.trim().length < minimum) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'The selected default language must contain every visible marketing field.' });
    }
  };

  defaultText('heroEyebrow', value.heroEyebrow, ['translations', value.defaultLanguage, 'heroEyebrow']);
  defaultText('heroTitle', value.heroTitle, ['translations', value.defaultLanguage, 'heroTitle'], 5);
  defaultText('heroDescription', value.heroDescription, ['translations', value.defaultLanguage, 'heroDescription'], 10);

  if (value.announcementEnabled) {
    const sourceAnnouncements = value.announcements.length
      ? value.announcements
      : value.announcementBody.trim() ? [{ title: value.announcementTitle, body: value.announcementBody }] : [];
    sourceAnnouncements.forEach((announcement, index) => {
      const translated = value.defaultLanguage === 'he' ? announcement : defaultTranslation?.announcements?.[index];
      if (announcement.title.trim() && value.defaultLanguage !== 'he' && !translated?.title?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['translations', value.defaultLanguage, 'announcements', index, 'title'], message: 'The selected default language must contain every visible announcement title.' });
      }
      if (announcement.body.trim() && value.defaultLanguage !== 'he' && !translated?.body?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['translations', value.defaultLanguage, 'announcements', index, 'body'], message: 'The selected default language must contain every visible announcement body.' });
      }
    });
  }

  if (value.demoBusinessEnabled && !value.demoBusinessSlug) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['demoBusinessSlug'], message: 'A published demo business requires a verified business slug.' });
  }
  if (value.demoBusinessEnabled) {
    defaultText('demoBusinessTitle', value.demoBusinessTitle, ['translations', value.defaultLanguage, 'demoBusinessTitle']);
    defaultText('demoBusinessDescription', value.demoBusinessDescription, ['translations', value.defaultLanguage, 'demoBusinessDescription']);
  }
});

const PlatformLegalDocumentTextInput = z.object({
  title: z.string().trim().max(180),
  body: z.string().max(30000),
}).strict();

const PlatformLegalContentInput = z.object({
  defaultLanguage: z.enum(['he', 'en', 'ru']).default('he'),
  version: z.object({
    he: z.string().trim().max(64),
    en: z.string().trim().max(64),
    ru: z.string().trim().max(64),
  }).strict(),
  published: z.object({
    he: z.boolean(),
    en: z.boolean(),
    ru: z.boolean(),
  }).strict(),
  documents: z.object({
    terms_of_use: z.object({ he: PlatformLegalDocumentTextInput, en: PlatformLegalDocumentTextInput, ru: PlatformLegalDocumentTextInput }).strict(),
    privacy_policy: z.object({ he: PlatformLegalDocumentTextInput, en: PlatformLegalDocumentTextInput, ru: PlatformLegalDocumentTextInput }).strict(),
    accessibility_statement: z.object({ he: PlatformLegalDocumentTextInput, en: PlatformLegalDocumentTextInput, ru: PlatformLegalDocumentTextInput }).strict(),
  }).strict(),
}).strict().superRefine((value, ctx) => {
  const sharedVersion = value.version.he;
  if (value.version.en !== sharedVersion || value.version.ru !== sharedVersion) {
    ctx.addIssue({ code: 'custom', path: ['version'], message: 'All legal languages must use the same release version.' });
  }
  const publishedLanguages = (['he', 'en', 'ru'] as const).filter(language => value.published[language]);
  if (publishedLanguages.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['published'], message: 'At least one complete legal language must remain published.' });
  }
  if (!value.published[value.defaultLanguage]) {
    ctx.addIssue({ code: 'custom', path: ['defaultLanguage'], message: 'The default legal language must be published.' });
  }
  for (const language of ['he', 'en', 'ru'] as const) {
    if (!value.published[language]) continue;
    if (!value.version[language]) {
      ctx.addIssue({ code: 'custom', path: ['version', language], message: 'A published legal language requires a version.' });
    }
    for (const document of ['terms_of_use', 'privacy_policy', 'accessibility_statement'] as const) {
      const text = value.documents[document][language];
      if (!text.title.trim() || !text.body.trim()) {
        ctx.addIssue({ code: 'custom', path: ['documents', document, language], message: 'A published legal language requires every document.' });
      }
    }
  }
});

const PlatformMessageTranslationInput = z.object({
  title: z.string().trim().max(160),
  body: z.string().trim().max(5000),
}).strict();

const SendPlatformMessageInput = z.object({
  requestKey: z.string().uuid(),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(5000),
  // Kept as source_language in the database for compatibility; this is the admin-selected fallback language.
  sourceLanguage: z.enum(['he', 'en', 'ru']).default('he'),
  translations: z.object({
    he: PlatformMessageTranslationInput,
    en: PlatformMessageTranslationInput,
    ru: PlatformMessageTranslationInput,
  }).strict().optional(),
  channel: z.enum(['in_app', 'email', 'both']),
  category: z.enum(['service', 'marketing']),
  audience: z.discriminatedUnion('type', [
    z.object({ type: z.literal('all') }).strict(),
    z.object({ type: z.literal('selected'), businessIds: z.array(z.string().uuid()).min(1).max(200) }).strict(),
  ]),
}).strict();

async function sendPlatformEmail(to: string, subject: string, body: string, language: 'he' | 'en' | 'ru'): Promise<{ messageId: string | null }> {
  const escapeHtml = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const direction = language === 'he' ? 'rtl' : 'ltr';
  const footer = language === 'he' ? 'הודעה זו נשלחה ממערכת BTime.'
    : language === 'ru' ? 'Это сообщение отправлено из системы BTime.'
    : 'This message was sent from BTime.';
  const html = `<!doctype html><html lang="${language}" dir="${direction}"><body dir="${direction}" style="font-family:Arial,sans-serif;line-height:1.8;white-space:pre-line"><h2>${escapeHtml(subject)}</h2><p>${escapeHtml(body).replace(/\n/g, '<br>')}</p><p style="color:#777;font-size:12px">${escapeHtml(footer)}</p></body></html>`;
  return sendBrevoEmail({ to, subject, html, textContent: body });
}

function requireDomain(input: string): string {
  const domain = normalizeDomain(input);
  if (!domain) throw new HttpError(400, 'invalid_domain');
  return domain;
}

async function getTenantDatabase(registry: pg.Client, tenantId: string): Promise<string> {
  let assignment: any;
  try {
    const result = await registry.query(
      `SELECT a.storage_mode, a.assigned_by, t.database_name, t.server_id,
              t.lifecycle_state, t.schema_version, t.readiness_verified_at,
              s.enabled AS server_enabled
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
         JOIN app.storage_servers s ON s.server_id = t.server_id
        WHERE a.tenant_id = $1`,
      [tenantId],
    );
    assignment = result.rows[0];
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== '42P01' && code !== '3F000') throw error;
  }

  if (assignment && assignment.assigned_by !== 'legacy-backfill') {
    // Legacy-only fallback: this helper is intentionally restricted to the
    // primary Dedicated mapping. New Shared/remote placements must use the
    // target-aware placement/deletion path and must never fall back here.
    if (!isSafePrimaryDedicatedDeletionTarget(assignment)) {
      throw new HttpError(409, 'business_storage_deletion_not_supported',
        'מיפוי האחסון אינו נתמך במסלול הישן; יש להשתמש בתהליך אחסון ייעודי.');
    }
    const expected = `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
    if (assignment.database_name !== expected) throw new HttpError(503, 'tenant_database_unavailable');
    return assignment.database_name as string;
  }

  if (assignment?.assigned_by === 'legacy-backfill' &&
      (assignment.storage_mode !== 'dedicated' || assignment.server_id !== 'primary')) {
    throw new HttpError(503, 'tenant_database_unavailable');
  }

  const row = await registry.query(
    'SELECT database_name FROM app.tenant_databases WHERE tenant_id = $1',
    [tenantId],
  );
  const databaseName = row.rows[0]?.database_name as string | undefined;
  const expected = `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
  if (!databaseName || databaseName !== expected || !/^biz_[a-f0-9]{24}$/.test(databaseName)) {
    throw new HttpError(404, 'business_not_found');
  }
  return databaseName;
}

async function getTenantAdminConnectionString(registry: pg.Client, tenantId: string): Promise<string> {
  let assignment: any;
  try {
    const result = await registry.query(
      `SELECT a.storage_mode, a.assigned_by, t.database_name, t.server_id,
              t.lifecycle_state, t.schema_version, t.readiness_verified_at,
              s.enabled AS server_enabled
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
         JOIN app.storage_servers s ON s.server_id = t.server_id
        WHERE a.tenant_id = $1`,
      [tenantId],
    );
    assignment = result.rows[0];
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== '42P01' && code !== '3F000') throw error;
  }

  if (assignment && assignment.assigned_by !== 'legacy-backfill') {
    if (!assignment.assigned_by) throw new HttpError(503, 'tenant_storage_assignment_actor_missing');
    if (!isStorageAssignmentReady(assignment)) throw new HttpError(503, 'tenant_storage_target_not_ready');
    const expected = assignment.storage_mode === 'dedicated'
      ? `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`
      : null;
    if ((expected && assignment.database_name !== expected) ||
        (assignment.storage_mode === 'shared' && !/^btime_shared(?:_[a-z0-9]+)*$/.test(assignment.database_name))) {
      throw new HttpError(503, 'tenant_storage_mapping_invalid');
    }
    return adminConnectionStringForTarget(assignment.server_id, assignment.database_name, process.env);
  }

  const databaseName = await getTenantDatabase(registry, tenantId);
  return adminConnectionStringForTarget('primary', databaseName, process.env);
}

type TenantStoragePlacement = {
  targetId: string | null;
  mode: 'shared' | 'dedicated';
  serverId: string;
  databaseName: string;
  schemaVersion: string | null;
  assignedBy: string | null;
};

async function getTenantStoragePlacement(
  registry: pg.Client,
  tenantId: string,
  deletionRetrySnapshot?: Record<string, unknown>,
): Promise<TenantStoragePlacement> {
  let assignment: any;
  try {
    const result = await registry.query(
      `SELECT a.target_id, a.storage_mode, a.assigned_by,
              t.database_name, t.server_id, t.lifecycle_state, t.schema_version,
              t.readiness_verified_at, s.enabled AS server_enabled
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
         JOIN app.storage_servers s ON s.server_id = t.server_id
        WHERE a.tenant_id = $1`,
      [tenantId],
    );
    assignment = result.rows[0];
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== '42P01' && code !== '3F000') throw error;
  }

  if (assignment) {
    if (assignment.assigned_by === 'legacy-backfill') {
      if (assignment.storage_mode !== 'dedicated' || assignment.server_id !== 'primary') {
        throw new HttpError(409, 'tenant_storage_mapping_invalid');
      }
      const legacy = await registry.query(
        'SELECT database_name FROM app.tenant_databases WHERE tenant_id = $1',
        [tenantId],
      );
      const expected = `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
      if (legacy.rows[0]?.database_name !== expected || assignment.database_name !== expected) {
        throw new HttpError(409, 'tenant_storage_mapping_invalid');
      }
      return {
        targetId: assignment.target_id,
        mode: 'dedicated',
        serverId: 'primary',
        databaseName: expected,
        schemaVersion: assignment.schema_version ?? null,
        assignedBy: 'legacy-backfill',
      };
    }
    const targetId = assignment.target_id as string;
    const retrySnapshotMatches = Boolean(
      deletionRetrySnapshot &&
      deletionRetrySnapshot.environment === (process.env.NODE_ENV || 'production') &&
      deletionRetrySnapshot.target_id === targetId &&
      deletionRetrySnapshot.server_id === assignment.server_id &&
      deletionRetrySnapshot.database_name === assignment.database_name &&
      deletionRetrySnapshot.storage_mode === assignment.storage_mode &&
      (deletionRetrySnapshot.schema_version ?? null) === (assignment.schema_version ?? null),
    );
    // A persisted deletion snapshot is the only authority allowed to bypass
    // normal readiness/enabled checks. This is cleanup-only: runtime/admin
    // routing continues to require an enabled server and a ready target.
    if (!assignment.assigned_by ||
        (!isStorageAssignmentReady(assignment) && !retrySnapshotMatches)) {
      throw new HttpError(409, 'tenant_storage_target_not_ready');
    }
    const expectedDedicated = `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
    if (assignment.storage_mode === 'dedicated' && assignment.database_name !== expectedDedicated) {
      throw new HttpError(409, 'tenant_storage_mapping_invalid');
    }
    if (assignment.storage_mode === 'shared' && !/^btime_shared(?:_[a-z0-9]+)*$/.test(assignment.database_name)) {
      throw new HttpError(409, 'tenant_storage_mapping_invalid');
    }
    if (assignment.storage_mode !== 'shared' && assignment.storage_mode !== 'dedicated') {
      throw new HttpError(409, 'tenant_storage_mapping_invalid');
    }
    return {
      targetId,
      mode: assignment.storage_mode,
      serverId: assignment.server_id,
      databaseName: assignment.database_name,
      schemaVersion: assignment.schema_version,
      assignedBy: assignment.assigned_by,
    };
  }

  // Compatibility for a pre-044 tenant that has only the original mapping.
  const legacyDatabaseName = await getTenantDatabase(registry, tenantId);
  return {
    targetId: null,
    mode: 'dedicated',
    serverId: 'primary',
    databaseName: legacyDatabaseName,
    schemaVersion: null,
    assignedBy: null,
  };
}

async function deleteTenantRowsFromSharedDatabase(db: pg.Client, tenantId: string): Promise<void> {
  await db.query('BEGIN');
  try {
    // Lock the tenant anchor first so concurrent inserts referencing this
    // business cannot race the tenant-wide cleanup transaction.
    await db.query('SELECT id FROM public.businesses WHERE id = $1 FOR UPDATE', [tenantId]);
    const tables = await db.query(
      `SELECT c.relname AS table_name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND NOT c.relispartition
          AND c.relname <> 'businesses'
          AND EXISTS (
            SELECT 1 FROM pg_attribute a
             WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'
               AND a.attnum > 0 AND NOT a.attisdropped
          )
        ORDER BY c.relname`,
    );
    const tableNames = tables.rows.map((row: { table_name: string }) => row.table_name as string);

    // Delete child rows first. If a parent is encountered before a restrictive
    // child FK, defer that table to the next pass. The operation remains atomic.
    for (let pass = 0; pass <= tableNames.length; pass++) {
      let deletedRows = 0;
      for (let index = 0; index < tableNames.length; index++) {
        const savepoint = `tenant_delete_${pass}_${index}`;
        await db.query(`SAVEPOINT ${savepoint}`);
        try {
          const deleted = await db.query(
            `DELETE FROM public.${quoteIdentifier(tableNames[index])} WHERE tenant_id = $1`,
            [tenantId],
          );
          deletedRows += deleted.rowCount ?? 0;
          await db.query(`RELEASE SAVEPOINT ${savepoint}`);
        } catch (error) {
          await db.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          await db.query(`RELEASE SAVEPOINT ${savepoint}`);
          if ((error as { code?: string }).code !== '23503') throw error;
        }
      }
      if (deletedRows === 0) break;
    }

    for (const tableName of tableNames) {
      const remaining = await db.query(
        `SELECT EXISTS (SELECT 1 FROM public.${quoteIdentifier(tableName)} WHERE tenant_id = $1) AS remains`,
        [tenantId],
      );
      if (remaining.rows[0]?.remains === true) {
        throw new Error(`shared_tenant_cleanup_incomplete:${tableName}`);
      }
    }

    await db.query('DELETE FROM public.businesses WHERE id = $1', [tenantId]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

function assertTenantStorageManifest(tenantId: string, keys: string[]): void {
  if (!keys.every((key) => isTenantStorageKey(tenantId, key))) {
    throw new HttpError(
      409,
      'business_media_manifest_invalid',
      'מחיקת העסק נעצרה: נמצאו מפתחות מדיה שאינם שייכים לעסק או שאינם בפורמט תקין.',
    );
  }
}

async function hasDomainVerification(domain: string, tenantId: string): Promise<boolean> {
  try {
    const records = await resolveTxt(`_torahtrainer-verification.${domain}`);
    const expected = `torahtrainer-verification=${tenantId}`;
    return records.some((record) => record.join('').trim() === expected);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENODATA' || code === 'ENOTFOUND' || code === 'ENOTIMP' || code === 'ESERVFAIL') return false;
    throw err;
  }
}

function phone(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  const normalized = normalizeILPhone(value);
  if (!normalized) throw new HttpError(400, 'invalid_il_phone');
  return normalized;
}

function quoteIdentifier(identifier: string): string {
  return '"' + identifier.replace(/"/g, '""') + '"';
}


const TRANSIENT_DB_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH',
  '57P03', '08001', '08006',
]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectClientWithRetry(
  connectionString: string,
  options: Omit<pg.ClientConfig, 'connectionString'> = {},
): Promise<pg.Client> {
  const maxAttempts = 12;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = new pg.Client({
      ...options,
      connectionString,
      connectionTimeoutMillis: 5000,
    });
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => {});
      const code = (err as { code?: string }).code;
      if (!code || !TRANSIENT_DB_CODES.has(code) || attempt === maxAttempts) throw err;
      const delayMs = Math.min(1000 * attempt, 5000);
      console.warn(`PostgreSQL is not ready (attempt ${attempt}/${maxAttempts}); retrying in ${delayMs}ms.`);
      await sleep(delayMs);
    }
  }
  throw new Error('PostgreSQL did not become available');
}

function authorized(req: FastifyRequest): boolean {
  const expected = env.SUPERADMIN_API_TOKEN;
  if (!expected) return false;
  const raw = String(req.headers.authorization ?? '');
  const supplied = raw.startsWith('Bearer ') ? raw.slice(7) : '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function authorizedBySession(req: FastifyRequest): Promise<boolean> {
  if (!env.SUPERADMIN_DATABASE_URL) return false;
  const raw = String(req.headers.cookie ?? '');
  const sessionCookie = raw.split(';').map((part) => part.trim()).find((part) => part.startsWith('btime_session='));
  let token = '';
  try {
    token = sessionCookie ? decodeURIComponent(sessionCookie.slice('btime_session='.length)) : '';
  } catch {
    return false;
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  let registry: pg.Client | undefined;
  try {
    registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    const result = await registry.query(
      `SELECT 1
         FROM public.platform_sessions s
         JOIN public.platform_users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND u.role = 'super_admin' AND u.disabled_at IS NULL
        LIMIT 1`,
      [createHash('sha256').update(token, 'utf8').digest()],
    );
    return Boolean(result.rowCount);
  } catch {
    return false;
  } finally {
    if (registry) await registry.end().catch(() => {});
  }
}

async function resolveSuperAdminActor(req: FastifyRequest): Promise<{ id: string | null; email: string }> {
  const raw = String(req.headers.cookie ?? '');
  const sessionCookie = raw.split(';').map((part) => part.trim()).find((part) => part.startsWith('btime_session='));
  let token = '';
  try {
    token = sessionCookie ? decodeURIComponent(sessionCookie.slice('btime_session='.length)) : '';
  } catch {
    token = '';
  }
  if (/^[A-Za-z0-9_-]{43}$/.test(token) && env.SUPERADMIN_DATABASE_URL) {
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      const result = await registry.query(
        `SELECT u.id, u.email
           FROM public.platform_sessions s
           JOIN public.platform_users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
            AND u.role = 'super_admin' AND u.disabled_at IS NULL
          LIMIT 1`,
        [createHash('sha256').update(token, 'utf8').digest()],
      );
      if (result.rows[0]) return { id: result.rows[0].id as string, email: result.rows[0].email as string };
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  }
  return { id: null, email: authorized(req) ? 'super_admin_api_token' : 'super_admin' };
}

export const adminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', async (req) => {
    if (!env.SUPERADMIN_API_TOKEN && !env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'admin_not_configured');
    if (!authorized(req) && !(await authorizedBySession(req))) throw new HttpError(401, 'unauthorized');
  });

  // Register a PostgreSQL server only after its admin connection is configured
  // server-side. Credentials never enter the request body or Registry.
  app.post('/storage/servers', async (req) => {
    const input = StorageServerInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const adminUrl = adminServerConnectionString(input.server_id, process.env);
    // Validate that the runtime URL is configured as well; it is used by tenant traffic.
    runtimeCredentialsForTarget(input.server_id, process.env);
    const probe = await connectClientWithRetry(adminUrl, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    let currentDatabase: string;
    try {
      const result = await probe.query('SELECT current_database() AS database_name');
      currentDatabase = String(result.rows[0]?.database_name ?? '');
      if (!currentDatabase) throw new Error('storage_server_connection_probe_failed');
    } finally {
      await probe.end().catch(() => {});
    }

    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const envKey = input.server_id === 'primary'
        ? (process.env.STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL
          ? 'STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL'
          : 'DATABASE_ADMIN_URL')
        : `STORAGE_SERVER_${input.server_id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_ADMIN_DATABASE_URL`;
      const saved = await registry.query(
        `INSERT INTO app.storage_servers
           (server_id, display_name, provider, secret_reference, enabled, updated_at)
         VALUES ($1, $2, $3, $4, true, now())
         ON CONFLICT (server_id) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           provider = EXCLUDED.provider,
           secret_reference = EXCLUDED.secret_reference,
           enabled = true,
           updated_at = now()
         RETURNING server_id, display_name, provider, enabled`,
        [input.server_id, input.display_name, input.provider ?? null, `env:${envKey}`],
      );
      await registry.query(
        `INSERT INTO public.platform_audit_log
           (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', 'super_admin', 'storage_server_registered', $1::jsonb)`,
        [JSON.stringify({ server_id: input.server_id, provider: input.provider ?? null, probe_database: currentDatabase })],
      );
      return { server: saved.rows[0], admin_connection_verified: true, runtime_url_configured: true };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  // Creates and validates the server's one designated Shared database. Existing
  // unregistered databases are never adopted or overwritten by this operation.
  app.post('/storage/shared-target', async (req) => {
    const input = z.object({
      server_id: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
    }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');

    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    const databaseName = 'btime_shared';
    const adminBaseUrl = adminServerConnectionString(input.server_id, process.env);
    const admin = await connectClientWithRetry(adminBaseUrl, options);
    let registry: pg.Client | undefined;
    let tenantAdmin: pg.Client | undefined;
    let databaseCreated = false;
    let targetId: string | undefined;
    let operationId: string | undefined;
    const migrationFiles = readdirSync(join(process.cwd(), 'migrations'))
      .filter((file) => /^tenant-\\d{3}[-_][a-z0-9_-]+\\.sql$/i.test(file))
      .sort();
    const schemaVersion = migrationFiles[migrationFiles.length - 1] ?? 'tenant-schema.sql';

    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      await registry.query('BEGIN');
      try {
        const server = await registry.query(
          'SELECT server_id FROM app.storage_servers WHERE server_id = $1 AND enabled = true FOR UPDATE',
          [input.server_id],
        );
        if (!server.rowCount) throw new HttpError(409, 'storage_server_not_enabled');
        const existingShared = await registry.query(
          `SELECT target_id, lifecycle_state FROM app.storage_targets
            WHERE server_id = $1 AND storage_mode = 'shared' AND is_default_shared = true
            FOR UPDATE`,
          [input.server_id],
        );
        if (existingShared.rowCount && existingShared.rows[0].lifecycle_state !== 'error') {
          throw new HttpError(409, 'shared_target_already_registered');
        }
        const physical = await admin.query(
          'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
          [databaseName],
        );
        if (physical.rows[0]?.exists === true) {
          throw new HttpError(409, 'shared_database_exists_unregistered',
            'A database with the Shared target name already exists. It must be reviewed and explicitly adopted before use.');
        }
        const existingTarget = await registry.query(
          `SELECT target_id, lifecycle_state FROM app.storage_targets
            WHERE server_id = $1 AND database_name = $2 AND storage_mode = 'shared'
            FOR UPDATE`,
          [input.server_id, databaseName],
        );
        if (existingTarget.rowCount) {
          if (existingTarget.rows[0].lifecycle_state !== 'error') {
            throw new HttpError(409, 'shared_target_already_registered');
          }
          targetId = existingTarget.rows[0].target_id;
          await registry.query(
            `UPDATE app.storage_targets
                SET is_default_shared = true, lifecycle_state = 'provisioning',
                    schema_version = $2, readiness_verified_at = NULL,
                    readiness_error = NULL, updated_at = now()
              WHERE target_id = $1`,
            [targetId, schemaVersion],
          );
        } else {
          const target = await registry.query(
            `INSERT INTO app.storage_targets
               (server_id, database_name, storage_mode, is_default_shared, lifecycle_state, schema_version)
             VALUES ($1, $2, 'shared', true, 'provisioning', $3)
             RETURNING target_id`,
            [input.server_id, databaseName, schemaVersion],
          );
          targetId = target.rows[0].target_id;
        }
        const operation = await registry.query(
          `INSERT INTO app.storage_operations
             (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by, started_at)
           VALUES ('provision', NULL, $1, $2::jsonb, 'running', 'super_admin_shared_target', now())
           RETURNING operation_id`,
          [`shared-target:${input.server_id}:${databaseName}:${randomUUID()}`, JSON.stringify({
            environment: process.env.NODE_ENV || 'production',
            server_id: input.server_id,
            target_id: targetId,
            database_name: databaseName,
            storage_mode: 'shared',
            schema_version: schemaVersion,
          })],
        );
        operationId = operation.rows[0].operation_id;
        await registry.query('COMMIT');
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }

      await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
      databaseCreated = true;
      tenantAdmin = await connectClientWithRetry(
        adminConnectionStringForTarget(input.server_id, databaseName, process.env), options,
      );
      const schema = readFileSync(join(process.cwd(), 'migrations/tenant-schema.sql'), 'utf8');
      await tenantAdmin.query(schema);
      await configureTenantRuntimeRole(tenantAdmin, input.server_id, process.env);
      await admin.query(`GRANT CONNECT ON DATABASE ${quoteIdentifier(databaseName)} TO app_runtime, app_superadmin`);
      await applyTenantMigrations(tenantAdmin);
      await assertTenantRlsSecurity(tenantAdmin, `${input.server_id}/${databaseName}`);

      const runtime = await connectClientWithRetry(
        runtimeConnectionStringForTarget(input.server_id, databaseName, process.env), options,
      );
      try {
        await runtime.query('SELECT 1');
      } finally {
        await runtime.end().catch(() => {});
      }

      await registry.query('BEGIN');
      try {
        await registry.query(
          `UPDATE app.storage_targets
              SET lifecycle_state = 'ready', readiness_verified_at = now(),
                  schema_version = $2, readiness_error = NULL, updated_at = now()
            WHERE target_id = $1 AND lifecycle_state = 'provisioning'`,
          [targetId, schemaVersion],
        );
        const defaultPolicy = await registry.query(
          `INSERT INTO app.storage_default_policy
             (policy_id, default_server_id, default_mode, default_shared_target_id, updated_by)
           VALUES (1, $1, 'shared', $2, 'shared_target_bootstrap')
           ON CONFLICT (policy_id) DO NOTHING
           RETURNING policy_id`,
          [input.server_id, targetId],
        );
        await registry.query(
          `UPDATE app.storage_operations SET status = 'succeeded', completed_at = now()
            WHERE operation_id = $1 AND status = 'running'`,
          [operationId],
        );
        await registry.query(
          `INSERT INTO public.platform_audit_log
             (actor_type, actor_email, action, metadata)
           VALUES ('super_admin', 'super_admin', 'shared_storage_target_provisioned', $1::jsonb)`,
          [JSON.stringify({
            server_id: input.server_id, target_id: targetId, database_name: databaseName,
            schema_version: schemaVersion, default_policy_initialized: Boolean(defaultPolicy.rowCount),
          })],
        );
        if (defaultPolicy.rowCount) {
          await registry.query(
            `INSERT INTO public.platform_audit_log
               (actor_type, actor_email, action, metadata)
             VALUES ('system', 'storage-bootstrap', 'storage_default_policy_initialized', $1::jsonb)`,
            [JSON.stringify({ default_mode: 'shared', default_server_id: input.server_id, default_shared_target_id: targetId })],
          );
        }
        await registry.query('COMMIT');
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }
      return { target: { target_id: targetId, server_id: input.server_id, database_name: databaseName, storage_mode: 'shared', lifecycle_state: 'ready' } };
    } catch (error) {
      if (tenantAdmin) {
        await tenantAdmin.end().catch(() => {});
        tenantAdmin = undefined;
      }
      let cleanupFailed = false;
      if (databaseCreated) {
        try {
          await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`);
        } catch (cleanupError) {
          cleanupFailed = true;
          req.log.error({ err: cleanupError, serverId: input.server_id, databaseName }, 'Shared target provisioning cleanup failed');
        }
      }
      if (targetId && registry) {
        await registry.query(
          `UPDATE app.storage_targets
              SET lifecycle_state = 'error', is_default_shared = false,
                  readiness_verified_at = NULL, readiness_error = $2, updated_at = now()
            WHERE target_id = $1`,
          [targetId, (error instanceof Error ? error.message : 'shared_target_provisioning_failed').slice(0, 1900)],
        ).catch(() => {});
      }
      if (operationId && registry) {
        await registry.query(
          `UPDATE app.storage_operations
              SET status = 'failed', last_error = $2, completed_at = now()
            WHERE operation_id = $1 AND status <> 'succeeded'`,
          [operationId, (error instanceof Error ? error.message : 'shared_target_provisioning_failed').slice(0, 3900)],
        ).catch(() => {});
      }
      if (error instanceof HttpError) throw error;
      req.log.error({ err: error, serverId: input.server_id, databaseName, cleanupFailed }, 'Shared target provisioning failed');
      throw new HttpError(500, cleanupFailed ? 'shared_target_cleanup_pending' : 'shared_target_provisioning_failed');
    } finally {
      if (tenantAdmin) await tenantAdmin.end().catch(() => {});
      await admin.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });

  // Read-only catalog for the Super Admin creation UI. This does not connect to
  // external servers, create infrastructure, or select a global default.
  app.get('/storage/default-policy', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const result = await registry.query(
        `SELECT default_mode, default_server_id, default_shared_target_id, updated_at, updated_by
           FROM app.storage_default_policy WHERE policy_id = 1`,
      );
      return {
        policy: result.rows[0]
          ? { ...result.rows[0], configured: true }
          : {
              default_mode: 'shared',
              default_server_id: null,
              default_shared_target_id: null,
              configured: false,
            },
      };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/storage/default-policy', async (req) => {
    const input = StorageDefaultPolicyInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      try {
        const server = await registry.query(
          'SELECT 1 FROM app.storage_servers WHERE server_id = $1 AND enabled = true FOR SHARE',
          [input.default_server_id],
        );
        if (!server.rowCount) throw new HttpError(409, 'storage_server_not_enabled');
        if (input.default_mode === 'shared') {
          const target = await registry.query(
            `SELECT 1 FROM app.storage_targets
              WHERE target_id = $1 AND server_id = $2 AND storage_mode = 'shared'
                AND is_default_shared = true AND lifecycle_state = 'ready'
                AND schema_version IS NOT NULL AND readiness_verified_at IS NOT NULL
              FOR SHARE`,
            [input.default_shared_target_id, input.default_server_id],
          );
          if (!target.rowCount) throw new HttpError(409, 'shared_target_not_ready');
        }
        const saved = await registry.query(
          `INSERT INTO app.storage_default_policy
             (policy_id, default_server_id, default_mode, default_shared_target_id, updated_at, updated_by)
           VALUES (1, $1, $2, $3, now(), 'super_admin')
           ON CONFLICT (policy_id) DO UPDATE SET
             default_server_id = EXCLUDED.default_server_id,
             default_mode = EXCLUDED.default_mode,
             default_shared_target_id = EXCLUDED.default_shared_target_id,
             updated_at = now(),
             updated_by = 'super_admin'
           RETURNING default_mode, default_server_id, default_shared_target_id, updated_at, updated_by`,
          [input.default_server_id, input.default_mode, input.default_shared_target_id ?? null],
        );
        await registry.query(
          `INSERT INTO public.platform_audit_log
             (actor_type, actor_email, action, metadata)
           VALUES ('super_admin', 'super_admin', 'storage_default_policy_updated', $1::jsonb)`,
          [JSON.stringify({
            default_mode: input.default_mode,
            default_server_id: input.default_server_id,
            default_shared_target_id: input.default_shared_target_id ?? null,
          })],
        );
        await registry.query('COMMIT');
        return { saved: true, policy: saved.rows[0] };
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/storage/creation-options', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const result = await registry.query(
        `SELECT s.server_id, s.display_name, s.provider,
                t.target_id AS shared_target_id, t.database_name AS shared_database_name
           FROM app.storage_servers s
           LEFT JOIN app.storage_targets t
             ON t.server_id = s.server_id AND t.storage_mode = 'shared'
            AND t.is_default_shared = true AND t.lifecycle_state = 'ready'
            AND t.schema_version IS NOT NULL AND t.readiness_verified_at IS NOT NULL
          WHERE s.enabled = true
          ORDER BY s.display_name, s.server_id`,
      );
      return { servers: result.rows.map((row) => ({
        server_id: row.server_id, display_name: row.display_name, provider: row.provider,
        shared_target: row.shared_target_id ? {
          target_id: row.shared_target_id, database_name: row.shared_database_name,
        } : null,
      })) };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/channel-entitlements', async (req) => {
    const { page } = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).parse(req.query);
    const pageSize = 50;
    const offset = (page - 1) * pageSize;
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const businesses = await registry.query(
        `SELECT b.id, b.name, b.slug, b.status,
                COALESCE((SELECT e.enabled FROM public.platform_channel_entitlements e
                           WHERE e.tenant_id = b.id AND e.channel = 'push'), false) AS push_enabled,
                COALESCE((SELECT e.enabled FROM public.platform_channel_entitlements e
                           WHERE e.tenant_id = b.id AND e.channel = 'sms'), false)
                  AND (COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l
                                  WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'sms'), 0)
                       + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a
                                    WHERE a.tenant_id = b.id AND a.channel = 'sms'
                                      AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) > 0
                  AND app.is_tenant_subscription_accessible(b.id) AS sms_enabled,
                COALESCE((SELECT e.enabled FROM public.platform_channel_entitlements e
                           WHERE e.tenant_id = b.id AND e.channel = 'whatsapp'), false)
                  AND (COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l
                                  WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'whatsapp'), 0)
                       + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a
                                    WHERE a.tenant_id = b.id AND a.channel = 'whatsapp'
                                      AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) > 0
                  AND app.is_tenant_subscription_accessible(b.id) AS whatsapp_enabled,
                COALESCE(s.plan_code, 'standard') AS plan_code,
                app.is_tenant_subscription_accessible(b.id) AS communication_accessible,
                (GREATEST(0, COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'sms'), 0) + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a WHERE a.tenant_id = b.id AND a.channel = 'sms' AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) > 0) AS sms_plan_enabled,
                COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l
                           WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'sms'), 0) AS sms_base_monthly_limit,
                COALESCE((SELECT sum(a.quantity_delta)::int FROM public.platform_business_communication_allowances a
                           WHERE a.tenant_id = b.id AND a.channel = 'sms'
                             AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)::int AS sms_adjustments,
                GREATEST(0, COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l
                                      WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'sms'), 0)
                         + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a
                                      WHERE a.tenant_id = b.id AND a.channel = 'sms'
                                        AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) AS sms_monthly_limit,
                (GREATEST(0, COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l
                                               WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'whatsapp'), 0)
                          + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a
                                       WHERE a.tenant_id = b.id AND a.channel = 'whatsapp'
                                         AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) > 0) AS whatsapp_plan_enabled,
                GREATEST(0, COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits l
                                      WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'whatsapp'), 0)
                         + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a
                                      WHERE a.tenant_id = b.id AND a.channel = 'whatsapp'
                                        AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) AS whatsapp_monthly_limit,
                COUNT(*) OVER()::int AS total_count
           FROM public.businesses b
           LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
          ORDER BY b.created_at DESC, b.name
          LIMIT $1 OFFSET $2`,
        [pageSize, offset],
      );
      const planLimits = await registry.query(
        'SELECT plan_code, channel, enabled, monthly_limit, updated_at FROM public.platform_communication_plan_limits ORDER BY plan_code, channel',
      );
      return { businesses: businesses.rows, plan_limits: planLimits.rows, page, page_size: pageSize, total_count: businesses.rows[0]?.total_count ?? 0 };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/communication-plan-limits', async (req) => {
    const input = z.object({
      plan_code: z.enum(['standard', 'plus']),
      channel: z.enum(['sms', 'whatsapp']),
      enabled: z.boolean(),
      monthly_limit: z.number().int().min(1).max(1000000).nullable(),
    }).strict().refine((value) => !value.enabled || value.monthly_limit !== null, {
      message: 'enabled_channel_requires_monthly_limit',
    }).parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const saved = await registry.query(
        `INSERT INTO public.platform_communication_plan_limits
           (plan_code, channel, enabled, monthly_limit, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (plan_code, channel) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           monthly_limit = EXCLUDED.monthly_limit,
           updated_at = now()
         RETURNING plan_code, channel, enabled, monthly_limit, updated_at`,
        [input.plan_code, input.channel, input.enabled, input.monthly_limit],
      );
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata) VALUES ('super_admin', 'super_admin', 'communication_plan_limit_updated', $1::jsonb)",
        [JSON.stringify(input)],
      );
      await registry.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/communication-inventory', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const [providers, accounts, events, tenant_routes, businesses, manual_review, due_reconciliation] = await Promise.all([
        registry.query(
          `SELECT provider_code, display_name, adapter_key,
                  CASE WHEN provider_code = 'vibrate' THEN ARRAY['sms']::text[] ELSE supported_channels END AS supported_channels,
                  enabled, created_at, updated_at
             FROM public.platform_communication_providers
            WHERE adapter_key <> 'inventory_only'
            ORDER BY display_name, provider_code`,
        ),
        registry.query(
          `SELECT a.id, a.provider_code, p.display_name AS provider_name, p.adapter_key,
                  a.channel, a.account_label, a.external_account_ref, a.credential_reference,
                  a.sender_identity, a.enabled, a.currency, a.inventory_unit_policy,
                  a.available_units, a.reserved_units, a.consumed_units, a.purchased_units,
                  COALESCE((SELECT sum(e.available_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0) AS ledger_available_units,
                  COALESCE((SELECT sum(e.reserved_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0) AS ledger_reserved_units,
                  COALESCE((SELECT sum(e.consumed_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0) AS ledger_consumed_units,
                  COALESCE((SELECT sum(e.purchased_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0) AS ledger_purchased_units,
                  (a.available_units = COALESCE((SELECT sum(e.available_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0)
                   AND a.reserved_units = COALESCE((SELECT sum(e.reserved_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0)
                   AND a.consumed_units = COALESCE((SELECT sum(e.consumed_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0)
                   AND a.purchased_units = COALESCE((SELECT sum(e.purchased_delta) FROM public.platform_communication_provider_inventory_events e WHERE e.account_id = a.id), 0)) AS inventory_ledger_matches,
                  a.provider_reported_balance_units, a.provider_balance_checked_at,
                  a.provider_balance_error_code, a.provider_balance_source,
                  a.low_inventory_threshold, a.created_at, a.updated_at,
                  (r.account_id = a.id) AS route_selected,
                  (r.account_id = a.id AND r.enabled) AS route_enabled
             FROM public.platform_communication_provider_accounts a
             JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
             LEFT JOIN public.platform_communication_provider_channel_routes r
               ON r.channel = a.channel
            WHERE p.adapter_key <> 'inventory_only'
            ORDER BY a.channel, p.display_name, a.account_label`,
        ),
        registry.query(
          `SELECT e.id, e.account_id, a.provider_code, a.account_label, e.tenant_id,
                  b.name AS business_name, e.communication_id, e.event_type, e.units,
                  e.available_delta, e.reserved_delta, e.consumed_delta, e.purchased_delta,
                  e.external_reference, e.invoice_reference, e.amount_minor, e.vat_amount_minor,
                  e.currency, e.reason, e.actor_platform_account_id,
                  e.metadata->>'actor_email' AS actor_email, e.created_at
             FROM public.platform_communication_provider_inventory_events e
             JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
             JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
             LEFT JOIN public.businesses b ON b.id = e.tenant_id
            WHERE p.adapter_key <> 'inventory_only'
            ORDER BY e.created_at DESC, e.id DESC
            LIMIT 100`,
        ),
        registry.query(
          `SELECT r.tenant_id, b.name AS business_name, r.channel, r.account_id,
                  a.account_label, a.provider_code, r.enabled, r.updated_at
             FROM public.platform_communication_provider_tenant_routes r
             JOIN public.businesses b ON b.id = r.tenant_id
             JOIN public.platform_communication_provider_accounts a ON a.id = r.account_id
             JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
            WHERE p.adapter_key <> 'inventory_only'
            ORDER BY b.name, r.channel`,
        ),
        registry.query(
          `SELECT id, name FROM public.businesses WHERE status = 'active' ORDER BY name`,
        ),
        registry.query(
          `SELECT count(*)::int AS manual_review_count
             FROM public.platform_communication_dispatch_queue
            WHERE status = 'completed'
              AND provider_reconcile_manual_review_at IS NOT NULL`,
        ),
        registry.query(
          `SELECT
              count(*) FILTER (WHERE provider_status = 'unknown')::int AS unknown_due_count,
              count(*) FILTER (WHERE provider_status IN ('accepted', 'sent'))::int AS provider_status_due_count
             FROM public.platform_communication_dispatch_queue
            WHERE status = 'completed'
              AND provider_status IN ('unknown', 'accepted', 'sent')
              AND provider_reconcile_after_at IS NOT NULL
              AND provider_reconcile_after_at <= now()`,
        ),
      ]);
      return {
        providers: providers.rows, accounts: accounts.rows, recent_events: events.rows,
        tenant_routes: tenant_routes.rows, businesses: businesses.rows,
        monitoring: {
          manual_review_count: Number(manual_review.rows[0]?.manual_review_count ?? 0),
          unknown_due_count: Number(due_reconciliation.rows[0]?.unknown_due_count ?? 0),
          provider_status_due_count: Number(due_reconciliation.rows[0]?.provider_status_due_count ?? 0),
        },
      };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/communication-inventory/providers/:code', async (req) => {
    const { code } = z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/) }).parse(req.params);
    const input = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      if (!input.enabled) {
        // Wait for any in-flight dispatch batch using one of this provider's
        // accounts to finish before disabling the provider.
        const accountLocks = await registry.query(
          `SELECT id FROM public.platform_communication_provider_accounts
            WHERE provider_code = $1 ORDER BY id`,
          [code],
        );
        for (const account of accountLocks.rows as Array<{ id: string }>) {
          await registry.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
            [account.id],
          );
        }
      }
      const provider = await registry.query(
        `SELECT provider_code, adapter_key, enabled
           FROM public.platform_communication_providers
          WHERE provider_code = $1 FOR UPDATE`,
        [code],
      );
      if (!provider.rowCount) throw new HttpError(404, 'communication_provider_not_found');
      // Only adapters implemented in this codebase may be enabled. Vibrate
      // currently supports SMS; WhatsApp remains disabled until its own adapter
      // and template/number mapping are implemented.
      if (provider.rows[0].adapter_key === 'inventory_only') {
        throw new HttpError(409, 'internal_inventory_is_not_a_communication_provider');
      }
      if (input.enabled && provider.rows[0].adapter_key !== 'vibrate') {
        throw new HttpError(409, 'provider_adapter_not_ready');
      }
      if (input.enabled && provider.rows[0].adapter_key === 'vibrate') {
        const configuredAccounts = await registry.query(
          `SELECT credential_reference, sender_identity
             FROM public.platform_communication_provider_accounts
            WHERE provider_code = $1 AND channel = 'sms'`, [code],
        );
        const readyAccount = configuredAccounts.rows.find((account: { credential_reference: string | null; sender_identity: string | null }) => {
          const reference = account.credential_reference?.trim() ?? '';
          return /^[A-Z][A-Z0-9_]{1,127}$/.test(reference) && Boolean(process.env[reference]?.trim()) && Boolean(account.sender_identity?.trim());
        });
        if (!readyAccount) throw new HttpError(409, 'vibrate_account_credentials_and_sender_required');
      }
      const saved = await registry.query(
        `UPDATE public.platform_communication_providers
            SET enabled = $2, updated_at = now()
          WHERE provider_code = $1
          RETURNING provider_code, display_name, adapter_key, supported_channels, enabled, updated_at`,
        [code, input.enabled],
      );
      if (!input.enabled) {
        await registry.query(
          `UPDATE public.platform_communication_provider_channel_routes r
              SET enabled = false, updated_at = now()
             FROM public.platform_communication_provider_accounts a
            WHERE r.account_id = a.id AND a.provider_code = $1`,
          [code],
        );
      }
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_provider_updated', $2::jsonb)`,
        [actor.email, JSON.stringify({ provider_code: code, enabled: input.enabled })],
      );
      await registry.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/communication-inventory/accounts', async (req, reply) => {
    const input = z.object({
      provider_code: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
      channel: z.literal('sms'),
      account_label: z.string().trim().min(1).max(120),
      external_account_ref: z.string().trim().min(1).max(255),
      credential_reference: z.string().trim().min(1).max(128).nullable().optional(),
      sender_identity: z.string().trim().max(120).nullable().optional(),
      currency: z.string().regex(/^[A-Z]{3}$/).default('ILS'),
      inventory_unit_policy: z.enum(['btime_sms_segments', 'vibrate_256_chars', 'single_message']),
      low_inventory_threshold: z.number().int().min(0).max(1000000000).default(0),
      enabled: z.boolean().default(true),
    }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    if (input.provider_code === 'btime_internal') throw new HttpError(409, 'internal_inventory_is_not_a_communication_provider');
    if (input.provider_code === 'vibrate' && input.inventory_unit_policy !== 'vibrate_256_chars') {
      throw new HttpError(400, 'vibrate_sms_requires_vibrate_unit_policy');
    }
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const provider = await registry.query(
        'SELECT supported_channels, enabled, adapter_key FROM public.platform_communication_providers WHERE provider_code = $1 FOR UPDATE',
        [input.provider_code],
      );
      if (!provider.rowCount) throw new HttpError(404, 'communication_provider_not_found');
      if (provider.rows[0].adapter_key === 'inventory_only') throw new HttpError(409, 'internal_inventory_is_not_a_communication_provider');
      if (!(provider.rows[0].supported_channels as string[]).includes(input.channel)) {
        throw new HttpError(400, 'provider_channel_not_supported');
      }
      const inserted = await registry.query(
        `INSERT INTO public.platform_communication_provider_accounts
           (provider_code, channel, account_label, external_account_ref, credential_reference,
            sender_identity, enabled, currency, inventory_unit_policy, low_inventory_threshold)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, provider_code, channel, account_label, external_account_ref, enabled,
                   currency, inventory_unit_policy, available_units, reserved_units,
                   consumed_units, purchased_units, low_inventory_threshold`,
        [input.provider_code, input.channel, input.account_label, input.external_account_ref,
          input.credential_reference ?? null, input.sender_identity ?? null,
          false,
          input.currency, input.inventory_unit_policy, input.low_inventory_threshold],
      );
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log
           (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_account_created', $2::jsonb)`,
        [actor.email, JSON.stringify({ ...input, account_id: inserted.rows[0].id })],
      );
      await registry.query('COMMIT');
      return reply.code(201).send(inserted.rows[0]);
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      if ((error as { code?: string })?.code === '23505') {
        throw new HttpError(409, 'communication_provider_account_already_exists');
      }
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/communication-inventory/accounts/:id', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = z.object({
      account_label: z.string().trim().min(1).max(120),
      credential_reference: z.string().trim().min(1).max(128).nullable(),
      sender_identity: z.string().trim().max(120).nullable(),
      enabled: z.boolean(),
      low_inventory_threshold: z.number().int().min(0).max(1000000000),
    }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      if (!input.enabled) {
        // Use the same advisory-lock key as the provider dispatch Worker.
        // Disabling waits for the current batch instead of racing between the
        // Worker's final enabled-state check and the provider request.
        await registry.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
          [id],
        );
      }
      const account = await registry.query(
        `SELECT a.id, a.provider_code, a.channel, a.credential_reference, a.sender_identity,
                a.enabled AS account_enabled, p.enabled AS provider_enabled
           FROM public.platform_communication_provider_accounts a
           JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
          WHERE a.id = $1 FOR UPDATE OF a, p`,
        [id],
      );
      if (!account.rowCount) throw new HttpError(404, 'communication_provider_account_not_found');
      if (input.enabled && !account.rows[0].provider_enabled) {
        throw new HttpError(409, 'communication_provider_disabled');
      }
      if (input.enabled && account.rows[0].provider_code === 'vibrate') {
        const reference = String(account.rows[0].credential_reference ?? '').trim();
        if (!/^[A-Z][A-Z0-9_]{1,127}$/.test(reference) || !process.env[reference]?.trim() ||
            !String(account.rows[0].sender_identity ?? '').trim() || account.rows[0].channel !== 'sms') {
          throw new HttpError(409, 'vibrate_account_credentials_and_sender_required');
        }
      }
      const saved = await registry.query(
        `UPDATE public.platform_communication_provider_accounts
            SET account_label = $2, credential_reference = $3, sender_identity = $4,
                enabled = $5, low_inventory_threshold = $6, updated_at = now()
          WHERE id = $1
          RETURNING id, provider_code, channel, account_label, external_account_ref,
                    credential_reference, sender_identity, enabled, currency, inventory_unit_policy,
                    available_units, reserved_units, consumed_units, purchased_units, low_inventory_threshold`,
        [id, input.account_label, input.credential_reference, input.sender_identity,
          input.enabled, input.low_inventory_threshold],
      );
      if (!input.enabled) {
        await registry.query(
          `UPDATE public.platform_communication_provider_channel_routes
              SET enabled = false, updated_at = now()
            WHERE account_id = $1`,
          [id],
        );
      }
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_account_updated', $2::jsonb)`,
        [actor.email, JSON.stringify({ account_id: id, ...input })],
      );
      await registry.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/communication-inventory/routes/:channel', async (req) => {
    const { channel } = z.object({ channel: z.literal('sms') }).parse(req.params);
    const input = z.object({ account_id: z.string().uuid(), enabled: z.boolean() }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const account = await registry.query(
        `SELECT a.id, a.channel, a.enabled AS account_enabled, p.enabled AS provider_enabled,
                p.supported_channels
           FROM public.platform_communication_provider_accounts a
           JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
          WHERE a.id = $1 FOR UPDATE OF a, p`,
        [input.account_id],
      );
      if (!account.rowCount || account.rows[0].channel !== channel) {
        throw new HttpError(404, 'communication_provider_account_not_found');
      }
      if (input.enabled && !(account.rows[0].supported_channels as string[]).includes(channel)) {
        throw new HttpError(409, 'provider_channel_not_supported');
      }
      if (input.enabled && (!account.rows[0].account_enabled || !account.rows[0].provider_enabled)) {
        throw new HttpError(409, 'communication_provider_account_or_provider_disabled');
      }
      const saved = await registry.query(
        `INSERT INTO public.platform_communication_provider_channel_routes (channel, account_id, enabled, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (channel) DO UPDATE SET account_id = EXCLUDED.account_id,
           enabled = EXCLUDED.enabled, updated_at = now()
         RETURNING channel, account_id, enabled, updated_at`,
        [channel, input.account_id, input.enabled],
      );
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_route_updated', $2::jsonb)`,
        [actor.email, JSON.stringify({ channel, ...input })],
      );
      await registry.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/communication-inventory/tenant-routes/:tenantId/:channel', async (req) => {
    const { tenantId, channel } = z.object({
      tenantId: z.string().uuid(),
      channel: z.literal('sms'),
    }).parse(req.params);
    const input = z.object({
      account_id: z.string().uuid(),
      enabled: z.boolean(),
    }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const business = await registry.query(
        'SELECT id FROM public.businesses WHERE id = $1 FOR UPDATE',
        [tenantId],
      );
      if (!business.rowCount) throw new HttpError(404, 'business_not_found');
      const account = await registry.query(
        `SELECT a.id, a.channel, a.enabled AS account_enabled, p.enabled AS provider_enabled
           FROM public.platform_communication_provider_accounts a
           JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
          WHERE a.id = $1 FOR UPDATE OF a, p`,
        [input.account_id],
      );
      if (!account.rowCount || account.rows[0].channel !== channel) {
        throw new HttpError(404, 'communication_provider_account_not_found');
      }
      if (input.enabled && (!account.rows[0].account_enabled || !account.rows[0].provider_enabled)) {
        throw new HttpError(409, 'communication_provider_account_or_provider_disabled');
      }
      const saved = await registry.query(
        `INSERT INTO public.platform_communication_provider_tenant_routes
           (tenant_id, channel, account_id, enabled, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (tenant_id, channel) DO UPDATE
           SET account_id = EXCLUDED.account_id, enabled = EXCLUDED.enabled, updated_at = now()
         RETURNING tenant_id, channel, account_id, enabled, updated_at`,
        [tenantId, channel, input.account_id, input.enabled],
      );
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_tenant_route_updated', $2::jsonb)`,
        [actor.email, JSON.stringify({ tenant_id: tenantId, channel, ...input })],
      );
      await registry.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.delete('/communication-inventory/tenant-routes/:tenantId/:channel', async (req) => {
    const { tenantId, channel } = z.object({
      tenantId: z.string().uuid(),
      channel: z.enum(['sms', 'whatsapp']),
    }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const removed = await registry.query(
        `DELETE FROM public.platform_communication_provider_tenant_routes
          WHERE tenant_id = $1 AND channel = $2
          RETURNING tenant_id, channel, account_id`,
        [tenantId, channel],
      );
      if (!removed.rowCount) throw new HttpError(404, 'communication_provider_tenant_route_not_found');
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_tenant_route_removed', $2::jsonb)`,
        [actor.email, JSON.stringify({ ...removed.rows[0] })],
      );
      await registry.query('COMMIT');
      return { removed: true, ...removed.rows[0] };
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/communication-inventory/accounts/:id/movements', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = z.object({
      event_type: z.enum(['purchase', 'opening_balance', 'credit', 'refund', 'debit', 'purchase_reversal', 'consumption_adjustment']),
      idempotency_key: z.string().trim().min(1).max(256),
      units: z.number().int().min(1).max(1000000000),
      external_reference: z.string().trim().max(255).nullable().optional(),
      invoice_reference: z.string().trim().max(255).nullable().optional(),
      amount_minor: z.number().int().min(0).max(100000000000).nullable().optional(),
      vat_amount_minor: z.number().int().min(0).max(100000000000).nullable().optional(),
      currency: z.string().regex(/^[A-Z]{3}$/).default('ILS'),
      reason: z.string().trim().min(3).max(500),
      consumed_delta: z.number().int().min(-1000000000).max(1000000000).optional(),
    }).strict().superRefine((value, ctx) => {
      if (value.event_type === 'consumption_adjustment' &&
          (value.consumed_delta == null || value.consumed_delta === 0 || Math.abs(value.consumed_delta) !== value.units)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'consumption_adjustment_requires_matching_signed_delta' });
      }
      if (value.event_type !== 'consumption_adjustment' && value.consumed_delta != null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'consumed_delta_only_valid_for_consumption_adjustment' });
      }
    }).parse(req.body);
    const actor = await resolveSuperAdminActor(req);
    const { recordProviderInventoryMovement } = await import('../communicationInventory');
    const result = await recordProviderInventoryMovement({
      accountId: id,
      eventType: input.event_type,
      idempotencyKey: input.idempotency_key,
      units: input.units,
      externalReference: input.external_reference ?? null,
      invoiceReference: input.invoice_reference ?? null,
      amountMinor: input.amount_minor ?? null,
      vatAmountMinor: input.vat_amount_minor ?? null,
      currency: input.currency,
      reason: input.reason,
      actorPlatformAccountId: actor.id,
      consumedDelta: input.consumed_delta,
      metadata: { actor_email: actor.email, source: 'platform_admin' },
    });
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_inventory_movement_recorded', $2::jsonb)`,
        [actor.email, JSON.stringify({ account_id: id, ...input, applied: result.applied })],
      );
    } finally {
      await registry.end().catch(() => {});
    }
    return reply.code(result.applied ? 201 : 200).send(result);
  });


  // Central communication queue is deliberately opt-in: no queue data is loaded
  // until a super-admin submits an explicit search.
  app.get('/communication-queue', async (req) => {
    const input = z.object({
      search: z.string().trim().max(120).default(''),
      tenant_id: z.string().uuid().optional(),
      status: z.string().trim().max(40).default(''),
      channel: z.enum(['sms', 'whatsapp']).optional(),
      provider_status: z.string().trim().max(40).default(''),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      manual_review_only: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
      settlement_state: z.string().trim().max(40).default(''),
      page: z.coerce.number().int().min(1).max(10000).default(1),
    }).parse(req.query);
    if (!input.search && !input.tenant_id && !input.status && !input.channel &&
        !input.provider_status && !input.from && !input.to && !input.manual_review_only && !input.settlement_state) {
      throw new HttpError(400, 'communication_queue_search_filter_required',
        'יש לבחור לפחות מסנן אחד לפני חיפוש בתור.');
    }
    if (input.from && input.to && new Date(input.from) > new Date(input.to)) {
      throw new HttpError(400, 'communication_queue_invalid_date_range');
    }
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const values = [
        input.search, input.tenant_id ?? null, input.status, input.channel ?? null,
        input.provider_status, input.from ?? null, input.to ?? null, input.manual_review_only,
        input.settlement_state,
      ];
      const where = `
        ($1::text = '' OR b.name ILIKE '%' || $1 || '%' OR b.slug ILIKE '%' || $1 || '%'
          OR q.communication_id::text ILIKE '%' || $1 || '%'
          OR COALESCE(q.last_error_code, '') ILIKE '%' || $1 || '%'
          OR COALESCE(q.provider_response_code, '') ILIKE '%' || $1 || '%')
        AND ($2::uuid IS NULL OR q.tenant_id = $2)
        AND ($3::text = '' OR q.status = $3)
        AND ($4::text IS NULL OR q.channel = $4)
        AND ($5::text = '' OR COALESCE(q.provider_status, '') = $5)
        AND ($6::timestamptz IS NULL OR q.created_at >= $6)
        AND ($7::timestamptz IS NULL OR q.created_at <= $7)
        AND (NOT $8::boolean OR q.provider_reconcile_manual_review_at IS NOT NULL)
        AND ($9::text = '' OR q.provider_inventory_settlement_state = $9)`;
      const count = await registry.query(
        `SELECT count(*)::int AS total
           FROM public.platform_communication_dispatch_queue q
           LEFT JOIN public.businesses b ON b.id = q.tenant_id
          WHERE ${where}`,
        values,
      );
      const pageSize = 50;
      const offset = (input.page - 1) * pageSize;
      const rows = await registry.query(
        `SELECT q.id, 'central'::text AS source, q.tenant_id, (b.id IS NOT NULL) AS business_exists, COALESCE(b.name, 'עסק שנמחק') AS business_name, COALESCE(b.slug, '') AS business_slug,
                q.communication_id, q.channel, q.event_type, q.status, q.attempt_count,
                q.capacity_attempt_count, q.available_at, q.locked_until, q.locked_by,
                q.last_error_code, q.provider_name, q.provider_message_id, q.provider_run_id,
                q.provider_status, q.provider_response_code, q.provider_response_at,
                q.provider_status_source, q.provider_account_id, a.account_label AS provider_account_label,
                q.provider_inventory_reserved_units, q.provider_inventory_reservation_key,
                q.provider_inventory_settlement_state, q.provider_inventory_settlement_last_attempt_at,
                q.provider_inventory_settlement_last_error_code,
                q.provider_reconcile_attempt_count, q.provider_reconcile_after_at,
                q.provider_reconcile_last_error_code, q.provider_reconcile_manual_review_at,
                q.created_at, q.updated_at, q.completed_at
           FROM public.platform_communication_dispatch_queue q
           LEFT JOIN public.businesses b ON b.id = q.tenant_id
           LEFT JOIN public.platform_communication_provider_accounts a ON a.id = q.provider_account_id
          WHERE ${where}
          ORDER BY q.created_at DESC, q.id DESC
          LIMIT $10 OFFSET $11`,
        [...values, pageSize, offset],
      );
      let outboxOnlyRows: Array<Record<string, unknown>> = [];
      let outboxOnlyTotal = 0;
      if (input.tenant_id && !input.manual_review_only &&
          (!input.settlement_state || input.settlement_state === 'not_reserved')) {
        const business = await registry.query(
          'SELECT name, slug FROM public.businesses WHERE id = $1',
          [input.tenant_id],
        );
        if (business.rowCount) {
          const tenant = await connectClientWithRetry(await getTenantAdminConnectionString(registry, input.tenant_id), {
            ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
          });
          try {
            await tenant.query("SELECT set_config('app.current_tenant', $1, false)", [input.tenant_id]);
            const centralIds = await registry.query(
              `SELECT communication_id
                 FROM public.platform_communication_dispatch_queue
                WHERE tenant_id = $1
                  AND created_at >= COALESCE($2::timestamptz, now() - interval '90 days')
                  AND created_at <= COALESCE($3::timestamptz, now())
                LIMIT 20000`,
              [input.tenant_id, input.from ?? null, input.to ?? null],
            );
            const centralCommunicationIds = centralIds.rows.map((row: { communication_id: string }) => row.communication_id);
            const outboxResult = await tenant.query(
              `SELECT count(*) OVER()::int AS total,
                      'outbox:' || o.id::text AS id, 'tenant_outbox'::text AS source,
                      $1::uuid AS tenant_id, true AS business_exists, $2::text AS business_name,
                      $3::text AS business_slug, o.id AS communication_id, o.channel, o.event_type,
                      o.status, o.provider_quota_units_reserved AS btime_quota_units_reserved,
                      o.provider_units_reserved AS tenant_provider_reserved_units,
                      COALESCE(NULLIF(to_jsonb(o)->>'retry_attempt_count', '')::int, 0) AS attempt_count,
                      COALESCE(NULLIF(to_jsonb(o)->>'capacity_attempt_count', '')::int, 0) AS capacity_attempt_count,
                      COALESCE(NULLIF(to_jsonb(o)->>'next_attempt_at', '')::timestamptz, o.updated_at) AS available_at,
                      NULLIF(to_jsonb(o)->>'locked_until', '')::timestamptz AS locked_until,
                      NULLIF(to_jsonb(o)->>'locked_by', '') AS locked_by,
                      o.last_error_code, o.provider_name, o.provider_message_id, o.provider_run_id,
                      o.provider_status, o.provider_response_code,
                      NULLIF(to_jsonb(o)->>'provider_response_at', '')::timestamptz AS provider_response_at,
                      o.provider_status_source, NULL::uuid AS provider_account_id,
                      NULL::text AS provider_account_label, 0::int AS provider_inventory_reserved_units,
                      NULL::text AS provider_inventory_reservation_key, 'not_reserved'::text AS provider_inventory_settlement_state,
                      NULL::timestamptz AS provider_inventory_settlement_last_attempt_at,
                      NULL::text AS provider_inventory_settlement_last_error_code,
                      COALESCE(NULLIF(to_jsonb(o)->>'provider_reconcile_attempt_count', '')::int, 0) AS provider_reconcile_attempt_count,
                      NULLIF(to_jsonb(o)->>'provider_reconcile_after_at', '')::timestamptz AS provider_reconcile_after_at,
                      NULLIF(to_jsonb(o)->>'provider_reconcile_last_error_code', '') AS provider_reconcile_last_error_code,
                      NULLIF(to_jsonb(o)->>'provider_reconcile_manual_review_at', '')::timestamptz AS provider_reconcile_manual_review_at,
                      o.created_at, o.updated_at,
                      NULLIF(to_jsonb(o)->>'completed_at', '')::timestamptz AS completed_at
                 FROM public.communication_outbox o
                WHERE o.tenant_id = $1
                  AND NOT (o.id = ANY($4::uuid[]))
                  AND (COALESCE($5::text, '') = '' OR o.id::text ILIKE '%' || $5 || '%'
                    OR COALESCE(o.last_error_code, '') ILIKE '%' || $5 || '%'
                    OR COALESCE(o.provider_response_code, '') ILIKE '%' || $5 || '%')
                  AND ($6::text IS NULL OR o.channel = $6)
                  AND (COALESCE($7::text, '') = '' OR COALESCE(o.provider_status, '') = $7)
                  AND (COALESCE($8::text, '') = '' OR o.status = $8)
                  AND o.created_at >= COALESCE($9::timestamptz, now() - interval '90 days')
                  AND o.created_at <= COALESCE($10::timestamptz, now())
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT 100`,
              [input.tenant_id, business.rows[0].name, business.rows[0].slug, centralCommunicationIds,
                input.search ?? '', input.channel ?? null, input.provider_status ?? '', input.status ?? '',
                input.from ?? null, input.to ?? null],
            );
            const outboxIds = outboxResult.rows.map((row: { communication_id: string }) => row.communication_id);
            const ledgerByCommunication = outboxIds.length ? await registry.query(
              `SELECT communication_id,
                      GREATEST(0, sum(reserved_delta))::int AS reserved_units,
                      GREATEST(0, sum(consumed_delta))::int AS consumed_units,
                      (array_agg(event_type ORDER BY created_at DESC))[1] AS latest_event_type,
                      max(created_at) AS last_attempt_at
                 FROM public.platform_communication_provider_inventory_events
                WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])
                GROUP BY communication_id`,
              [input.tenant_id, outboxIds],
            ) : { rows: [] as Array<Record<string, unknown>> };
            const ledgerMap = new Map<string, Record<string, unknown>>(
              ledgerByCommunication.rows.map((row: Record<string, unknown>) =>
                [String(row.communication_id), row] as const,
              ),
            );
            outboxOnlyRows = outboxResult.rows.map((row: Record<string, unknown>) => {
              const ledger = ledgerMap.get(String(row.communication_id)) as Record<string, unknown> | undefined;
              const reservedUnits = Number(ledger?.reserved_units ?? 0);
              const consumedUnits = Number(ledger?.consumed_units ?? 0);
              const latestEventType = String(ledger?.latest_event_type ?? '');
              return {
                ...row,
                provider_inventory_reserved_units: reservedUnits,
                provider_inventory_settlement_state: reservedUnits > 0 ? 'manual_review'
                  : consumedUnits > 0 ? 'settled_consumed'
                    : latestEventType === 'release' ? 'settled_released' : 'not_reserved',
                provider_inventory_settlement_last_attempt_at: ledger?.last_attempt_at ?? null,
                provider_inventory_settlement_last_error_code: reservedUnits > 0 ? 'central_queue_row_missing' : null,
              };
            });
            outboxOnlyTotal = Number(outboxResult.rows[0]?.total ?? 0);
          } finally {
            await tenant.end().catch(() => {});
          }
        }
      }
      let orphanInventoryRows: Array<Record<string, unknown>> = [];
      let orphanInventoryTotal = 0;
      if (input.tenant_id && !input.status && !input.provider_status &&
          (!input.settlement_state || input.settlement_state === 'manual_review')) {
        const visibleOutboxIds = outboxOnlyRows.map((row) => String(row.communication_id));
        const orphaned = await registry.query(
          `SELECT count(*) OVER()::int AS total,
                  'orphan:' || e.communication_id::text AS id,
                  'orphan_inventory'::text AS source,
                  e.tenant_id, (b.id IS NOT NULL) AS business_exists,
                  COALESCE(b.name, 'עסק שנמחק') AS business_name,
                  COALESCE(b.slug, '') AS business_slug,
                  e.communication_id, a.channel, 'orphan_inventory_reservation'::text AS event_type,
                  'manual_review'::text AS status, 0::int AS attempt_count, 0::int AS capacity_attempt_count,
                  max(e.created_at) AS available_at, NULL::timestamptz AS locked_until, NULL::text AS locked_by,
                  'central_queue_row_missing'::text AS last_error_code,
                  a.provider_code AS provider_name, NULL::text AS provider_message_id, NULL::text AS provider_run_id,
                  NULL::text AS provider_status, NULL::text AS provider_response_code,
                  NULL::timestamptz AS provider_response_at, NULL::text AS provider_status_source,
                  a.id AS provider_account_id, a.account_label AS provider_account_label,
                  GREATEST(0, sum(e.reserved_delta))::int AS provider_inventory_reserved_units,
                  (array_agg(e.idempotency_key ORDER BY e.created_at DESC))[1] AS provider_inventory_reservation_key,
                  'manual_review'::text AS provider_inventory_settlement_state,
                  max(e.created_at) AS provider_inventory_settlement_last_attempt_at,
                  'central_queue_row_missing'::text AS provider_inventory_settlement_last_error_code,
                  0::int AS provider_reconcile_attempt_count, NULL::timestamptz AS provider_reconcile_after_at,
                  NULL::text AS provider_reconcile_last_error_code, max(e.created_at) AS provider_reconcile_manual_review_at,
                  min(e.created_at) AS created_at, max(e.created_at) AS updated_at, NULL::timestamptz AS completed_at
             FROM public.platform_communication_provider_inventory_events e
             JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
             LEFT JOIN public.businesses b ON b.id = e.tenant_id
             LEFT JOIN public.platform_communication_dispatch_queue q
               ON q.tenant_id = e.tenant_id AND q.communication_id = e.communication_id
            WHERE e.tenant_id = $1 AND e.communication_id IS NOT NULL
              AND q.communication_id IS NULL
              AND NOT (e.communication_id = ANY($2::uuid[]))
              AND (COALESCE($3::text, '') = '' OR e.communication_id::text ILIKE '%' || $3 || '%'
                OR COALESCE(e.reason, '') ILIKE '%' || $3 || '%')
              AND ($4::text IS NULL OR a.channel = $4)
              AND e.created_at >= COALESCE($5::timestamptz, now() - interval '90 days')
              AND e.created_at <= COALESCE($6::timestamptz, now())
            GROUP BY e.tenant_id, b.id, b.name, b.slug, e.communication_id, a.id, a.channel, a.provider_code, a.account_label
           HAVING sum(e.reserved_delta) > 0
            ORDER BY max(e.created_at) DESC
            LIMIT 100`,
          [input.tenant_id, visibleOutboxIds, input.search ?? '', input.channel ?? null, input.from ?? null, input.to ?? null],
        );
        orphanInventoryRows = orphaned.rows;
        orphanInventoryTotal = Number(orphaned.rows[0]?.total ?? 0);
      }
      return {
        rows: rows.rows,
        outbox_only_rows: outboxOnlyRows,
        outbox_only_total: outboxOnlyTotal,
        orphan_inventory_rows: orphanInventoryRows,
        orphan_inventory_total: orphanInventoryTotal,
        page: input.page,
        page_size: pageSize,
        total: Number(count.rows[0]?.total ?? 0),
        total_pages: Math.ceil(Number(count.rows[0]?.total ?? 0) / pageSize),
      };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/communication-queue/:tenantId/:communicationId', async (req) => {
    const { tenantId, communicationId } = z.object({
      tenantId: z.string().uuid(), communicationId: z.string().uuid(),
    }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) {
      throw new HttpError(503, 'communication_queue_detail_unavailable');
    }
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    let tenant: pg.Client | undefined;
    try {
      const central = await registry.query(
`SELECT q.*, (b.id IS NOT NULL) AS business_exists,
                COALESCE(b.name, 'עסק שנמחק') AS business_name, COALESCE(b.slug, '') AS business_slug,
                a.provider_code, a.account_label AS provider_account_label,
                a.available_units AS account_available_units, a.reserved_units AS account_reserved_units,
                a.provider_reported_balance_units, a.provider_balance_checked_at,
                a.provider_balance_error_code
           FROM public.platform_communication_dispatch_queue q
           LEFT JOIN public.businesses b ON b.id = q.tenant_id
           LEFT JOIN public.platform_communication_provider_accounts a ON a.id = q.provider_account_id
          WHERE q.tenant_id = $1 AND q.communication_id = $2
          LIMIT 1`,
        [tenantId, communicationId],
      );
      if (!central.rowCount) {
        const business = await registry.query(
          'SELECT name, slug FROM public.businesses WHERE id = $1',
          [tenantId],
        );
        const inventoryEvents = await registry.query(
          `SELECT e.id, e.account_id, e.event_type, e.idempotency_key, e.units,
                  e.available_delta, e.reserved_delta, e.consumed_delta, e.purchased_delta,
                  e.reason, e.external_reference, e.created_at,
                  a.channel, a.provider_code, a.account_label
             FROM public.platform_communication_provider_inventory_events e
             LEFT JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
            WHERE e.tenant_id = $1 AND e.communication_id = $2
            ORDER BY e.created_at, e.id`,
          [tenantId, communicationId],
        );
        const reservedUnits = Math.max(0, inventoryEvents.rows.reduce(
          (sum: number, event: { reserved_delta?: number | string }) => sum + Number(event.reserved_delta ?? 0), 0,
        ));
        const consumedUnits = Math.max(0, inventoryEvents.rows.reduce(
          (sum: number, event: { consumed_delta?: number | string }) => sum + Number(event.consumed_delta ?? 0), 0,
        ));
        const latestInventoryEvent = inventoryEvents.rows[inventoryEvents.rows.length - 1] as Record<string, unknown> | undefined;
        const settlementState = reservedUnits > 0 ? 'manual_review'
          : consumedUnits > 0 ? 'settled_consumed'
            : latestInventoryEvent?.event_type === 'release' ? 'settled_released' : 'not_reserved';

        let item: Record<string, unknown> | null = null;
        if (business.rowCount) {
          try {
            tenant = new pg.Client({
              connectionString: await getTenantAdminConnectionString(registry, tenantId),
              connectionTimeoutMillis: 5000,
              ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
            });
            await tenant.connect();
            const outboxOnly = await tenant.query(
              `SELECT id, idempotency_key, appointment_id, appointment_start_at_snapshot,
                  appointment_updated_at_snapshot, channel, event_type, language, status,
                      recipient_phone_encrypted, message_text, quota_units,
                      provider_quota_units_reserved, provider_units_reserved,
                      provider_quota_units_consumed, provider_billed_units, provider_billing_confirmed,
                      provider_status, provider_name, provider_message_id, provider_run_id,
                      provider_response_code, provider_status_source, last_error_code,
                      created_at, updated_at, accepted_at, delivered_at, failed_at
                 FROM public.communication_outbox
                WHERE tenant_id = $1 AND id = $2`,
              [tenantId, communicationId],
            );
            if (outboxOnly.rowCount) item = outboxOnly.rows[0] as Record<string, unknown>;
          } catch (error) {
            if (reservedUnits <= 0) throw error;
          }
        }
        if (!item && reservedUnits <= 0) throw new HttpError(404, 'communication_queue_item_not_found');

        let recipientPhone: string | null = null;
        let messageText: string | null = null;
        let piiError: string | null = null;
        if (item) {
          try {
            const { decryptCommunicationPii } = await import('../customerPiiCrypto');
            recipientPhone = decryptCommunicationPii(tenantId, 'recipient_phone', String(item.recipient_phone_encrypted ?? ''));
            messageText = decryptCommunicationPii(tenantId, 'message_text', String(item.message_text ?? ''));
          } catch {
            piiError = 'customer_pii_decryption_unavailable';
          }
        }
        const safeOutbox = item
          ? (({ recipient_phone_encrypted: _phone, message_text: _text, ...safe }) => safe)(item)
          : null;
        return {
          central: {
            id: null,
            source: item ? 'tenant_outbox' : 'orphan_inventory',
            tenant_id: tenantId,
            business_exists: business.rows.length > 0,
            business_name: business.rows[0]?.name ?? 'עסק שנמחק',
            business_slug: business.rows[0]?.slug ?? '',
            communication_id: communicationId,
            channel: item?.channel ?? latestInventoryEvent?.channel ?? 'sms',
            event_type: item?.event_type ?? 'orphan_inventory_reservation',
            status: reservedUnits > 0 ? 'manual_review' : 'central_queue_missing',
            attempt_count: Number(item?.retry_attempt_count ?? 0),
            capacity_attempt_count: Number(item?.capacity_attempt_count ?? 0),
            available_at: item?.updated_at ?? latestInventoryEvent?.created_at ?? null,
            locked_until: null,
            locked_by: null,
            last_error_code: reservedUnits > 0 ? 'central_queue_row_missing' : item?.last_error_code ?? 'central_queue_missing',
            provider_name: item?.provider_name ?? latestInventoryEvent?.provider_code ?? null,
            provider_message_id: item?.provider_message_id ?? null,
            provider_run_id: item?.provider_run_id ?? null,
            provider_status: item?.provider_status ?? null,
            provider_response_code: item?.provider_response_code ?? null,
            provider_response_at: item?.provider_response_at ?? null,
            provider_status_source: item?.provider_status_source ?? null,
            provider_account_id: latestInventoryEvent?.account_id ?? null,
            provider_account_label: latestInventoryEvent?.account_label ?? null,
            provider_inventory_reserved_units: reservedUnits,
            provider_inventory_reservation_key: latestInventoryEvent?.idempotency_key ?? null,
            provider_inventory_settlement_state: settlementState,
            provider_inventory_settlement_last_attempt_at: latestInventoryEvent?.created_at ?? null,
            provider_inventory_settlement_last_error_code: reservedUnits > 0 ? 'central_queue_row_missing' : null,
            provider_reconcile_attempt_count: Number(item?.provider_reconcile_attempt_count ?? 0),
            provider_reconcile_after_at: item?.provider_reconcile_after_at ?? null,
            provider_reconcile_last_error_code: item?.provider_reconcile_last_error_code ?? null,
            provider_reconcile_manual_review_at: reservedUnits > 0
              ? latestInventoryEvent?.created_at ?? null : item?.provider_reconcile_manual_review_at ?? null,
            created_at: item?.created_at ?? inventoryEvents.rows[0]?.created_at ?? null,
            updated_at: item?.updated_at ?? latestInventoryEvent?.created_at ?? null,
            completed_at: item?.completed_at ?? null,
          },
          outbox: safeOutbox ? { ...safeOutbox, recipient_phone: recipientPhone, message_text: messageText, pii_error: piiError } : null,
          inventory_events: inventoryEvents.rows,
        };
      }
      const inventoryEvents = await registry.query(
        `SELECT id, event_type, units, available_delta, reserved_delta, consumed_delta,
                purchased_delta, reason, external_reference, created_at
           FROM public.platform_communication_provider_inventory_events
          WHERE tenant_id = $1 AND communication_id = $2
          ORDER BY created_at, id`,
        [tenantId, communicationId],
      );
      if (central.rows[0].business_exists !== true) {
        return { central: central.rows[0], outbox: null, inventory_events: inventoryEvents.rows };
      }
      tenant = new pg.Client({
        connectionString: await getTenantAdminConnectionString(registry, tenantId),
        connectionTimeoutMillis: 5000,
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await tenant.connect();
      const outbox = await tenant.query(
        `SELECT id, idempotency_key, appointment_id, appointment_start_at_snapshot,
                  appointment_updated_at_snapshot, channel, event_type, language, status,
                recipient_phone_encrypted, message_text, quota_units,
                provider_quota_units_reserved, provider_units_reserved,
                provider_quota_units_consumed, provider_billed_units, provider_billing_confirmed,
                provider_status, provider_name, provider_message_id, provider_run_id,
                provider_response_code, provider_status_source, last_error_code,
                created_at, updated_at, accepted_at, delivered_at, failed_at
           FROM public.communication_outbox
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, communicationId],
      );
      if (!outbox.rowCount) {
        return { central: central.rows[0], outbox: null, inventory_events: inventoryEvents.rows };
      }
      const item = outbox.rows[0] as Record<string, unknown>;
      let recipientPhone: string | null = null;
      let messageText: string | null = null;
      let piiError: string | null = null;
      try {
        const { decryptCommunicationPii } = await import('../customerPiiCrypto');
        recipientPhone = decryptCommunicationPii(tenantId, 'recipient_phone', String(item.recipient_phone_encrypted ?? ''));
        messageText = decryptCommunicationPii(tenantId, 'message_text', String(item.message_text ?? ''));
      } catch {
        piiError = 'customer_pii_decryption_unavailable';
      }
      const { recipient_phone_encrypted: _phone, message_text: _text, ...safeOutbox } = item;
      return {
        central: central.rows[0],
        outbox: { ...safeOutbox, recipient_phone: recipientPhone, message_text: messageText, pii_error: piiError },
        inventory_events: inventoryEvents.rows,
      };
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      await registry.end().catch(() => {});
    }
  });

  app.post('/communication-queue/:tenantId/:communicationId/retry', async (req) => {
    const { tenantId, communicationId } = z.object({
      tenantId: z.string().uuid(), communicationId: z.string().uuid(),
    }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    const retryLeaseOwner = 'manual-retry:' + randomUUID();
    let registryTransactionOpen = false;
    try {
      // Cross-database retry is a small recoverable saga. First reserve the
      // central queue row with a lease, then reopen the authoritative Tenant
      // Outbox, and only then release the queue row back to pending. If the
      // process crashes at either boundary, the ordinary Worker reclaims the
      // expired processing lease and reconciles against the Tenant Outbox.
      await registry.query('BEGIN');
      registryTransactionOpen = true;
      const row = await registry.query(
        `SELECT status, provider_status, provider_run_id, provider_inventory_reserved_units,
                attempt_count, capacity_attempt_count, last_error_code, created_at
           FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1 AND communication_id = $2
          FOR UPDATE`,
        [tenantId, communicationId],
      );
      if (!row.rowCount) throw new HttpError(404, 'communication_queue_item_not_found');
      const current = row.rows[0] as {
        status: string; provider_status: string | null; provider_run_id: string | null;
        provider_inventory_reserved_units: number; attempt_count: number; capacity_attempt_count: number;
        last_error_code: string | null; created_at: Date;
      };
      if (current.status !== 'failed' || current.provider_status !== null ||
          current.provider_run_id !== null || Number(current.provider_inventory_reserved_units) !== 0) {
        throw new HttpError(409, 'communication_queue_item_not_safely_retryable',
          'אפשר לנסות שוב רק לאחר כשל פנימי ודאי, לפני פנייה לספק וללא שריון פתוח.');
      }
      const actor = await resolveSuperAdminActor(req);
      const claimed = await registry.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'processing', attempt_count = 0, capacity_attempt_count = 0,
                provider_account_id = NULL, provider_inventory_reserved_units = 0,
                provider_inventory_reservation_key = NULL,
                locked_until = now() + interval '5 minutes', locked_by = $3, updated_at = now()
          WHERE tenant_id = $1 AND communication_id = $2 AND status = 'failed'
          RETURNING id`,
        [tenantId, communicationId, retryLeaseOwner],
      );
      if (!claimed.rowCount) throw new HttpError(409, 'communication_queue_retry_race');
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_queue_manual_retry_claimed', $2::jsonb)`,
        [actor.email, JSON.stringify({
          tenant_id: tenantId, communication_id: communicationId,
          retry_lease_owner: retryLeaseOwner,
          previous_error_code: current.last_error_code, previous_created_at: current.created_at,
        })],
      );
      await registry.query('COMMIT');
      registryTransactionOpen = false;

      const { reopenFailedCommunication } = await import('../communicationOutbox');
      let reopened = false;
      try {
        reopened = await reopenFailedCommunication(tenantId, communicationId);
      } catch (error) {
        // Do not release the lease on an ambiguous Tenant commit. The Worker
        // will inspect the authoritative Outbox after lease expiry and either
        // process the reopened intent or close the still-failed queue row.
        console.warn('Manual communication retry Tenant Outbox step is uncertain; queue lease retained for recovery.', {
          tenantId, communicationId,
          error: error instanceof Error ? error.message : 'unknown error',
        });
        throw new HttpError(503, 'communication_queue_retry_recovery_pending',
          'פתיחת ההודעה בתהליך התאוששות. יש לרענן את התור לפני ניסיון נוסף.');
      }

      if (!reopened) {
        await registry.query('BEGIN');
        registryTransactionOpen = true;
        await registry.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET status = 'failed', attempt_count = $4, capacity_attempt_count = $5,
                  locked_until = NULL, locked_by = NULL, updated_at = now()
            WHERE tenant_id = $1 AND communication_id = $2
              AND status = 'processing' AND locked_by = $3`,
          [tenantId, communicationId, retryLeaseOwner, current.attempt_count, current.capacity_attempt_count],
        );
        await registry.query(
          `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
           VALUES ('super_admin', $1, 'communication_queue_manual_retry_not_reopened', $2::jsonb)`,
          [actor.email, JSON.stringify({ tenant_id: tenantId, communication_id: communicationId })],
        );
        await registry.query('COMMIT');
        registryTransactionOpen = false;
        throw new HttpError(409, 'communication_outbox_item_not_reopenable',
          'רשומת ההודעה אינה ניתנת לפתיחה מחדש. ייתכן שהיא ישנה, כבר טופלה או שיש לה שריון.');
      }

      await registry.query('BEGIN');
      registryTransactionOpen = true;
      const updated = await registry.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET status = 'pending', attempt_count = 0, capacity_attempt_count = 0,
                available_at = now(), locked_until = NULL, locked_by = NULL,
                provider_account_id = NULL, provider_inventory_reserved_units = 0,
                provider_inventory_reservation_key = NULL,
                last_error_code = NULL, completed_at = NULL, updated_at = now()
          WHERE tenant_id = $1 AND communication_id = $2
            AND status = 'processing' AND locked_by = $3
          RETURNING id`,
        [tenantId, communicationId, retryLeaseOwner],
      );
      if (!updated.rowCount) {
        throw new HttpError(503, 'communication_queue_retry_lease_lost',
          'ההודעה נפתחה ב־Outbox, אך נעילת התור השתנתה. מנגנון ה־Worker ישלים התאוששות; יש לרענן את התור.');
      }
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_queue_manual_retry', $2::jsonb)`,
        [actor.email, JSON.stringify({ tenant_id: tenantId, communication_id: communicationId })],
      );
      await registry.query('COMMIT');
      registryTransactionOpen = false;
      void import('../communicationQueue').then(({ runCommunicationWorker }) =>
        runCommunicationWorker().catch((error) => console.warn(
          'Manual communication retry worker nudge failed; scheduled worker will recover.',
          error instanceof Error ? error.message : 'unknown error',
        )));
      return { retried: true, message: 'ההודעה הוחזרה לתור ותעבור שוב את כל בדיקות הזכאות והמלאי.' };
    } catch (error) {
      if (registryTransactionOpen) {
        await registry.query('ROLLBACK').catch(() => {});
        registryTransactionOpen = false;
      }
      // A post-claim failure deliberately leaves the five-minute lease in
      // place. Expiry makes the normal Worker the single recovery authority.
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/communication-queue/:tenantId/:communicationId/reconcile', async (req) => {
    const { tenantId, communicationId } = z.object({
      tenantId: z.string().uuid(), communicationId: z.string().uuid(),
    }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const selected = await registry.query(
        `SELECT provider_status, provider_run_id, provider_response_at,
                provider_reconcile_attempt_count
           FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1 AND communication_id = $2
          FOR UPDATE`,
        [tenantId, communicationId],
      );
      if (!selected.rowCount) throw new HttpError(404, 'communication_queue_item_not_found');
      const current = selected.rows[0] as {
        provider_status: string | null; provider_run_id: string | null;
        provider_response_at: Date | null; provider_reconcile_attempt_count: number;
      };
      if (current.provider_status !== 'unknown' && current.provider_status !== 'accepted' && current.provider_status !== 'sent') {
        throw new HttpError(409, 'communication_provider_reconciliation_not_needed');
      }
      if (current.provider_status !== 'unknown' && !current.provider_run_id) {
        throw new HttpError(409, 'communication_provider_run_id_missing',
          'הספק כבר קיבל את ההודעה, אך מזהה Run חסר. לא נבצע שליחה חוזרת; נדרשת בדיקה ידנית מול הספק.');
      }
      const unknownAt = current.provider_response_at ? new Date(current.provider_response_at).getTime() : 0;
      if (current.provider_status === 'unknown' && !current.provider_run_id &&
          (!unknownAt || Date.now() - unknownAt >= 20 * 60 * 60 * 1000)) {
        throw new HttpError(409, 'communication_provider_idempotency_window_expired',
          'אין מזהה Run, וחלון הבטיחות של מפתח Idempotency הסתיים. לא נבצע ניסיון שליחה נוסף שעלול ליצור כפילות.');
      }
      await registry.query(
        `UPDATE public.platform_communication_dispatch_queue
            SET provider_reconcile_attempt_count = 0,
                provider_reconcile_after_at = now(),
                provider_reconcile_last_error_code = NULL,
                provider_reconcile_manual_review_at = NULL,
                locked_until = NULL, locked_by = NULL, updated_at = now()
          WHERE tenant_id = $1 AND communication_id = $2`,
        [tenantId, communicationId],
      );
      const actor = await resolveSuperAdminActor(req);
      await registry.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata)
         VALUES ('super_admin', $1, 'communication_queue_manual_reconcile', $2::jsonb)`,
        [actor.email, JSON.stringify({
          tenant_id: tenantId, communication_id: communicationId,
          previous_reconcile_attempt_count: current.provider_reconcile_attempt_count,
          has_run_id: Boolean(current.provider_run_id),
        })],
      );
      await registry.query('COMMIT');
      void import('../communicationQueue').then(({ runCommunicationWorker }) =>
        runCommunicationWorker().catch((error) => console.warn(
          'Manual provider reconciliation worker nudge failed; scheduled worker will recover.',
          error instanceof Error ? error.message : 'unknown error',
        )));
      return { queued: true, message: 'בקשת בירור נוספת נרשמה. לא תיווצר שליחה חדשה; המערכת תברר את התוצאה הקיימת מול הספק.' };
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/businesses/:id/communication-allowances', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const result = await registry.query(
        `SELECT channel, entry_type, quantity_delta, note, reference, period_start, created_at
           FROM public.platform_business_communication_allowances
          WHERE tenant_id = $1 AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
          ORDER BY created_at DESC, id DESC`,
        [id],
      );
      return { period_start: new Date().toISOString().slice(0, 7) + '-01', entries: result.rows };
    } finally { await registry.end().catch(() => {}); }
  });

  app.post('/businesses/:id/communication-allowances', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = z.object({
      channel: z.enum(['sms', 'whatsapp']),
      action: z.enum(['add', 'subtract']),
      quantity: z.number().int().min(1).max(1000000),
    }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      try {
        const business = await registry.query('SELECT id FROM public.businesses WHERE id = $1 FOR UPDATE', [id]);
        if (!business.rowCount) throw new HttpError(404, 'business_not_found');
        const periodStart = (await registry.query("SELECT date_trunc('month', now() AT TIME ZONE 'UTC')::date AS value")).rows[0].value;
        const base = await registry.query(
          `SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END AS monthly_limit FROM public.businesses b
             LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
             LEFT JOIN public.platform_communication_plan_limits l
               ON l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = $2
            WHERE b.id = $1`,
          [id, input.channel],
        );
        const adjustments = await registry.query(
          `SELECT COALESCE(sum(quantity_delta), 0)::bigint AS value
             FROM public.platform_business_communication_allowances
            WHERE tenant_id = $1 AND channel = $2 AND period_start = $3`,
          [id, input.channel, periodStart],
        );
        const currentAllowance = Number(base.rows[0]?.monthly_limit ?? 0)
          + Number(adjustments.rows[0].value);
        const targetAllowance = monthlyAllowanceTarget(currentAllowance, input.action, input.quantity);
        const quantityDelta = monthlyAllowanceDelta(currentAllowance, targetAllowance);
        let actualUnitsUsed = 0;
        if (input.action === 'subtract') {
          const tenant = new pg.Client({ connectionString: await getTenantAdminConnectionString(registry, id), connectionTimeoutMillis: 5000, ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
          try {
            await tenant.connect();
            const used = await tenant.query(
              `SELECT COALESCE(SUM(provider_quota_units_reserved + provider_quota_units_used), 0)::int AS units
                 FROM public.communication_quota_counters
                WHERE tenant_id = $1 AND channel = $2 AND period_start = $3`,
              [id, input.channel, periodStart],
            );
            actualUnitsUsed = Number(used.rows[0]?.units ?? 0);
          } catch {
            throw new HttpError(503, 'communication_usage_unavailable', 'לא ניתן לוודא את השימוש בפועל כרגע. לא בוצעה הפחתה.');
          } finally { await tenant.end().catch(() => {}); }
        }
        const allowanceError = monthlyAllowanceValidationError(targetAllowance, actualUnitsUsed);
        if (allowanceError === 'allowance_cannot_be_negative') throw new HttpError(409, allowanceError, 'המכסה הכוללת אינה יכולה להיות שלילית.');
        if (allowanceError === 'allowance_below_consumption') throw new HttpError(409, allowanceError, 'לא ניתן להפחית את המכסה מתחת ליחידות שכבר נוצלו או נשמרו.');
        if (allowanceError === 'allowance_too_high') throw new HttpError(409, allowanceError, 'המכסה הכוללת לא יכולה לעלות על 1,000,000 יחידות.');
        const saved = await registry.query(
          `INSERT INTO public.platform_business_communication_allowances
             (tenant_id, channel, entry_type, quantity_delta, note, reference, period_start)
           VALUES ($1, $2, 'adjustment', $3, $4, NULL, $5)
           RETURNING id, tenant_id, channel, entry_type, quantity_delta, note, reference, period_start, created_at`,
          [id, input.channel, quantityDelta, (input.action === 'add' ? 'הוספת' : 'הפחתת') + ' מכסה: ' + input.quantity + ' יחידות (' + currentAllowance + ' → ' + targetAllowance + ')', periodStart],
        );
        await registry.query(
          "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata) VALUES ('super_admin', 'super_admin', 'business_communication_allowance_changed', $1::jsonb)",
          [JSON.stringify({ tenant_id: id, channel: input.channel, action: input.action, quantity: input.quantity, previous_monthly_quota: currentAllowance, monthly_quota: targetAllowance, quantity_delta: quantityDelta, period_start: periodStart })],
        );
        await registry.query('COMMIT');
        return reply.code(201).send(saved.rows[0]);
      } catch (error) { await registry.query('ROLLBACK').catch(() => {}); throw error; }
    } finally { await registry.end().catch(() => {}); }
  });

  app.put('/businesses/:id/channel-entitlements', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = z.object({ channel: z.enum(['push', 'sms', 'whatsapp']), enabled: z.boolean() }).strict().parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      if (input.enabled && (input.channel === 'sms' || input.channel === 'whatsapp')) {
        const plan = await registry.query(
          `SELECT COALESCE(s.plan_code, 'standard') AS plan_code
             FROM public.businesses b
             LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
            WHERE b.id = $1`,
          [id],
        );
        if (!plan.rowCount) throw new HttpError(404, 'business_not_found');
        const limit = await registry.query(
          `SELECT
             COALESCE((SELECT CASE WHEN enabled THEN monthly_limit ELSE 0 END FROM public.platform_communication_plan_limits WHERE plan_code = $1 AND channel = $2), 0)
             + COALESCE((SELECT sum(quantity_delta) FROM public.platform_business_communication_allowances
                          WHERE tenant_id = $3 AND channel = $2
                            AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0) AS effective_limit`,
          [plan.rows[0].plan_code, input.channel, id],
        );
        if (Number(limit.rows[0]?.effective_limit ?? 0) < 1) {
          throw new HttpError(409, 'channel_not_enabled_for_plan_or_business_quota_missing');
        }
      }
      const result = await registry.query(
        `UPDATE public.platform_channel_entitlements
            SET enabled = $1, updated_at = now()
          WHERE tenant_id = $2 AND channel = $3
          RETURNING tenant_id, channel, enabled, updated_at`,
        [input.enabled, id, input.channel],
      );
      if (!result.rowCount) throw new HttpError(404, 'channel_entitlement_not_found');
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id, metadata) VALUES ('super_admin', 'super_admin', 'business_channel_entitlement_updated', $1, $2::jsonb)",
        [id, JSON.stringify(input)],
      );
      await registry.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/businesses/:id/communication-usage', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
    try {
      const now = new Date();
      const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const result = await registry.query(
        `SELECT channel, created_count, unknown_count, ready_for_provider_count, provider_accepted_count,
                delivered_count, failed_count, provider_failed_count, blocked_count, cancelled_count,
                retry_attempt_count, provider_units_reserved, provider_units_consumed, provider_units_billed,
                provider_units_refunded, provider_quota_units_reserved, provider_quota_units_consumed, queue_pending_count, queue_processing_count,
                queue_failed_count, queue_completed_count, queue_blocked_count, queue_cancelled_count, max_failed_attempts,
                failed_error_codes
           FROM public.platform_communication_monthly_summaries
          WHERE tenant_id = $1 AND period_start = $2
          ORDER BY channel`,
        [id, periodStart],
      );
      const channels = result.rows.map((row) => ({
        channel: row.channel,
        created_count: Number(row.created_count ?? 0),
        unknown_count: Number(row.unknown_count ?? 0),
        failed_count: Number(row.failed_count ?? 0),
        cancelled_count: Number(row.cancelled_count ?? 0),
        ready_for_provider_count: Number(row.ready_for_provider_count ?? 0),
        provider_accepted_count: Number(row.provider_accepted_count ?? 0),
        provider_delivered_count: Number(row.delivered_count ?? 0),
        retry_attempt_count: Number(row.retry_attempt_count ?? 0),
        pending_count: Number(row.queue_pending_count ?? 0) + Number(row.queue_processing_count ?? 0),
        blocked_count: Number(row.blocked_count ?? 0),
        provider_billed_units: Number(row.provider_units_billed ?? 0),
        provider_units_reserved: Number(row.provider_units_reserved ?? 0),
        provider_quota_units_reserved: Number(row.provider_quota_units_reserved ?? 0),
        provider_quota_units_consumed: Number(row.provider_quota_units_consumed ?? 0),
        provider_units_consumed: Number(row.provider_units_consumed ?? 0),
        provider_units_billed: Number(row.provider_units_billed ?? 0),
        provider_units_refunded: Number(row.provider_units_refunded ?? 0),
        net_provider_units_billed: Math.max(0, Number(row.provider_units_billed ?? 0) - Number(row.provider_units_refunded ?? 0)),
        queue_pending_count: Number(row.queue_pending_count ?? 0),
        queue_processing_count: Number(row.queue_processing_count ?? 0),
        queue_failed_count: Number(row.queue_failed_count ?? 0),
        queue_completed_count: Number(row.queue_completed_count ?? 0),
        queue_blocked_count: Number(row.queue_blocked_count ?? 0),
        queue_cancelled_count: Number(row.queue_cancelled_count ?? 0),
        max_failed_attempts: Number(row.max_failed_attempts ?? 0),
        failed_error_codes: row.failed_error_codes ?? [],
        provider_failed_count: Number(row.provider_failed_count ?? 0),
      }));
      return {
        period_start: periodStart.toISOString(),
        period_end: periodEnd.toISOString(),
        timezone: 'UTC',
        mode: 'provider_pending',
        provider_delivery_available: false,
        pending_count: channels.reduce((sum, row) => sum + row.pending_count, 0),
        blocked_count: channels.reduce((sum, row) => sum + row.blocked_count, 0),
        queue_pending_count: channels.reduce((sum, row) => sum + row.queue_pending_count, 0),
        queue_processing_count: channels.reduce((sum, row) => sum + row.queue_processing_count, 0),
        queue_failed_count: channels.reduce((sum, row) => sum + row.queue_failed_count, 0),
        queue_completed_count: channels.reduce((sum, row) => sum + row.queue_completed_count, 0),
        queue_blocked_count: channels.reduce((sum, row) => sum + row.queue_blocked_count, 0),
        queue_cancelled_count: channels.reduce((sum, row) => sum + row.queue_cancelled_count, 0),
        provider_accepted_count: channels.reduce((sum, row) => sum + row.provider_accepted_count, 0),
        provider_delivered_count: channels.reduce((sum, row) => sum + row.provider_delivered_count, 0),
        provider_billed_units: channels.reduce((sum, row) => sum + row.provider_units_billed, 0),
        provider_units_refunded: channels.reduce((sum, row) => sum + row.provider_units_refunded, 0),
        net_provider_units_billed: channels.reduce((sum, row) => sum + row.net_provider_units_billed, 0),
        provider_quota_units_reserved: channels.reduce((sum, row) => sum + row.provider_quota_units_reserved, 0),
        provider_quota_units_consumed: channels.reduce((sum, row) => sum + row.provider_quota_units_consumed, 0),
        retry_attempt_count: channels.reduce((sum, row) => sum + row.retry_attempt_count, 0),
        channels,
      };
    } catch (error) {
      if ((error as { code?: string }).code === '42P01') {
        return {
          available: false,
          reason: 'central_summary_schema_not_migrated',
          mode: 'provider_pending',
          provider_delivery_available: false,
        };
      }
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/businesses/:id/communication-queue/retry', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    let requeuedCount = 0;
    let notReopenedCount = 0;
    const channelCounts: Record<string, number> = {};
    const requeuedSummaryEvents: Array<{ queueId: string; communicationId: string; channel: 'sms' | 'whatsapp'; periodStart: string; updatedAt: Date }> = [];
    let registryTransactionOpen = false;
    try {
      // Reserve each central row before touching the separate Tenant DB. The
      // five-minute lease makes a crash recoverable by the ordinary Worker:
      // after expiry it inspects the authoritative Outbox and either processes
      // the reopened intent or closes the still-failed central row.
      await registry.query('BEGIN');
      registryTransactionOpen = true;
      const candidates = await registry.query(
        `SELECT id, communication_id, channel, created_at, attempt_count
           FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1 AND status = 'failed'
            AND provider_status IS NULL
            AND provider_inventory_reserved_units = 0
            AND last_error_code = ANY($2::text[])
            AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC')
          ORDER BY updated_at, created_at
          LIMIT 100
          FOR UPDATE SKIP LOCKED`,
        [id, RETRYABLE_COMMUNICATION_QUEUE_ERRORS],
      );

      const claimedJobs: Array<{
        id: string; communication_id: string; channel: 'sms' | 'whatsapp';
        created_at: Date; attempt_count: number; leaseOwner: string;
      }> = [];
      for (const job of candidates.rows as Array<{
        id: string; communication_id: string; channel: 'sms' | 'whatsapp'; created_at: Date; attempt_count: number;
      }>) {
        const leaseOwner = 'manual-retry:' + randomUUID();
        const claimed = await registry.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET status = 'processing', attempt_count = 0,
                  provider_account_id = NULL, provider_inventory_reserved_units = 0,
                  provider_inventory_reservation_key = NULL,
                  locked_until = now() + interval '5 minutes', locked_by = $2, updated_at = now()
            WHERE id = $1 AND tenant_id = $3 AND status = 'failed'
              AND provider_status IS NULL AND provider_inventory_reserved_units = 0
            RETURNING id`,
          [job.id, leaseOwner, id],
        );
        if (claimed.rowCount) claimedJobs.push({ ...job, leaseOwner });
      }
      await registry.query(
        `INSERT INTO public.platform_audit_log
           (actor_type, actor_email, action, tenant_id, metadata)
         VALUES ('super_admin', 'super_admin', 'communication_queue_transient_retry_claimed', $1, $2::jsonb)`,
        [id, JSON.stringify({ claimed_count: claimedJobs.length, max_batch_size: 100 })],
      );
      await registry.query('COMMIT');
      registryTransactionOpen = false;

      const { reopenFailedCommunication } = await import('../communicationOutbox');
      for (const job of claimedJobs) {
        try {
          const reopened = await reopenFailedCommunication(id, job.communication_id);
          if (!reopened) {
            await registry.query(
              `UPDATE public.platform_communication_dispatch_queue
                  SET status = 'failed', attempt_count = $4,
                    locked_until = NULL, locked_by = NULL, updated_at = now()
                WHERE id = $1 AND tenant_id = $2
                  AND status = 'processing' AND locked_by = $3`,
              [job.id, id, job.leaseOwner, job.attempt_count],
            );
            notReopenedCount++;
            continue;
          }

          const queued = await registry.query(
            `UPDATE public.platform_communication_dispatch_queue
                SET status = 'pending', attempt_count = 0,
                    capacity_attempt_count = capacity_attempt_count + 1,
                    available_at = now(), locked_until = NULL, locked_by = NULL,
                    provider_account_id = NULL, provider_inventory_reserved_units = 0,
                    provider_inventory_reservation_key = NULL,
                    last_error_code = NULL, completed_at = NULL, updated_at = now()
              WHERE id = $1 AND tenant_id = $2
                AND status = 'processing' AND locked_by = $3
              RETURNING id, updated_at`,
            [job.id, id, job.leaseOwner],
          );
          if (!queued.rowCount) {
            // Tenant intent is reopened, but the central lease was changed or
            // lost. Leave recovery to the Worker; never create a second job.
            console.warn('Transient communication retry lost its central lease after reopening Tenant Outbox.', {
              tenantId: id, communicationId: job.communication_id,
            });
            continue;
          }
          requeuedCount++;
          channelCounts[job.channel] = (channelCounts[job.channel] ?? 0) + 1;
          requeuedSummaryEvents.push({
            queueId: job.id,
            communicationId: job.communication_id,
            channel: job.channel,
            periodStart: new Date(job.created_at).toISOString().slice(0, 7) + '-01',
            updatedAt: queued.rows[0].updated_at as Date,
          });
        } catch (error) {
          // Keep the lease for expiry recovery. The Worker will resolve the
          // actual Tenant state before any provider dispatch can occur.
          console.warn('Transient communication retry deferred to lease recovery.', {
            tenantId: id, communicationId: job.communication_id,
            error: error instanceof Error ? error.message : 'unknown error',
          });
        }
      }

      await registry.query(
        `INSERT INTO public.platform_audit_log
           (actor_type, actor_email, action, tenant_id, metadata)
         VALUES ('super_admin', 'super_admin', 'communication_queue_transient_retry', $1, $2::jsonb)`,
        [id, JSON.stringify({
          requeued_count: requeuedCount, not_reopened_count: notReopenedCount,
          claimed_count: claimedJobs.length, channel_counts: channelCounts, max_batch_size: 100,
        })],
      ).catch((error) => console.warn('Communication retry audit summary could not be written.', error instanceof Error ? error.message : 'unknown error'));

      if (requeuedCount > 0) {
        const { dispatchCommunicationOutboxAfterCommit, recordPlatformCommunicationSummaryEvent, runCommunicationWorker } = await import('../communicationQueue');
        for (const event of requeuedSummaryEvents) {
          await recordPlatformCommunicationSummaryEvent({
            tenantId: id,
            eventKey: 'dispatch:' + event.queueId + ':manual-retry:' + event.updatedAt.getTime(),
            communicationId: event.communicationId,
            periodStart: event.periodStart,
            channel: event.channel,
            eventType: 'queue_requeued',
          }).catch((error) => {
            console.warn('Admin communication retry summary update failed.', error instanceof Error ? error.message : 'unknown error');
          });
        }
        await dispatchCommunicationOutboxAfterCommit(id);
        void runCommunicationWorker().catch((error) => {
          console.warn('Manual communication retry Worker nudge failed; scheduled Worker will recover.', error instanceof Error ? error.message : 'unknown error');
        });
      }
      return {
        requeued_count: requeuedCount, not_reopened_count: notReopenedCount,
        deferred_count: Math.max(0, claimedJobs.length - requeuedCount - notReopenedCount),
        channel_counts: channelCounts, max_batch_size: 100,
      };
    } catch (error) {
      if (registryTransactionOpen) {
        await registry.query('ROLLBACK').catch(() => {});
        registryTransactionOpen = false;
      }
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/retention-policies', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const result = await registry.query(
        'SELECT plan_code, record_type, record_status, delete_enabled, retention_days, updated_at FROM public.platform_retention_policies ORDER BY plan_code, record_type, record_status',
      );
      return { policies: result.rows };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.put('/retention-policies', async (req) => {
    const input = RetentionPoliciesInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      for (const policy of input.policies) {
        await registry.query(
          `INSERT INTO public.platform_retention_policies
             (plan_code, record_type, record_status, delete_enabled, retention_days, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (plan_code, record_type, record_status) DO UPDATE SET
             delete_enabled = EXCLUDED.delete_enabled,
             retention_days = EXCLUDED.retention_days,
             updated_at = now()`,
          [policy.plan_code, policy.record_type, policy.record_status, policy.delete_enabled, policy.retention_days],
        );
      }
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata) VALUES ('super_admin', 'super_admin', 'retention_policies_updated', $1::jsonb)",
        [JSON.stringify({ policies: input.policies })],
      );
      await registry.query('COMMIT');
      return { saved: true, policies: input.policies };
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/businesses', async (req, reply) => {
    const input = CreateBusiness.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL || !env.PUBLIC_BASE_URL) {
      throw new HttpError(503, 'provisioning_not_configured');
    }

    const phoneNumber = phone(input.phone);
    const whatsappNumber = phone(input.whatsapp_number);
    const clientOptions = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let databaseAdmin: pg.Client | undefined;
    let tenantAdmin: pg.Client | undefined;
    let tenantId: string | undefined;
    let databaseName: string | undefined;
    let targetId: string | undefined;
    let operationId: string | undefined;
    let storageMode: 'shared' | 'dedicated' | undefined;
    let storageServerId: string | undefined;

    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, clientOptions);

      // An explicit per-business choice wins. Otherwise use the persisted platform
      // policy. Before Registry migration 044 exists, preserve legacy primary/Dedicated.
      let choice: { mode: 'shared' | 'dedicated'; serverId: string; targetId?: string };
      if (input.storage_mode && input.storage_server_id) {
        choice = { mode: input.storage_mode, serverId: input.storage_server_id };
      } else {
        try {
          const policy = await registry.query(
            'SELECT default_mode, default_server_id, default_shared_target_id FROM app.storage_default_policy WHERE policy_id = 1',
          );
          if (!policy.rows[0]) throw new HttpError(409, 'storage_default_policy_not_configured');
          choice = policy.rows[0].default_mode === 'shared'
            ? {
                mode: 'shared',
                serverId: policy.rows[0].default_server_id,
                targetId: policy.rows[0].default_shared_target_id,
              }
            : {
                mode: 'dedicated',
                serverId: policy.rows[0].default_server_id,
              };
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code === '42P01' || code === '3F000') {
            choice = { mode: 'dedicated', serverId: 'primary' };
          } else {
            throw error;
          }
        }
      }
      const storagePlan = await planProvisioningStorage(registry, choice);
      storageMode = storagePlan.mode;
      storageServerId = storagePlan.serverId;
      databaseName = storagePlan.mode === 'shared'
        ? storagePlan.databaseName
        : undefined;

      databaseAdmin = await connectClientWithRetry(
        adminServerConnectionString(storageServerId, process.env),
        clientOptions,
      );

      await registry.query('BEGIN');
      try {
        const created = await registry.query(
          'SELECT app.create_business($1, $2, $3, $4::jsonb) AS id',
          [
            input.slug,
            input.name,
            whatsappNumber,
            JSON.stringify({
              ...(input.branding ? { branding: input.branding } : {}),
              contact_options: {
                products: { whatsapp_enabled: false, crm_enabled: true },
                services: { calendar_enabled: true, whatsapp_enabled: false, crm_enabled: false },
              },
              opening_hours: {
                days: { sun: [], mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] },
                out_of_hours_banner: { enabled: false, message: '' },
              },
            }),
          ],
        );
        tenantId = created.rows[0]?.id;
        if (!tenantId) throw new Error('business_creation_failed');
        await registry.query(
          'UPDATE public.businesses SET phone = $2, email = $3, status = $4 WHERE id = $1',
          [tenantId, phoneNumber, input.email || null, 'suspended'],
        );
        await registry.query('COMMIT');
      } catch (err) {
        await registry.query('ROLLBACK').catch(() => {});
        throw err;
      }

      if (storagePlan.mode === 'dedicated') {
        databaseName = `biz_${tenantId!.replace(/-/g, '').slice(0, 24)}`;
        const migrationFiles = readdirSync(join(process.cwd(), 'migrations'))
          .filter((file) => /^tenant-\d{3}[-_][a-z0-9_-]+\.sql$/i.test(file))
          .sort();
        const schemaVersion = migrationFiles[migrationFiles.length - 1] ?? 'tenant-schema.sql';
        const target = await registry.query(
          `INSERT INTO app.storage_targets
             (server_id, database_name, storage_mode, lifecycle_state, schema_version)
           VALUES ($1, $2, 'dedicated', 'provisioning', $3)
           RETURNING target_id`,
          [storageServerId, databaseName, schemaVersion],
        );
        targetId = target.rows[0].target_id;
      } else {
        targetId = storagePlan.targetId;
      }

      const schemaVersion = storagePlan.mode === 'shared'
        ? storagePlan.schemaVersion
        : (await registry.query('SELECT schema_version FROM app.storage_targets WHERE target_id = $1', [targetId])).rows[0]?.schema_version;
      if (!schemaVersion) throw new Error('storage_target_schema_version_missing');

      const operation = await registry.query(
        `INSERT INTO app.storage_operations
           (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by, started_at)
         VALUES ('provision', $1, $2, $3::jsonb, 'running', 'super_admin', now())
         RETURNING operation_id`,
        [tenantId, randomUUID(), JSON.stringify({
          environment: process.env.NODE_ENV || 'production',
          server_id: storageServerId,
          target_id: targetId,
          database_name: databaseName,
          storage_mode: storageMode,
          schema_version: schemaVersion,
        })],
      );
      operationId = operation.rows[0].operation_id;

      if (storageMode === 'dedicated') {
        await databaseAdmin.query(`CREATE DATABASE ${quoteIdentifier(databaseName!)}`);
      }

      tenantAdmin = await connectClientWithRetry(
        adminConnectionStringForTarget(storageServerId, databaseName!, process.env),
        clientOptions,
      );

      if (storageMode === 'dedicated') {
        const schema = readFileSync(join(process.cwd(), 'migrations/tenant-schema.sql'), 'utf8');
        await tenantAdmin.query(schema);
        await configureTenantRuntimeRole(tenantAdmin, storageServerId, process.env);
        await databaseAdmin.query(`GRANT CONNECT ON DATABASE ${quoteIdentifier(databaseName!)} TO app_runtime, app_superadmin`);
        await applyTenantMigrations(tenantAdmin);
        await assertTenantRlsSecurity(tenantAdmin, `${storageServerId}/${databaseName}`);
        const runtimeProbe = await connectClientWithRetry(
          runtimeConnectionStringForTarget(storageServerId, databaseName!, process.env), clientOptions,
        );
        try {
          await runtimeProbe.query('SELECT 1');
        } finally {
          await runtimeProbe.end().catch(() => {});
        }
        await registry.query(
          `UPDATE app.storage_targets
              SET lifecycle_state = 'ready', readiness_verified_at = now(), updated_at = now()
            WHERE target_id = $1 AND lifecycle_state = 'provisioning'`,
          [targetId],
        );
      }

      const business = await registry.query(
        `SELECT id, slug, name, status, whatsapp_number, phone, email, about_text,
                locale, timezone, config
           FROM public.businesses WHERE id = $1`,
        [tenantId],
      );
      if (!business.rows[0]) throw new Error('created_business_not_found');
      const b = business.rows[0];

      await tenantAdmin.query(
        `INSERT INTO public.businesses
           (id, slug, name, status, whatsapp_number, phone, email, about_text, locale, timezone, config)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [b.id, b.slug, b.name, 'suspended', b.whatsapp_number, phoneNumber, input.email || null,
         b.about_text, b.locale, b.timezone, JSON.stringify(b.config)],
      );
      await tenantAdmin.query(
        'INSERT INTO public.push_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING',
        [tenantId],
      );

      const managementToken = createManagementToken();
      await tenantAdmin.query('UPDATE public.businesses SET status = $2 WHERE id = $1', [tenantId, 'active']);

      await registry.query('BEGIN');
      try {
        await assertProvisioningTargetReady(registry, {
          serverId: storageServerId!,
          targetId: targetId!,
          databaseName: databaseName!,
          mode: storageMode!,
          schemaVersion,
        });
        await registry.query(
          "INSERT INTO public.access_tokens (tenant_id, token_hash, encrypted_token, label) VALUES ($1, $2, $3, 'permanent seller link')",
          [tenantId, managementToken.tokenHash, managementToken.encryptedToken],
        );
        await registry.query(
          `UPDATE app.storage_operations SET status = 'succeeded', completed_at = now()
            WHERE operation_id = $1 AND status = 'running'`,
          [operationId],
        );
        await registry.query(
          `INSERT INTO app.tenant_storage_assignments
             (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
           VALUES ($1, $2, $3, 'super_admin', $4)`,
          [tenantId, targetId, storageMode, operationId],
        );
        await registry.query('UPDATE public.businesses SET status = $2 WHERE id = $1', [tenantId, 'active']);
        await registry.query('COMMIT');
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }

      return reply.code(201).send({
        id: tenantId,
        name: b.name,
        slug: b.slug,
        database: databaseName,
        storage_mode: storageMode,
        storage_server_id: storageServerId,
        public_url: `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/biz/${b.slug}`,
        management_url: `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/manage/${managementToken.token}`,
        status: 'active',
      });
    } catch (err) {
      if (tenantAdmin) {
        await tenantAdmin.end().catch((cleanupErr) => {
          req.log.error({ err: cleanupErr, tenantId }, 'tenant connection close failed during provisioning rollback');
        });
        tenantAdmin = undefined;
      }

      let cleanupFailed = false;
      if (storageMode === 'dedicated' && databaseName && databaseAdmin) {
        try {
          await databaseAdmin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`);
        } catch (cleanupErr) {
          cleanupFailed = true;
          req.log.error({ err: cleanupErr, tenantId, databaseName, storageServerId }, 'Dedicated tenant database cleanup failed');
        }
      } else if (storageMode === 'shared' && databaseName && tenantId && databaseAdmin) {
        let sharedCleanup: pg.Client | undefined;
        try {
          sharedCleanup = await connectClientWithRetry(
            adminConnectionStringForTarget(storageServerId!, databaseName, process.env),
            clientOptions,
          );
          await sharedCleanup.query('DELETE FROM public.businesses WHERE id = $1', [tenantId]);
        } catch (cleanupErr) {
          cleanupFailed = true;
          req.log.error({ err: cleanupErr, tenantId, databaseName, storageServerId }, 'Shared tenant row cleanup failed');
        } finally {
          if (sharedCleanup) await sharedCleanup.end().catch(() => {});
        }
      }

      if (tenantId && registry) {
        if (operationId) {
          await registry.query(
            `UPDATE app.storage_operations SET status = 'failed', last_error = $2, completed_at = now()
              WHERE operation_id = $1 AND status <> 'succeeded'`,
            [operationId, err instanceof Error ? err.message.slice(0, 3900) : 'provisioning_failed'],
          ).catch((recordErr) => req.log.error({ err: recordErr, operationId }, 'could not record failed storage operation'));
        }
        if (cleanupFailed) {
          await registry.query("UPDATE public.businesses SET status = 'suspended' WHERE id = $1", [tenantId]).catch(() => {});
        } else {
          await registry.query('DELETE FROM public.businesses WHERE id = $1', [tenantId]).catch((cleanupErr) => {
            cleanupFailed = true;
            req.log.error({ err: cleanupErr, tenantId }, 'Registry business cleanup failed');
          });
          if (cleanupFailed) {
            await registry.query("UPDATE public.businesses SET status = 'suspended' WHERE id = $1", [tenantId]).catch(() => {});
          }
        }
      }

      if (cleanupFailed) {
        throw new HttpError(500, 'business_provisioning_cleanup_pending',
          'Business setup failed and automatic cleanup could not be completed. The business was kept suspended for safe recovery.');
      }
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'slug_already_exists');
      if (err instanceof HttpError) throw err;
      req.log.error({ err, tenantId, storageMode, storageServerId }, 'business provisioning failed');
      throw new HttpError(500, 'business_provisioning_failed');
    } finally {
      if (tenantAdmin) await tenantAdmin.end().catch(() => {});
      if (databaseAdmin) await databaseAdmin.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.get('/businesses', async (req) => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const result = await registry.query(
        `SELECT b.id, b.name, b.slug, b.status, b.email, b.phone, b.created_at,
                COALESCE(tsa.storage_mode, 'dedicated') AS storage_mode,
                COALESCE(st.server_id, 'primary') AS storage_server_id,
                s.status AS subscription_status, s.plan_code, s.trial_ends_at, s.current_period_ends_at,
                u.email AS owner_email, u.phone AS owner_phone,
                (u.email_verified_at IS NOT NULL) AS owner_email_verified,
                (SELECT dr.status FROM public.business_deletion_requests dr
                  WHERE dr.tenant_id = b.id ORDER BY dr.requested_at DESC LIMIT 1) AS deletion_request_status,
                COALESCE(json_agg(json_build_object('domain', d.domain, 'is_verified', d.is_verified, 'is_primary', d.is_primary)
                  ORDER BY d.is_primary DESC, d.domain) FILTER (WHERE d.id IS NOT NULL), '[]'::json) AS domains
           FROM public.businesses b
           LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
           LEFT JOIN app.tenant_storage_assignments tsa ON tsa.tenant_id = b.id
           LEFT JOIN app.storage_targets st ON st.target_id = tsa.target_id
           LEFT JOIN public.business_domains d ON d.tenant_id = b.id
           LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
           LEFT JOIN public.platform_business_owners bo ON bo.tenant_id = b.id
           LEFT JOIN LATERAL (
             SELECT candidate.id
               FROM public.platform_users candidate
              WHERE NOT EXISTS (
                SELECT 1 FROM public.platform_business_owners existing_owner
                 WHERE existing_owner.user_id = candidate.id
              )
                AND lower(candidate.email) = lower(COALESCE(b.email, ''))
                AND (
                  SELECT count(*)
                    FROM public.platform_users possible
                   WHERE NOT EXISTS (
                     SELECT 1 FROM public.platform_business_owners linked_owner
                      WHERE linked_owner.user_id = possible.id
                   )
                     AND lower(possible.email) = lower(COALESCE(b.email, ''))
                ) = 1
              LIMIT 1
           ) candidate_owner ON bo.user_id IS NULL
           LEFT JOIN public.platform_users u ON u.id = COALESCE(bo.user_id, candidate_owner.id)
          WHERE td.tenant_id IS NOT NULL OR tsa.tenant_id IS NOT NULL
          GROUP BY b.id, tsa.storage_mode, st.server_id, s.status, s.plan_code, s.trial_ends_at, s.current_period_ends_at, u.email, u.phone, u.email_verified_at
          ORDER BY b.created_at DESC`,
      );
      return { businesses: result.rows };
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.get('/businesses/:id/management-link', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL || !env.PUBLIC_BASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const rows = await registry.query(
        `SELECT token_hash, encrypted_token
           FROM public.access_tokens
          WHERE tenant_id = $1 AND expires_at IS NULL AND revoked_at IS NULL
          ORDER BY created_at`,
        [tenantId],
      );
      if (!rows.rowCount) return { available: false, requires_association: false };
      if (rows.rowCount > 1) throw new HttpError(409, 'management_link_ambiguous');
      const row = rows.rows[0];
      if (!row.encrypted_token) return { available: false, requires_association: true };
      const token = decryptManagementToken(row.encrypted_token);
      if (!managementTokenMatches(token, Buffer.from(row.token_hash))) {
        throw new HttpError(503, 'management_link_unavailable');
      }
      return {
        available: true,
        management_url: `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/manage/${token}`,
      };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/businesses/:id/management-link/associate', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL || !env.PUBLIC_BASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const input = ManagementLinkAssociationInput.parse(req.body);
    const token = extractManagementTokenFromUrl(input.management_url, env.PUBLIC_BASE_URL);
    const tokenHash = createHash('sha256').update(token, 'utf8').digest();
    const encryptedToken = encryptManagementToken(token);
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const existing = await registry.query(
        `SELECT id, token_hash, encrypted_token
           FROM public.access_tokens
          WHERE tenant_id = $1 AND token_hash = $2
            AND expires_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [tenantId, tokenHash],
      );
      if (!existing.rowCount) throw new HttpError(404, 'management_link_not_found');
      if (existing.rows[0].encrypted_token) {
        if (!managementTokenMatches(token, Buffer.from(existing.rows[0].token_hash))) {
          throw new HttpError(409, 'management_link_already_associated');
        }
      } else {
        const other = await registry.query(
          `SELECT 1 FROM public.access_tokens
            WHERE tenant_id = $1 AND expires_at IS NULL AND revoked_at IS NULL
              AND encrypted_token IS NOT NULL AND id <> $2
            LIMIT 1`,
          [tenantId, existing.rows[0].id],
        );
        if (other.rowCount) throw new HttpError(409, 'management_link_already_associated');
        await registry.query(
          'UPDATE public.access_tokens SET encrypted_token = $2 WHERE id = $1',
          [existing.rows[0].id, encryptedToken],
        );
      }
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id) VALUES ('super_admin', 'super_admin', 'management_link_associated', $1)",
        [tenantId],
      );
      await registry.query('COMMIT');
      return { associated: true };
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/overview', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const result = await registry.query(`
        SELECT
          (SELECT count(*)::int FROM public.businesses b
            WHERE EXISTS (SELECT 1 FROM app.tenant_databases td WHERE td.tenant_id = b.id)
               OR EXISTS (SELECT 1 FROM app.tenant_storage_assignments tsa WHERE tsa.tenant_id = b.id)) AS total_businesses,
          (SELECT count(*)::int FROM public.businesses b
            WHERE b.status = 'active' AND (
              EXISTS (SELECT 1 FROM app.tenant_databases td WHERE td.tenant_id = b.id)
              OR EXISTS (SELECT 1 FROM app.tenant_storage_assignments tsa WHERE tsa.tenant_id = b.id)
            )) AS active_businesses,
          (SELECT count(*)::int FROM public.businesses b
            WHERE b.status = 'suspended' AND (
              EXISTS (SELECT 1 FROM app.tenant_databases td WHERE td.tenant_id = b.id)
              OR EXISTS (SELECT 1 FROM app.tenant_storage_assignments tsa WHERE tsa.tenant_id = b.id)
            )) AS suspended_businesses,
          (SELECT count(*)::int FROM public.platform_subscriptions WHERE status = 'trialing' AND trial_ends_at > now()) AS trialing_subscriptions,
          (SELECT count(*)::int FROM public.platform_subscriptions WHERE status = 'active') AS paid_subscriptions,
          (SELECT count(*)::int FROM public.business_deletion_requests WHERE status = 'pending') AS pending_deletion_requests
      `);
      return result.rows[0];
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/business-sync-recovery', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const [operations, storageMappings] = await Promise.all([
        registry.query(
          `SELECT o.id, o.tenant_id, b.name AS business_name, b.slug,
                  o.operation_type, o.resource_key, o.status, o.attempts,
                  o.last_error_code, o.requested_by, o.created_at, o.updated_at,
                  CASE
                    WHEN o.operation_type = 'business_status' THEN o.desired_state->>'status'
                    WHEN o.operation_type = 'business_domain' THEN o.desired_state->>'action'
                    ELSE 'profile'
                  END AS desired_action
             FROM app.v_business_sync_recovery o
             LEFT JOIN public.businesses b ON b.id = o.tenant_id
            ORDER BY o.created_at ASC
            LIMIT 100`,
        ),
        registry.query(
          `SELECT tenant_id, slug, business_status, database_name,
                  expected_database_name, mapping_status, server_id, target_id,
                  storage_mode, target_state, server_enabled, mapping_source
             FROM app.v_tenant_storage_recovery
            WHERE mapping_status <> 'mapped'
            ORDER BY slug NULLS LAST, tenant_id
            LIMIT 100`,
        ),
      ]);
      return {
        operations: operations.rows,
        storage_mappings: storageMappings.rows,
      };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/business-sync-recovery/:id/retry', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    if (!env.SUPERADMIN_DATABASE_URL) {
      throw new HttpError(503, 'provisioning_not_configured');
    }
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let tenant: pg.Client | undefined;
    let lease: Awaited<ReturnType<typeof claimBusinessSyncOperation>> | undefined;
    let operationType: string | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      lease = await claimBusinessSyncOperation(registry, id);
      if (!lease) throw new HttpError(409, 'business_sync_operation_not_recoverable');

      const operationResult = await registry.query(
        'SELECT tenant_id, operation_type, resource_key, desired_state FROM app.business_sync_operations WHERE id = $1 AND status = $2 AND lease_owner = $3',
        [id, 'running', lease.leaseOwner],
      );
      const operation = operationResult.rows[0] as {
        tenant_id: string;
        operation_type: string;
        resource_key: string;
        desired_state: Record<string, unknown>;
      } | undefined;
      if (!operation) throw new Error('business_sync_operation_claim_disappeared');
      operationType = operation.operation_type;

      const tenantId = operation.tenant_id;
      tenant = await connectClientWithRetry(await getTenantAdminConnectionString(registry, tenantId), options);
      const desired = operation.desired_state ?? {};

      if (operation.operation_type === 'business_status') {
        const status = z.enum(['active', 'suspended', 'archived']).parse(desired.status);
        if (status !== 'active') {
          const disabled = await registry.query(
            'UPDATE public.businesses SET status = $2 WHERE id = $1 RETURNING id',
            [tenantId, status],
          );
          if (disabled.rowCount !== 1) throw new Error('registry_business_status_row_missing');
        }

        const tenantUpdated = await tenant.query(
          'UPDATE public.businesses SET status = $2 WHERE id = $1 RETURNING id',
          [tenantId, status],
        );
        if (tenantUpdated.rowCount !== 1) throw new Error('tenant_business_status_row_missing');

        await registry.query('BEGIN');
        try {
          if (status === 'active') {
            const activated = await registry.query(
              'UPDATE public.businesses SET status = $2 WHERE id = $1 RETURNING id',
              [tenantId, status],
            );
            if (activated.rowCount !== 1) throw new Error('registry_business_status_row_missing');
          }
          await registry.query(
            `INSERT INTO public.platform_audit_log
              (actor_type, actor_email, action, tenant_id, metadata)
             VALUES ('super_admin', 'super_admin', 'business_status_changed', $1, $2::jsonb)`,
            [tenantId, JSON.stringify({ status, reason: typeof desired.reason === 'string' ? desired.reason : null, recovered_operation_id: id })],
          );
          await completeBusinessSyncOperation(registry, lease);
          await registry.query('COMMIT');
        } catch (error) {
          await registry.query('ROLLBACK').catch(() => {});
          throw error;
        }
      } else if (operation.operation_type === 'business_profile') {
        const profile = z.object({
          name: z.string().min(2).max(120),
          phone: z.string().nullable(),
          whatsapp_number: z.string().nullable(),
          email: z.string().nullable(),
          about_text: z.string().nullable(),
          config: z.record(z.string(), z.unknown()),
        }).strict().parse(desired);

        const tenantUpdated = await tenant.query(
          `UPDATE public.businesses
              SET name = $2, phone = $3, whatsapp_number = $4,
                  email = $5, about_text = $6, config = $7::jsonb
            WHERE id = $1
            RETURNING id`,
          [tenantId, profile.name, profile.phone, profile.whatsapp_number,
            profile.email, profile.about_text, JSON.stringify(profile.config)],
        );
        if (tenantUpdated.rowCount !== 1) throw new Error('tenant_business_profile_row_missing');

        await registry.query('BEGIN');
        try {
          const mirrored = await registry.query(
            `UPDATE public.businesses
                SET name = $2, phone = $3, whatsapp_number = $4,
                    email = $5, about_text = $6, config = $7::jsonb
              WHERE id = $1
              RETURNING id`,
            [tenantId, profile.name, profile.phone, profile.whatsapp_number,
              profile.email, profile.about_text, JSON.stringify(profile.config)],
          );
          if (mirrored.rowCount !== 1) throw new Error('registry_business_profile_row_missing');
          await completeBusinessSyncOperation(registry, lease);
          await registry.query('COMMIT');
        } catch (error) {
          await registry.query('ROLLBACK').catch(() => {});
          throw error;
        }
      } else if (operation.operation_type === 'business_domain') {
        const domainState = z.object({
          action: z.enum(['upsert', 'verify', 'delete']),
          domain: z.string().min(4).max(253),
          is_verified: z.boolean().optional(),
          is_primary: z.boolean().optional(),
        }).strict().parse(desired);
        const domain = requireDomain(domainState.domain);

        if (domainState.action === 'upsert') {
          const registryWrite = await registry.query(
            `INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (domain) DO UPDATE
               SET is_verified = EXCLUDED.is_verified,
                   is_primary = EXCLUDED.is_primary
             WHERE public.business_domains.tenant_id = EXCLUDED.tenant_id
             RETURNING domain`,
            [tenantId, domain, Boolean(domainState.is_verified), Boolean(domainState.is_primary)],
          );
          if (registryWrite.rowCount !== 1) throw Object.assign(new Error('domain_already_registered'), { code: '23505' });
          const tenantWrite = await tenant.query(
            `INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (domain) DO UPDATE
               SET is_verified = EXCLUDED.is_verified,
                   is_primary = EXCLUDED.is_primary
             WHERE public.business_domains.tenant_id = EXCLUDED.tenant_id
             RETURNING domain`,
            [tenantId, domain, Boolean(domainState.is_verified), Boolean(domainState.is_primary)],
          );
          if (tenantWrite.rowCount !== 1) throw Object.assign(new Error('domain_already_registered'), { code: '23505' });
        } else if (domainState.action === 'verify') {
          const tenantWrite = await tenant.query(
            `INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary)
             VALUES ($1, $2, true, $3)
             ON CONFLICT (domain) DO UPDATE
               SET is_verified = true,
                   is_primary = EXCLUDED.is_primary
             WHERE public.business_domains.tenant_id = EXCLUDED.tenant_id
             RETURNING domain`,
            [tenantId, domain, Boolean(domainState.is_primary)],
          );
          if (tenantWrite.rowCount !== 1) throw Object.assign(new Error('domain_already_registered'), { code: '23505' });
          const registryWrite = await registry.query(
            'UPDATE public.business_domains SET is_verified = true WHERE tenant_id = $1 AND domain = $2 RETURNING domain',
            [tenantId, domain],
          );
          if (registryWrite.rowCount !== 1) throw new Error('registry_domain_row_missing_during_verification');
        } else {
          await registry.query(
            'DELETE FROM public.business_domains WHERE tenant_id = $1 AND domain = $2',
            [tenantId, domain],
          );
          await tenant.query(
            'DELETE FROM public.business_domains WHERE tenant_id = $1 AND domain = $2',
            [tenantId, domain],
          );
        }
        await completeBusinessSyncOperation(registry, lease);
      } else {
        throw new Error('unsupported_business_sync_operation_type');
      }

      return { id, status: 'completed' };
    } catch (error) {
      if (lease && registry) {
        if ((error as { code?: string }).code === '23505' && operationType === 'business_domain') {
          await cancelBusinessSyncOperation(registry, lease, 'DOMAIN_ALREADY_REGISTERED').catch((markError) => {
            req.log.error({ err: markError, operationId: id }, 'business sync conflict cancellation failed');
          });
          throw new HttpError(409, 'domain_already_registered');
        }
        await failBusinessSyncOperation(registry, lease, error).catch((markError) => {
          req.log.error({ err: markError, operationId: id }, 'business sync recovery failure marker could not be updated');
        });
        req.log.error({ err: error, operationId: id }, 'business sync recovery retry failed');
        throw new HttpError(503, 'business_sync_pending_recovery');
      }
      if (error instanceof HttpError) throw error;
      throw error;
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.patch('/businesses/:id/status', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    const input = BusinessStatusInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let tenant: pg.Client | undefined;
    let lease: Awaited<ReturnType<typeof startBusinessSyncOperation>> | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const business = await registry.query(
        'SELECT id, name, slug, status FROM public.businesses WHERE id = $1',
        [tenantId],
      );
      if (!business.rows[0]) throw new HttpError(404, 'business_not_found');

      try {
        lease = await startBusinessSyncOperation(registry, {
          tenantId,
          operationType: 'business_status',
          resourceKey: 'business.status',
          desiredState: { status: input.status, reason: input.reason ?? null },
          requestedBy: 'super_admin',
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new HttpError(409, 'business_sync_recovery_required',
            'An earlier status synchronization for this business still needs recovery.');
        }
        throw error;
      }

      tenant = await connectClientWithRetry(await getTenantAdminConnectionString(registry, tenantId), options);

      let updated = business.rows[0];
      if (input.status !== 'active') {
        // Disable central routing first. If the tenant update fails, the business
        // stays inaccessible and the durable operation remains recoverable.
        await registry.query('BEGIN');
        try {
          const result = await registry.query(
            'UPDATE public.businesses SET status = $2 WHERE id = $1 RETURNING id, name, slug, status',
            [tenantId, input.status],
          );
          if (!result.rows[0]) throw new HttpError(404, 'business_not_found');
          updated = result.rows[0];
          await registry.query('COMMIT');
        } catch (error) {
          await registry.query('ROLLBACK').catch(() => {});
          throw error;
        }
      }

      const tenantUpdated = await tenant.query(
        'UPDATE public.businesses SET status = $2 WHERE id = $1 RETURNING id',
        [tenantId, input.status],
      );
      if (tenantUpdated.rowCount !== 1) throw new Error('tenant_business_status_row_missing');

      await registry.query('BEGIN');
      try {
        if (input.status === 'active') {
          const result = await registry.query(
            'UPDATE public.businesses SET status = $2 WHERE id = $1 RETURNING id, name, slug, status',
            [tenantId, input.status],
          );
          if (!result.rows[0]) throw new HttpError(404, 'business_not_found');
          updated = result.rows[0];
        }
        await registry.query(
          "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id, metadata) VALUES ('super_admin', 'super_admin', 'business_status_changed', $1, $2::jsonb)",
          [tenantId, JSON.stringify({ status: input.status, reason: input.reason ?? null, sync_operation_id: lease!.operationId })],
        );
        await completeBusinessSyncOperation(registry, lease!);
        await registry.query('COMMIT');
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }
      return updated;
    } catch (error) {
      if (lease && registry) {
        await failBusinessSyncOperation(registry, lease, error).catch((markError) => {
          req.log.error({ err: markError, tenantId, operationId: lease!.operationId }, 'business status sync recovery marker could not be updated');
        });
        req.log.error({ err: error, tenantId, operationId: lease.operationId }, 'business status sync requires recovery');
        throw new HttpError(503, 'business_sync_pending_recovery',
          'The status change could not be synchronized. The operation was retained for Super Admin recovery.');
      }
      if (error instanceof HttpError) throw error;
      throw error;
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.patch('/businesses/:id/owner-email-verification', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      const owner = await registry.query(
        `SELECT u.id, u.email
           FROM public.businesses b
           LEFT JOIN public.platform_business_owners bo ON bo.tenant_id = b.id
           LEFT JOIN public.platform_users linked_owner ON linked_owner.id = bo.user_id
           LEFT JOIN LATERAL (
             SELECT candidate.id
               FROM public.platform_users candidate
              WHERE NOT EXISTS (
                SELECT 1 FROM public.platform_business_owners existing_owner
                 WHERE existing_owner.user_id = candidate.id
              )
                AND lower(candidate.email) = lower(COALESCE(b.email, ''))
                AND (
                  SELECT count(*)
                    FROM public.platform_users possible
                   WHERE NOT EXISTS (
                     SELECT 1 FROM public.platform_business_owners linked_owner_check
                      WHERE linked_owner_check.user_id = possible.id
                   )
                     AND lower(possible.email) = lower(COALESCE(b.email, ''))
                ) = 1
              LIMIT 1
           ) candidate_owner ON bo.user_id IS NULL
           JOIN public.platform_users u ON u.id = COALESCE(linked_owner.id, candidate_owner.id)
          WHERE b.id = $1
          LIMIT 1`,
        [tenantId],
      );
      if (!owner.rows[0]) throw new HttpError(404, 'business_owner_not_found_or_ambiguous');
      await registry.query(
        'INSERT INTO public.platform_business_owners (user_id, tenant_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [owner.rows[0].id, tenantId],
      );
      await registry.query(
        `UPDATE public.platform_users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1`,
        [owner.rows[0].id],
      );
      await registry.query(
        `UPDATE public.platform_email_tokens SET consumed_at = now()
         WHERE user_id = $1 AND purpose = 'verify_email' AND consumed_at IS NULL`,
        [owner.rows[0].id],
      );
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id, metadata) VALUES ('super_admin', 'super_admin', 'owner_email_verified_manually', $1, $2::jsonb)",
        [tenantId, JSON.stringify({ owner_email: owner.rows[0].email })],
      );
      return { tenant_id: tenantId, owner_email_verified: true };
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.patch('/businesses/:id/subscription', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    const input = SubscriptionInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      const exists = await registry.query('SELECT 1 FROM public.businesses WHERE id = $1', [tenantId]);
      if (!exists.rowCount) throw new HttpError(404, 'business_not_found');
      const result = await registry.query(
        `INSERT INTO public.platform_subscriptions
           (tenant_id, status, plan_code, trial_started_at, trial_ends_at, current_period_ends_at, canceled_at)
         VALUES (
           $1, $2, COALESCE($5, 'standard'),
           CASE WHEN $2 = 'trialing' THEN now() ELSE NULL END,
           CASE WHEN $2 = 'trialing' THEN COALESCE($3::timestamptz, now() + interval '30 days') ELSE NULL END,
           $4::timestamptz,
           CASE WHEN $2 = 'canceled' THEN now() ELSE NULL END
         )
         ON CONFLICT (tenant_id) DO UPDATE SET
           status = EXCLUDED.status,
           plan_code = COALESCE($5, public.platform_subscriptions.plan_code),
           trial_started_at = CASE WHEN EXCLUDED.status = 'trialing' THEN
             CASE WHEN public.platform_subscriptions.status = 'trialing' THEN public.platform_subscriptions.trial_started_at ELSE EXCLUDED.trial_started_at END
             ELSE NULL END,
           trial_ends_at = CASE WHEN EXCLUDED.status = 'trialing' THEN
             CASE WHEN public.platform_subscriptions.status = 'trialing' THEN public.platform_subscriptions.trial_ends_at ELSE EXCLUDED.trial_ends_at END
             ELSE NULL END,
           current_period_ends_at = CASE WHEN public.platform_subscriptions.status = EXCLUDED.status
             THEN public.platform_subscriptions.current_period_ends_at ELSE EXCLUDED.current_period_ends_at END,
           canceled_at = CASE WHEN EXCLUDED.status = 'canceled'
             THEN COALESCE(public.platform_subscriptions.canceled_at, now()) ELSE NULL END,
           updated_at = now()
         RETURNING tenant_id, status, plan_code, trial_started_at, trial_ends_at, current_period_ends_at, canceled_at`,
        [tenantId, input.status, input.trial_ends_at ?? null, input.current_period_ends_at ?? null, input.plan_code ?? null],
      );
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id, metadata) VALUES ('super_admin', $2, 'subscription_status_changed', $1, $3::jsonb)",
        [tenantId, 'super_admin', JSON.stringify({ status: input.status, plan_code: input.plan_code ?? null })],
      );
      return result.rows[0];
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.post('/businesses/:id/deletion-request', async (req, reply) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const business = await registry.query(
        `SELECT b.id, b.name, b.slug
           FROM public.businesses b
           LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
           LEFT JOIN app.tenant_storage_assignments tsa ON tsa.tenant_id = b.id
          WHERE b.id = $1
            AND (td.tenant_id IS NOT NULL OR tsa.tenant_id IS NOT NULL)
          LIMIT 1`,
        [tenantId],
      );
      if (!business.rows[0]) throw new HttpError(404, 'business_not_found');
      const b = business.rows[0];
      const inserted = await registry.query(
        `INSERT INTO public.business_deletion_requests
           (tenant_id, business_name, business_slug, requested_by_admin, reason)
         VALUES ($1, $2, $3, true, 'מחיקה ביוזמת סופר אדמין')
         ON CONFLICT (tenant_id) WHERE status = 'pending' DO NOTHING
         RETURNING id, status, requested_at`,
        [tenantId, b.name, b.slug],
      );
      const request = inserted.rows[0] ?? (await registry.query(
        "SELECT id, status, requested_at FROM public.business_deletion_requests WHERE tenant_id = $1 AND status = 'pending' LIMIT 1",
        [tenantId],
      )).rows[0];
      if (inserted.rowCount) {
        await registry.query(
          "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id, metadata) VALUES ('super_admin', 'super_admin', 'business_deletion_requested_by_admin', $1, $2::jsonb)",
          [tenantId, JSON.stringify({ request_id: request.id, business_name: b.name, business_slug: b.slug })],
        );
      }
      return reply.code(inserted.rowCount ? 201 : 200).send({
        request,
        message: inserted.rowCount ? 'בקשת המחיקה נוצרה. יש לאשר ולהקפיא את העסק לפני מחיקה מלאה.' : 'כבר קיימת בקשת מחיקה פתוחה לעסק.',
      });
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.get('/deletion-requests', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      const result = await registry.query(
        `SELECT dr.id, dr.tenant_id, dr.reason, dr.status, dr.requested_at,
                dr.reviewed_at, dr.review_note, dr.completed_at,
                dr.backup_verified_at, dr.backup_reference, dr.backup_verified_by,
                COALESCE(dr.business_name, b.name) AS business_name,
                COALESCE(dr.business_slug, b.slug) AS business_slug,
                dr.database_name, COALESCE(u.email, CASE WHEN dr.requested_by_admin THEN 'סופר אדמין' END) AS owner_email,
                u.phone AS owner_phone,
                dr.storage_operation_id,
                so.status AS storage_operation_status,
                so.last_error AS storage_operation_last_error,
                COALESCE(so.target_snapshot->>'storage_mode', tsa.storage_mode,
                  CASE WHEN td.tenant_id IS NOT NULL THEN 'dedicated' END) AS storage_mode,
                COALESCE(so.target_snapshot->>'server_id', st.server_id,
                  CASE WHEN td.tenant_id IS NOT NULL THEN 'primary' END) AS storage_server_id,
                COALESCE(ss.display_name, so.target_snapshot->>'server_id', st.server_id,
                  CASE WHEN td.tenant_id IS NOT NULL THEN 'primary' END) AS storage_server_name,
                COALESCE(so.target_snapshot->>'database_name', dr.database_name, st.database_name, td.database_name) AS storage_database_name,
                COALESCE(so.target_snapshot->>'target_id', st.target_id::text) AS storage_target_id,
                CASE
                  WHEN jsonb_typeof(so.target_snapshot->'media_manifest') = 'array'
                    THEN jsonb_array_length(so.target_snapshot->'media_manifest')
                  WHEN jsonb_typeof(dr.storage_keys) = 'array'
                    THEN jsonb_array_length(dr.storage_keys)
                  ELSE 0
                END AS media_manifest_count
           FROM public.business_deletion_requests dr
           LEFT JOIN public.businesses b ON b.id = dr.tenant_id
           LEFT JOIN public.platform_users u ON u.id = dr.requested_by_user_id
           LEFT JOIN app.storage_operations so ON so.operation_id = dr.storage_operation_id
           LEFT JOIN app.tenant_storage_assignments tsa ON tsa.tenant_id = dr.tenant_id
           LEFT JOIN app.storage_targets st ON st.target_id = tsa.target_id
            LEFT JOIN app.tenant_databases td ON td.tenant_id = dr.tenant_id
           LEFT JOIN app.storage_servers ss ON ss.server_id = st.server_id
          ORDER BY CASE WHEN dr.status = 'pending' THEN 0 WHEN dr.status = 'approved' THEN 1 ELSE 2 END,
                   dr.requested_at DESC
          LIMIT 100`,
      );
      return { requests: result.rows };
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.patch('/deletion-requests/:id/review', async (req) => {
    const requestId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new HttpError(404, 'deletion_request_not_found');
    const input = DeletionReviewInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await registry.query('BEGIN');
      const result = await registry.query(
        `UPDATE public.business_deletion_requests
            SET status = $2, reviewed_at = now(), reviewed_by_email = $4, review_note = $3
          WHERE id = $1 AND status = 'pending'
          RETURNING id, tenant_id, status`,
        [requestId, input.decision === 'approve' ? 'approved' : 'rejected', input.note ?? null, 'super_admin'],
      );
      if (!result.rows[0]) throw new HttpError(404, 'deletion_request_not_found');
      if (input.decision === 'approve') {
        await registry.query("UPDATE public.businesses SET status = 'suspended' WHERE id = $1", [result.rows[0].tenant_id]);
      }
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, tenant_id, metadata) VALUES ('super_admin', $2, 'business_deletion_reviewed', $1, $3::jsonb)",
        [result.rows[0].tenant_id, 'super_admin', JSON.stringify({ decision: input.decision, note: input.note ?? null })],
      );
      await registry.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await registry.end().catch(() => {});
    }
  });

  app.post('/deletion-requests/:id/execute', async (req) => {
    const requestId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new HttpError(404, 'deletion_request_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const backupInput = ExecuteDeletionInput.parse(req.body);

    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let databaseAdmin: pg.Client | undefined;
    let tenant: pg.Client | undefined;
    let googleRefreshTokenEncrypted: string | null = null;
    let storageOperationId: string | undefined;
    let deletionLockAcquired = false;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const deletionLock = await registry.query(
        'SELECT pg_try_advisory_lock(hashtextextended($1::text, 93003)) AS locked',
        [requestId],
      );
      if (deletionLock.rows[0]?.locked !== true) {
        throw new HttpError(409, 'business_deletion_in_progress', 'מחיקת העסק כבר מתבצעת. נסו שוב לאחר סיומה.');
      }
      deletionLockAcquired = true;
      const selected = await registry.query(
        `SELECT id, tenant_id, business_name, business_slug, database_name, storage_keys, status, storage_operation_id
           FROM public.business_deletion_requests WHERE id = $1 LIMIT 1`,
        [requestId],
      );
      const request = selected.rows[0];
      if (!request) throw new HttpError(404, 'deletion_request_not_found');
      if (request.status !== 'approved') throw new HttpError(409, 'deletion_request_not_approved');
      if (!request.tenant_id) {
        throw new HttpError(409, 'tenant_database_mapping_missing',
          'לבקשת המחיקה אין מזהה עסק תקין; המחיקה נעצרה.');
      }

      const idempotencyKey = `business-delete:${requestId}`;
      const priorOperation = await registry.query(
        `SELECT operation_id, operation_type, tenant_id, target_snapshot, status
           FROM app.storage_operations
          WHERE idempotency_key = $1 OR operation_id = $2
          LIMIT 1 FOR UPDATE`,
        [idempotencyKey, request.storage_operation_id ?? null],
      );
      const priorDeletion = priorOperation.rows[0];
      if (priorDeletion &&
          (priorDeletion.operation_type !== 'delete' || priorDeletion.tenant_id !== request.tenant_id)) {
        throw new HttpError(409, 'storage_deletion_operation_mismatch');
      }
      const retrySnapshot = priorDeletion?.target_snapshot as Record<string, unknown> | undefined;
      const placement = await getTenantStoragePlacement(registry, request.tenant_id, retrySnapshot);
      const databaseName = placement.databaseName;
      if (request.database_name && request.database_name !== databaseName) {
        throw new HttpError(409, 'tenant_storage_mapping_changed',
          'מיקום האחסון השתנה מאז פתיחת בקשת המחיקה. יש לבדוק את הבקשה מחדש לפני המשך.');
      }
      const expectedDatabaseName = 'biz_' + String(request.tenant_id).replace(/-/g, '').slice(0, 24);
      const validDatabaseName = placement.mode === 'dedicated'
        ? databaseName === expectedDatabaseName && /^biz_[a-f0-9]{24}$/.test(databaseName)
        : /^btime_shared(?:_[a-z0-9]+)*$/.test(databaseName);
      if (!validDatabaseName) {
        throw new HttpError(409, 'tenant_storage_mapping_mismatch',
          'מיפוי האחסון אינו תואם לעסק; המחיקה נעצרה לפני גישה למסד או לשירות חיצוני.');
      }
      databaseAdmin = await connectClientWithRetry(
        adminServerConnectionString(placement.serverId, process.env), options,
      );
      const rawStorageKeys = Array.isArray(request.storage_keys) ? request.storage_keys as unknown[] : [];
      if (rawStorageKeys.some((key) => typeof key !== 'string')) {
        throw new HttpError(409, 'business_media_manifest_invalid',
          'מחיקת העסק נעצרה: רשימת המדיה השמורה אינה תקינה.');
      }
      let storageKeys = rawStorageKeys as string[];
      assertTenantStorageManifest(request.tenant_id, storageKeys);

      // Destructive deletion is blocked unless an operator explicitly attests that
      // a backup for the assigned storage target was created and its restore/readability was verified.
      const backupRecorded = await registry.query(
        'UPDATE public.business_deletion_requests SET backup_verified_at = now(), backup_reference = $2, backup_verified_by = $3 WHERE id = $1 AND status = \'approved\' RETURNING id',
        [requestId, backupInput.backupReference, 'super_admin'],
      );
      if (!backupRecorded.rowCount) throw new HttpError(409, 'deletion_request_not_approved');
      await registry.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_email, action, metadata) VALUES ('super_admin', 'super_admin', 'business_deletion_backup_verified', $1::jsonb)",
        [JSON.stringify({ deletion_request_id: requestId, backup_reference: backupInput.backupReference })],
      );

      if (request.tenant_id) {
        // Check before revoking external integrations or touching storage.
        // The central queue cascades on business deletion, so unresolved
        // provider outcomes and inventory reservations must be settled first.
        const unsettledCommunication = await registry.query(
          `SELECT count(*)::int AS count,
                  COALESCE(sum(provider_inventory_reserved_units), 0)::bigint AS reserved_units
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1
              AND (provider_inventory_reserved_units > 0
                OR provider_status IN ('submitted', 'accepted', 'queued', 'in_progress', 'sent', 'unknown')
                OR status = 'processing'
                OR locked_until > now()
                OR provider_reconcile_after_at IS NOT NULL)`,
          [request.tenant_id],
        );
        const unsettledCount = Number(unsettledCommunication.rows[0]?.count ?? 0);
        if (unsettledCount > 0) {
          const reservedUnits = Number(unsettledCommunication.rows[0]?.reserved_units ?? 0);
          throw new HttpError(
            409,
            'business_communication_unsettled',
            'מחיקת העסק נעצרה: קיימות ' + unsettledCount +
              ' הודעות שעדיין בתהליך או ממתינות להכרעת הספק' +
              (reservedUnits > 0 ? ' (' + reservedUnits + ' יחידות מלאי עדיין משוריינות).' : '.') +
              ' יש להשלים בירור ולסגור את השריונות לפני המחיקה.',
          );
        }
        const orphanedInventoryReservations = await registry.query(
          `SELECT count(*)::int AS count,
                  COALESCE(sum(reserved_units), 0)::bigint AS reserved_units
             FROM (
               SELECT communication_id, sum(reserved_delta)::bigint AS reserved_units
                 FROM public.platform_communication_provider_inventory_events
                WHERE tenant_id = $1
                GROUP BY communication_id
               HAVING sum(reserved_delta) > 0
             ) open_reservations`,
          [request.tenant_id],
        );
        if (Number(orphanedInventoryReservations.rows[0]?.count ?? 0) > 0) {
          throw new HttpError(
            409,
            'business_communication_unsettled',
            'מחיקת העסק נעצרה: יומן מלאי הספק עדיין מכיל ' +
              Number(orphanedInventoryReservations.rows[0].reserved_units ?? 0) +
              ' יחידות משוריינות, גם אם רשומת התור המרכזי חסרה. יש לברר ולסגור את השריון לפני המחיקה.',
          );
        }
      }
      if (databaseName) {
        const tenantDatabaseExists = await databaseAdmin!.query(
          'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
          [databaseName],
        );
        if (placement.mode === 'shared' && tenantDatabaseExists.rows[0]?.exists !== true) {
          throw new HttpError(503, 'shared_target_database_missing',
            'מסד Shared של העסק אינו זמין. לא בוצעו מחיקת מדיה או נתונים.');
        }
        if (placement.mode === 'dedicated' && tenantDatabaseExists.rows[0]?.exists !== true) {
          const priorDeletionOperation = await registry.query(
            `SELECT operation_id FROM app.storage_operations
              WHERE idempotency_key = $1 OR operation_id = $2
              LIMIT 1`,
            [idempotencyKey, request.storage_operation_id ?? null],
          );
          if (!priorDeletionOperation.rows[0]) {
            throw new HttpError(409, 'tenant_database_missing_without_snapshot',
              'מסד Dedicated חסר לפני שנשמר צילום מצב מחיקה בלתי־משתנה. המחיקה נעצרה ונדרשת בדיקה ידנית.');
          }
        }
        if (tenantDatabaseExists.rows[0]?.exists === true) {
          const communicationTenant = await connectClientWithRetry(
            adminConnectionStringForTarget(placement.serverId, databaseName, process.env), options,
          );
          try {
            const outboxTable = await communicationTenant.query(
              "SELECT to_regclass('public.communication_outbox') IS NOT NULL AS exists",
            );
            if (outboxTable.rows[0]?.exists === true) {
              const tenantReservations = await communicationTenant.query(
                `SELECT count(*)::int AS count,
                        COALESCE(sum(provider_quota_units_reserved), 0)::bigint AS btime_reserved_units,
                        COALESCE(sum(provider_units_reserved), 0)::bigint AS tenant_provider_reserved_units
                   FROM public.communication_outbox
                  WHERE tenant_id = $1
                    AND (provider_quota_units_reserved > 0
                      OR provider_units_reserved > 0
                      OR provider_status IN ('submitted', 'accepted', 'sent', 'unknown')
                      OR status IN ('processing', 'ready_for_provider'))`,
                [request.tenant_id],
              );
              const tenantReservationCount = Number(tenantReservations.rows[0]?.count ?? 0);
              if (tenantReservationCount > 0) {
                const btimeReservedUnits = Number(tenantReservations.rows[0]?.btime_reserved_units ?? 0);
                const tenantProviderReservedUnits = Number(tenantReservations.rows[0]?.tenant_provider_reserved_units ?? 0);
                throw new HttpError(
                  409,
                  'business_communication_unsettled',
                  'מחיקת העסק נעצרה: ב-Outbox העסקי נותרו ' + tenantReservationCount +
                    ' הודעות עם שריון מכסה או תוצאת ספק לא מוכרעת' +
                    (btimeReservedUnits + tenantProviderReservedUnits > 0
                      ? ' (' + btimeReservedUnits + ' יחידות מכסת BTime ו-' +
                        tenantProviderReservedUnits + ' יחידות ספק משוריינות).' : '.') +
                    ' יש להשלים בירור ולסגור את השריונות לפני המחיקה.',
                );
              }
            }
          } finally {
            await communicationTenant.end().catch(() => {});
          }
        }
      }
      if (databaseName) {
        // A Dedicated database may already be absent after a prior deletion
        // attempt dropped it and failed during Registry finalization. Continue
        // only when that attempt's immutable operation snapshot already exists;
        // never invent an empty media manifest after the database is gone.
        const databaseExists = await databaseAdmin!.query(
          'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
          [databaseName],
        );
        if (databaseExists.rows[0]?.exists === true) {
          // The deletion resolver already validated the exact immutable target.
          // Do not re-apply normal readiness checks during a controlled retry.
          tenant = await connectClientWithRetry(
            adminConnectionStringForTarget(placement.serverId, databaseName, process.env), options,
          );
          try {
            const mediaAssetsTable = await tenant.query(
              "SELECT to_regclass('public.media_assets') IS NOT NULL AS exists",
            );
            if (mediaAssetsTable.rows[0]?.exists === true) {
              const assets = await tenant.query(
                'SELECT storage_key FROM public.media_assets WHERE tenant_id = $1 ORDER BY storage_key',
                [request.tenant_id],
              );
              storageKeys = [...new Set([
                ...storageKeys,
                ...assets.rows.flatMap((row: { storage_key: string }) => variantKeys(row.storage_key)),
              ])];
            }
            // Validate the complete manifest before revoking OAuth or deleting any object.
            assertTenantStorageManifest(request.tenant_id, storageKeys);

            // Capture the encrypted token now, but do not revoke it until the
            // immutable operation snapshot and complete media manifest are persisted.
            const googleTable = await tenant.query(
              "SELECT to_regclass('public.google_calendar_connections') IS NOT NULL AS exists",
            );
            if (googleTable.rows[0]?.exists === true) {
              const googleConnection = await tenant.query(
                'SELECT refresh_token_encrypted FROM public.google_calendar_connections WHERE tenant_id = $1',
                [request.tenant_id],
              );
              if (googleConnection.rows[0]) {
                googleRefreshTokenEncrypted = googleConnection.rows[0].refresh_token_encrypted as string;
              }
            }
          } finally {
            await tenant.end();
            tenant = undefined;
          }
        }
        // Persist an immutable operation snapshot and the complete media manifest
        // before removing external objects or tenant rows.
        const targetSnapshot = {
          environment: process.env.NODE_ENV || 'production',
          target_id: placement.targetId,
          server_id: placement.serverId,
          database_name: databaseName,
          storage_mode: placement.mode,
          schema_version: placement.schemaVersion,
          // The full media manifest is captured in the immutable operation snapshot
          // before any external object or tenant data is removed.
          media_manifest: storageKeys,
        };
        if (priorOperation.rows[0]) {
          const prior = priorOperation.rows[0];
          const snapshot = prior.target_snapshot ?? {};
          if (prior.operation_type !== 'delete' || prior.tenant_id !== request.tenant_id ||
              snapshot.environment !== targetSnapshot.environment ||
              snapshot.target_id !== targetSnapshot.target_id ||
              snapshot.server_id !== targetSnapshot.server_id ||
              snapshot.database_name !== targetSnapshot.database_name ||
              snapshot.storage_mode !== targetSnapshot.storage_mode ||
              snapshot.schema_version !== targetSnapshot.schema_version) {
            throw new HttpError(409, 'storage_deletion_operation_mismatch');
          }
          storageOperationId = prior.operation_id;
          const savedManifest = snapshot.media_manifest;
          if (!Array.isArray(savedManifest) || savedManifest.some((key: unknown) => typeof key !== 'string')) {
            throw new HttpError(409, 'storage_deletion_manifest_missing',
              'The existing deletion operation has no immutable media manifest; stop for manual reconciliation.');
          }
          // A retry may discover fewer keys after partial deletion, but it must
          // never silently add a new object to an already-frozen manifest.
          if (storageKeys.some((key) => !(savedManifest as string[]).includes(key))) {
            throw new HttpError(409, 'storage_deletion_manifest_changed',
              'The tenant media inventory changed after the deletion manifest was frozen; stop for manual reconciliation.');
          }
          storageKeys = [...savedManifest] as string[];
          if (prior.status !== 'succeeded') {
            await registry.query(
              `UPDATE app.storage_operations
                  SET status = 'running', attempt_count = attempt_count + 1,
                      started_at = now(), completed_at = NULL, last_error = NULL
                WHERE operation_id = $1`,
              [storageOperationId],
            );
          }
        } else {
          const operation = await registry.query(
            `INSERT INTO app.storage_operations
               (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by, started_at)
             VALUES ('delete', $1, $2, $3::jsonb, 'running', 'super_admin', now())
             RETURNING operation_id`,
            [request.tenant_id, idempotencyKey, JSON.stringify(targetSnapshot)],
          );
          storageOperationId = operation.rows[0].operation_id;
        }
        assertTenantStorageManifest(request.tenant_id, storageKeys);
        await registry.query(
          `UPDATE public.business_deletion_requests
              SET database_name = $2, storage_keys = $3::jsonb, storage_operation_id = $4
            WHERE id = $1`,
          [requestId, placement.mode === 'dedicated' ? databaseName : null, JSON.stringify(storageKeys), storageOperationId],
        );
      }

      // The immutable operation snapshot and media manifest now exist. Only
      // after that durable recovery point may we revoke external integrations.
      if (googleRefreshTokenEncrypted) {
        if (!isGoogleCalendarConfigured()) {
          throw new HttpError(503, 'google_calendar_revocation_not_configured',
            'לעסק יש חיבור Google Calendar פעיל, אך הגדרות הביטול אינן זמינות. המחיקה נעצרה כדי לא להשאיר הרשאה חיצונית פעילה.');
        }
        const refreshToken = decryptGoogleToken(googleRefreshTokenEncrypted);
        const revokeResponse = await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: refreshToken }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!revokeResponse.ok && revokeResponse.status !== 400) {
          throw new HttpError(502, 'google_calendar_revocation_failed',
            'לא הצלחנו לבטל את הרשאת Google Calendar. אפשר לנסות שוב; העסק עדיין לא נמחק.');
        }
      }

      // Re-check immediately before the destructive storage operation. The
      // manifest is frozen in the immutable operation snapshot and reused on retries.
      assertTenantStorageManifest(request.tenant_id, storageKeys);

      for (let offset = 0; offset < storageKeys.length; offset += 1000) {
        await storage.remove(storageKeys.slice(offset, offset + 1000));
      }
      if (placement.mode === 'shared') {
        const sharedTenant = await connectClientWithRetry(
          adminConnectionStringForTarget(placement.serverId, databaseName, process.env), options,
        );
        try {
          await deleteTenantRowsFromSharedDatabase(sharedTenant, request.tenant_id);
        } finally {
          await sharedTenant.end().catch(() => {});
        }
      } else {
        await databaseAdmin!.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`);
      }

      await registry.query('BEGIN');
      try {
        if (storageOperationId) {
          await registry.query(
            `UPDATE app.storage_operations
                SET status = 'succeeded', completed_at = now(), last_error = NULL
              WHERE operation_id = $1`,
            [storageOperationId],
          );
          if (placement.targetId) {
            await registry.query(
              'SELECT app.complete_tenant_storage_deletion($1, $2)',
              [request.tenant_id, storageOperationId],
            );
          }
        }
        if (placement.mode === 'dedicated' && placement.targetId) {
          await registry.query(
            `UPDATE app.storage_targets
                SET lifecycle_state = 'disabled', readiness_verified_at = NULL, updated_at = now()
              WHERE target_id = $1 AND storage_mode = 'dedicated'
                AND NOT EXISTS (SELECT 1 FROM app.tenant_storage_assignments WHERE target_id = $1)`,
            [placement.targetId],
          );
        }
        await registry.query('DELETE FROM app.tenant_databases WHERE tenant_id = $1', [request.tenant_id]);
        await registry.query('DELETE FROM public.businesses WHERE id = $1', [request.tenant_id]);
        await registry.query(
          `UPDATE public.business_deletion_requests
              SET status = 'completed', completed_at = now(), tenant_id = NULL,
                  database_name = $2, storage_keys = $3::jsonb, storage_operation_id = $4
            WHERE id = $1`,
          [requestId, placement.mode === 'dedicated' ? databaseName : null, JSON.stringify(storageKeys), storageOperationId ?? null],
        );
        await registry.query(
          `INSERT INTO public.platform_audit_log
             (actor_type, actor_email, action, tenant_id, metadata)
           VALUES ('super_admin', 'super_admin', 'business_deleted', NULL, $1::jsonb)`,
          [JSON.stringify({
            tenant_id: request.tenant_id, deletion_request_id: requestId,
            business_name: request.business_name, business_slug: request.business_slug,
            database_name: databaseName, storage_mode: placement.mode, server_id: placement.serverId,
          })],
        );
        await registry.query('COMMIT');
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }
      return {
        deleted: true,
        business_name: request.business_name,
        message: placement.mode === 'shared'
          ? 'נתוני העסק והמדיה הוסרו מתוך המסד המשותף; מסד Shared נשאר פעיל עבור העסקים האחרים.'
          : 'העסק, מסד הנתונים הייעודי וקובצי המדיה שנרשמו הוסרו.',
      };
    } catch (error) {
      if (storageOperationId && registry) {
        await registry.query(
          `UPDATE app.storage_operations
              SET status = 'failed', last_error = $2, completed_at = now()
            WHERE operation_id = $1
              AND EXISTS (
                SELECT 1 FROM public.business_deletion_requests
                 WHERE id = $3 AND status = 'approved'
              )`,
          [storageOperationId, (error instanceof Error ? error.message : 'business_deletion_failed').slice(0, 3900), requestId],
        ).catch(() => {});
      }
      if (error instanceof HttpError) throw error;
      req.log.error({ err: error }, 'approved business deletion failed');
      throw new HttpError(500, 'business_deletion_failed', 'Business deletion failed; the approved request can be retried safely.');
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      if (databaseAdmin) await databaseAdmin.end().catch(() => {});
      if (registry && deletionLockAcquired) {
        await registry.query(
          'SELECT pg_advisory_unlock(hashtextextended($1::text, 93003))',
          [requestId],
        ).catch(() => {});
      }
      if (registry) await registry.end().catch(() => {});
    }
  });

  // ---- Custom domains (central registry + tenant DB stay synchronized) ----
  app.get('/businesses/:id/domains', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const result = await registry.query(
        'SELECT domain, is_verified, is_primary FROM public.business_domains WHERE tenant_id = $1 ORDER BY is_primary DESC, domain',
        [tenantId],
      );
      return { domains: result.rows };
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.post('/businesses/:id/domains', async (req, reply) => {
    const tenantId = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    const { domain: rawDomain } = DomainInput.parse(req.body);
    const domain = requireDomain(rawDomain);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let tenant: pg.Client | undefined;
    let lease: Awaited<ReturnType<typeof startBusinessSyncOperation>> | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const business = await registry.query('SELECT id FROM public.businesses WHERE id = $1', [tenantId]);
      if (!business.rowCount) throw new HttpError(404, 'business_not_found');
      const existingRegistry = await registry.query(
        'SELECT tenant_id, is_verified, is_primary FROM public.business_domains WHERE domain = $1',
        [domain],
      );
      if (existingRegistry.rowCount && existingRegistry.rows[0].tenant_id !== tenantId) {
        throw new HttpError(409, 'domain_already_registered');
      }

      tenant = await connectClientWithRetry(await getTenantAdminConnectionString(registry, tenantId), options);
      const existingTenant = await tenant.query(
        'SELECT tenant_id FROM public.business_domains WHERE domain = $1',
        [domain],
      );
      if (existingTenant.rowCount && existingTenant.rows[0].tenant_id !== tenantId) {
        throw new HttpError(409, 'domain_already_registered');
      }

      const verified = Boolean(existingRegistry.rows[0]?.is_verified);
      try {
        lease = await startBusinessSyncOperation(registry, {
          tenantId,
          operationType: 'business_domain',
          resourceKey: `business.domain:${domain}`,
          desiredState: { action: 'upsert', domain, is_verified: verified, is_primary: Boolean(existingRegistry.rows[0]?.is_primary) },
          requestedBy: 'super_admin',
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new HttpError(409, 'business_sync_recovery_required',
            'A previous update for this domain still needs recovery.');
        }
        throw error;
      }

      const registryWrite = await registry.query(
        `INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (domain) DO UPDATE
           SET is_verified = EXCLUDED.is_verified,
               is_primary = EXCLUDED.is_primary
         WHERE public.business_domains.tenant_id = EXCLUDED.tenant_id
         RETURNING tenant_id`,
        [tenantId, domain, verified, Boolean(existingRegistry.rows[0]?.is_primary)],
      );
      if (registryWrite.rowCount !== 1) throw Object.assign(new Error('domain_already_registered'), { code: '23505' });

      const tenantWrite = await tenant.query(
        `INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (domain) DO UPDATE
           SET is_verified = EXCLUDED.is_verified,
               is_primary = EXCLUDED.is_primary
         WHERE public.business_domains.tenant_id = EXCLUDED.tenant_id
         RETURNING tenant_id`,
        [tenantId, domain, verified, Boolean(existingRegistry.rows[0]?.is_primary)],
      );
      if (tenantWrite.rowCount !== 1) throw Object.assign(new Error('domain_already_registered'), { code: '23505' });

      await completeBusinessSyncOperation(registry, lease);
      return reply.code(existingRegistry.rowCount && existingTenant.rowCount ? 200 : 201).send({
        domain,
        verified,
        verification: {
          type: 'TXT',
          name: `_torahtrainer-verification.${domain}`,
          value: `torahtrainer-verification=${tenantId}`,
        },
        next_step: verified
          ? 'DNS ownership is already verified. Connect the domain to Vercel and configure its DNS records.'
          : 'Add the TXT record, wait for DNS propagation, then call the verify endpoint.',
      });
    } catch (error) {
      if (lease && registry) {
        if ((error as { code?: string }).code === '23505') {
          await cancelBusinessSyncOperation(registry, lease, 'DOMAIN_ALREADY_REGISTERED').catch((markError) => {
            req.log.error({ err: markError, tenantId, operationId: lease!.operationId },
              'domain sync conflict marker could not be updated');
          });
          throw new HttpError(409, 'domain_already_registered');
        }
        await failBusinessSyncOperation(registry, lease, error).catch((markError) => {
          req.log.error({ err: markError, tenantId, operationId: lease!.operationId },
            'domain sync recovery marker could not be updated');
        });
        req.log.error({ err: error, tenantId, operationId: lease.operationId }, 'domain registration sync requires recovery');
        throw new HttpError(503, 'business_sync_pending_recovery',
          'The Registry domain record was retained. The tenant mirror needs Super Admin recovery.');
      }
      if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'domain_already_registered');
      if (error instanceof HttpError) throw error;
      req.log.error({ err: error }, 'custom domain registration failed');
      throw new HttpError(500, 'domain_registration_failed');
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.post('/businesses/:id/domains/:domain/verify', async (req) => {
    const tenantId = String((req.params as { id: string }).id);
    const domain = requireDomain(decodeURIComponent(String((req.params as { domain: string }).domain)));
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let tenant: pg.Client | undefined;
    let lease: Awaited<ReturnType<typeof startBusinessSyncOperation>> | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const domainRow = await registry.query(
        'SELECT tenant_id, is_primary FROM public.business_domains WHERE domain = $1',
        [domain],
      );
      if (!domainRow.rowCount) throw new HttpError(404, 'domain_not_registered');
      if (domainRow.rows[0].tenant_id !== tenantId) throw new HttpError(409, 'domain_already_registered');
      if (!(await hasDomainVerification(domain, tenantId))) {
        throw new HttpError(409, 'dns_verification_not_found', 'TXT verification record was not found');
      }

      tenant = await connectClientWithRetry(await getTenantAdminConnectionString(registry, tenantId), options);
      try {
        lease = await startBusinessSyncOperation(registry, {
          tenantId,
          operationType: 'business_domain',
          resourceKey: `business.domain:${domain}`,
          desiredState: { action: 'verify', domain, is_verified: true, is_primary: Boolean(domainRow.rows[0].is_primary) },
          requestedBy: 'super_admin',
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new HttpError(409, 'business_sync_recovery_required',
            'A previous update for this domain still needs recovery.');
        }
        throw error;
      }

      const tenantUpdated = await tenant.query(
        `INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary)
         VALUES ($1, $2, true, $3)
         ON CONFLICT (domain) DO UPDATE
           SET is_verified = true,
               is_primary = EXCLUDED.is_primary
         WHERE public.business_domains.tenant_id = EXCLUDED.tenant_id
         RETURNING domain`,
        [tenantId, domain, Boolean(domainRow.rows[0].is_primary)],
      );
      if (tenantUpdated.rowCount !== 1) throw Object.assign(new Error('domain_already_registered'), { code: '23505' });

      const registryUpdated = await registry.query(
        'UPDATE public.business_domains SET is_verified = true WHERE tenant_id = $1 AND domain = $2 RETURNING domain',
        [tenantId, domain],
      );
      if (registryUpdated.rowCount !== 1) throw new Error('registry_domain_row_missing_during_verification');

      await completeBusinessSyncOperation(registry, lease);
      return {
        domain,
        verified: true,
        note: 'DNS ownership verified. The domain still must be connected to the web hosting provider and pointed to its target.',
      };
    } catch (error) {
      if (lease && registry) {
        if ((error as { code?: string }).code === '23505') {
          await cancelBusinessSyncOperation(registry, lease, 'DOMAIN_ALREADY_REGISTERED').catch((markError) => {
            req.log.error({ err: markError, tenantId, operationId: lease!.operationId },
              'domain verification conflict marker could not be updated');
          });
          throw new HttpError(409, 'domain_already_registered');
        }
        await failBusinessSyncOperation(registry, lease, error).catch((markError) => {
          req.log.error({ err: markError, tenantId, operationId: lease!.operationId },
            'domain verification recovery marker could not be updated');
        });
        req.log.error({ err: error, tenantId, operationId: lease.operationId }, 'domain verification sync requires recovery');
        throw new HttpError(503, 'business_sync_pending_recovery',
          'The tenant domain mirror may be verified, but Registry synchronization needs Super Admin recovery.');
      }
      if (error instanceof HttpError) throw error;
      throw error;
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.delete('/businesses/:id/domains/:domain', async (req, reply) => {
    const tenantId = String((req.params as { id: string }).id);
    const domain = requireDomain(decodeURIComponent(String((req.params as { domain: string }).domain)));
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new HttpError(404, 'business_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'provisioning_not_configured');
    const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
    let registry: pg.Client | undefined;
    let tenant: pg.Client | undefined;
    let lease: Awaited<ReturnType<typeof startBusinessSyncOperation>> | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, options);
      const registryDomain = await registry.query(
        'SELECT tenant_id FROM public.business_domains WHERE domain = $1',
        [domain],
      );
      if (registryDomain.rowCount && registryDomain.rows[0].tenant_id !== tenantId) {
        throw new HttpError(409, 'domain_already_registered');
      }

      tenant = await connectClientWithRetry(await getTenantAdminConnectionString(registry, tenantId), options);
      const tenantDomain = await tenant.query(
        'SELECT tenant_id FROM public.business_domains WHERE domain = $1',
        [domain],
      );
      if (tenantDomain.rowCount && tenantDomain.rows[0].tenant_id !== tenantId) {
        throw new HttpError(409, 'domain_already_registered');
      }
      if (!registryDomain.rowCount && !tenantDomain.rowCount) throw new HttpError(404, 'domain_not_registered');

      try {
        lease = await startBusinessSyncOperation(registry, {
          tenantId,
          operationType: 'business_domain',
          resourceKey: `business.domain:${domain}`,
          desiredState: { action: 'delete', domain },
          requestedBy: 'super_admin',
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new HttpError(409, 'business_sync_recovery_required',
            'A previous update for this domain still needs recovery.');
        }
        throw error;
      }

      // Remove central routing first. If the tenant mirror deletion fails, the
      // operation ledger preserves enough information for an idempotent retry.
      await registry.query(
        'DELETE FROM public.business_domains WHERE tenant_id = $1 AND domain = $2',
        [tenantId, domain],
      );
      await tenant.query(
        'DELETE FROM public.business_domains WHERE tenant_id = $1 AND domain = $2',
        [tenantId, domain],
      );
      await completeBusinessSyncOperation(registry, lease);
      return reply.code(204).send();
    } catch (error) {
      if (lease && registry) {
        await failBusinessSyncOperation(registry, lease, error).catch((markError) => {
          req.log.error({ err: markError, tenantId, operationId: lease!.operationId },
            'domain deletion recovery marker could not be updated');
        });
        req.log.error({ err: error, tenantId, operationId: lease.operationId }, 'domain deletion sync requires recovery');
        throw new HttpError(503, 'business_sync_pending_recovery',
          'Central domain routing was removed; the tenant mirror needs Super Admin recovery.');
      }
      if (error instanceof HttpError) throw error;
      throw error;
    } finally {
      if (tenant) await tenant.end().catch(() => {});
      if (registry) await registry.end().catch(() => {});
    }
  });


  // ---- Platform-owned marketing content and owner communications ----
  app.get('/platform-content/:key', async (req) => {
    const key = String((req.params as { key: string }).key);
    if (!['marketing_page', 'legal_documents'].includes(key)) throw new HttpError(404, 'platform_content_not_found');
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'admin_not_configured');
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      const result = await registry.query(
        'SELECT content, updated_at FROM public.platform_content WHERE content_key = $1',
        [key],
      );
      return { content: result.rows[0]?.content ?? null, updated_at: result.rows[0]?.updated_at ?? null };
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.put('/platform-content/:key', async (req) => {
    const key = String((req.params as { key: string }).key);
    if (!['marketing_page', 'legal_documents'].includes(key)) throw new HttpError(404, 'platform_content_not_found');
    const content = key === 'marketing_page' ? PlatformMarketingContentInput.parse(req.body) : PlatformLegalContentInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'admin_not_configured');
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await registry.query('BEGIN');
      try {
        if (key === 'legal_documents') {
          const next = content as z.infer<typeof PlatformLegalContentInput>;
          const previousResult = await registry.query(
            'SELECT content FROM public.platform_content WHERE content_key = $1 FOR UPDATE',
            [key],
          );
          const previous = previousResult.rows[0]?.content;
          if (previous) {
            for (const language of ['he', 'en', 'ru'] as const) {
              const changed = (['terms_of_use', 'privacy_policy', 'accessibility_statement'] as const).some(document => {
                const before = previous.documents?.[document]?.[language];
                const after = next.documents[document][language];
                return (before?.title ?? '') !== after.title || (before?.body ?? '') !== after.body;
              });
              if (changed && previous.version?.[language] === next.version[language]) {
                throw new HttpError(409, 'legal_version_must_change');
              }
            }
          }
        }
        const result = await registry.query(
          `INSERT INTO public.platform_content (content_key, content, updated_at)
           VALUES ($1, $2::jsonb, now())
           ON CONFLICT (content_key) DO UPDATE
             SET content = EXCLUDED.content, updated_at = now()
           RETURNING content, updated_at`,
          [key, JSON.stringify(content)],
        );
        await registry.query('COMMIT');
        return { content: result.rows[0].content, updated_at: result.rows[0].updated_at };
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.post('/platform-media', { bodyLimit: 9 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const file = await req.file();
    if (!file) throw new HttpError(400, 'image_required');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw new HttpError(415, 'unsupported_image_type');
    }
    const source = await file.toBuffer();
    if (source.length > 8 * 1024 * 1024) throw new HttpError(413, 'image_too_large');
    let output: Buffer;
    try {
      const metadata = await sharp(source, { limitInputPixels: 40_000_000 }).metadata();
      if (!metadata.format || !['jpeg', 'png', 'webp'].includes(metadata.format)) throw new Error('unsupported');
      output = await sharp(source, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: 2200, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 86, mozjpeg: true })
        .toBuffer();
    } catch {
      throw new HttpError(400, 'invalid_image');
    }
    const assetId = randomUUID();
    const key = `${PLATFORM_MEDIA_NAMESPACE}/${assetId}.jpg`;
    await storage.put(key, output, 'image/jpeg');
    const base = env.MEDIA_BASE_URL.replace(/\/+$/, '');
    return reply.code(201).send({
      url: `${base}/media/${PLATFORM_MEDIA_NAMESPACE}/${assetId}.jpg`,
      content_type: 'image/jpeg',
      size_bytes: output.length,
    });
  });

  app.get('/messages', async () => {
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'admin_not_configured');
    let registry: pg.Client | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      const result = await registry.query(
        `SELECT m.id, m.title, m.body, m.source_language, m.translations, m.channel, m.category, m.audience, m.status, m.created_at, m.completed_at,
                count(r.id)::int AS recipient_count,
                count(r.id) FILTER (WHERE r.email_status = 'accepted')::int AS email_accepted_count,
                count(r.id) FILTER (WHERE r.email_status = 'failed')::int AS email_failed_count,
                count(r.id) FILTER (WHERE r.email_status = 'skipped_consent')::int AS email_skipped_count,
                count(r.id) FILTER (WHERE r.email_delivered_at IS NOT NULL)::int AS email_delivered_count,
                count(r.id) FILTER (WHERE r.email_opened_at IS NOT NULL)::int AS email_opened_count,
                count(r.id) FILTER (WHERE r.in_app_read_at IS NOT NULL)::int AS in_app_read_count,
                COALESCE(json_agg(json_build_object(
                  'business_name', b.name,
                  'email', r.email_address,
                  'email_status', r.email_status,
                  'language', r.language,
                  'email_error', r.email_error,
                  'delivered_at', r.email_delivered_at,
                  'opened_at', r.email_opened_at,
                  'in_app_read_at', r.in_app_read_at
                ) ORDER BY r.created_at) FILTER (WHERE r.id IS NOT NULL), '[]'::json) AS recipients
           FROM public.platform_messages m
           LEFT JOIN public.platform_message_recipients r ON r.message_id = m.id
           LEFT JOIN public.businesses b ON b.id = r.tenant_id
          GROUP BY m.id
          ORDER BY m.created_at DESC
          LIMIT 50`,
      );
      return { messages: result.rows };
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

  app.post('/messages', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const input = SendPlatformMessageInput.parse(req.body);
    if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'admin_not_configured');
    if (input.channel !== 'in_app' && (!env.BREVO_API_KEY || !env.EMAIL_FROM)) {
      throw new HttpError(503, 'email_service_not_configured');
    }
    let registry: pg.Client | undefined;
    let messageId: string | undefined;
    try {
      registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL, {
        ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await registry.query('BEGIN');
      try {
        const inserted = await registry.query(
          `INSERT INTO public.platform_messages
             (request_key, title, body, source_language, translations, channel, category, audience, status)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb, 'queued')
           ON CONFLICT (request_key) DO NOTHING
           RETURNING id`,
          [input.requestKey, input.title, input.body, input.sourceLanguage,
            JSON.stringify(input.translations ?? {}), input.channel, input.category, JSON.stringify(input.audience)],
        );
        messageId = inserted.rows[0]?.id as string | undefined;
        if (!messageId) throw new HttpError(409, 'duplicate_message_submission');
        const recipients = await registry.query(
          `SELECT u.id AS user_id, bo.tenant_id, u.email, u.preferred_language,
                  COALESCE(consent.granted, false) AS marketing_email
             FROM public.platform_users u
             JOIN public.platform_business_owners bo ON bo.user_id = u.id
             LEFT JOIN LATERAL (
               SELECT granted FROM public.platform_user_consents
                WHERE user_id = u.id AND consent_type = 'marketing_email'
                ORDER BY recorded_at DESC, id DESC LIMIT 1
             ) consent ON true
            WHERE u.role = 'owner' AND u.disabled_at IS NULL
              AND ($1::boolean OR bo.tenant_id = ANY($2::uuid[]))
            ORDER BY u.created_at ASC`,
          [input.audience.type === 'all', input.audience.type === 'selected' ? input.audience.businessIds : []],
        );
        if (!recipients.rowCount) throw new HttpError(404, 'no_message_recipients');
        for (const recipient of recipients.rows) {
          const wantsEmail = input.channel === 'email' || input.channel === 'both';
          const consented = input.category === 'service' || recipient.marketing_email === true;
          const emailStatus = !wantsEmail ? 'not_requested' : !recipient.email || !consented ? 'skipped_consent' : 'pending';
          const selectedTranslation = resolvePlatformMessageTranslation({
            preferredLanguage: recipient.preferred_language,
            sourceLanguage: input.sourceLanguage,
            translations: input.translations,
            fallbackTitle: input.title,
            fallbackBody: input.body,
          });
          await registry.query(
            `INSERT INTO public.platform_message_recipients
              (message_id, user_id, tenant_id, email_address, email_status, language, localized_title, localized_body)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [messageId, recipient.user_id, recipient.tenant_id, recipient.email, emailStatus,
              selectedTranslation.language, selectedTranslation.title, selectedTranslation.body],
          );
        }
        await registry.query('UPDATE public.platform_messages SET status = $2 WHERE id = $1', [messageId, 'sending']);
        await registry.query('COMMIT');
      } catch (error) {
        await registry.query('ROLLBACK').catch(() => {});
        throw error;
      }

      const pending = await registry.query(
        `SELECT r.id, r.email_address, r.language, r.localized_title, r.localized_body
           FROM public.platform_message_recipients r
          WHERE r.message_id = $1 AND r.email_status = 'pending'
          ORDER BY r.created_at ASC`,
        [messageId],
      );
      for (const recipient of pending.rows) {
        try {
          const result = await sendPlatformEmail(
            recipient.email_address,
            recipient.localized_title || input.title,
            recipient.localized_body || input.body,
            recipient.language,
          );
          await registry.query(
            `UPDATE public.platform_message_recipients
                SET email_status = 'accepted', email_provider_message_id = $2, email_accepted_at = now(), email_error = NULL
              WHERE id = $1`,
            [recipient.id, result.messageId],
          );
        } catch (error) {
          const reason = error instanceof Error ? error.message.slice(0, 500) : 'provider_error';
          await registry.query(
            `UPDATE public.platform_message_recipients
                SET email_status = 'failed', email_error = $2
              WHERE id = $1`,
            [recipient.id, reason],
          );
        }
      }
      const counts = await registry.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE email_status = 'accepted')::int AS accepted,
                count(*) FILTER (WHERE email_status = 'failed')::int AS failed,
                count(*) FILTER (WHERE email_status = 'pending')::int AS pending
           FROM public.platform_message_recipients WHERE message_id = $1`,
        [messageId],
      );
      const summary = counts.rows[0];
      const status = input.channel === 'in_app' ? 'sent' : summary.failed > 0 ? (summary.accepted > 0 ? 'partial' : 'failed') : summary.accepted > 0 ? 'accepted' : input.channel === 'both' ? 'partial' : 'skipped';
      await registry.query(
        'UPDATE public.platform_messages SET status = $2, completed_at = now() WHERE id = $1',
        [messageId, status],
      );
      return reply.code(201).send({
        id: messageId,
        status,
        recipient_count: summary.total,
        email_accepted_count: summary.accepted,
        email_failed_count: summary.failed,
        email_pending_count: summary.pending,
        note: 'accepted means the provider accepted the email request; it does not confirm delivery or opening.',
      });
    } finally {
      if (registry) await registry.end().catch(() => {});
    }
  });

};
