import { z } from 'zod';

const Env = z.object({
  PORT: z.coerce.number().default(3000),
  APP_DATABASE_URL: z.string().min(1),
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  MEDIA_BASE_URL: z.string().url(),
  CORS_ORIGINS: z.string().default(''),
  SUPERADMIN_DATABASE_URL: z.string().optional(),
  // PostgreSQL owner/CREATEDB-capable connection used only for provisioning.
  DATABASE_ADMIN_URL: z.string().optional(),
  SUPERADMIN_API_TOKEN: z.string().min(32).optional(),
  PUBLIC_BASE_URL: z.string().url().optional(),
  BREVO_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(3).optional(),
  BREVO_WEBHOOK_TOKEN: z.string().min(32).optional(),
  VIBRATE_WEBHOOK_SECRET: z.string().min(32).optional(),
  // Shared secret for the HTTP-only communication runner to trigger API-side work.
  COMMUNICATION_RECOVERY_TOKEN: z.string().min(32).optional(),
  GOOGLE_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_OAUTH_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_OAUTH_STATE_SECRET: z.string().min(32).optional(),
  GOOGLE_TOKEN_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  // Dedicated AES-256-GCM key for recoverable permanent seller management links.
  MANAGEMENT_TOKEN_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  WEB_PUSH_VAPID_PUBLIC_KEY: z.string().optional(),
  WEB_PUSH_VAPID_PRIVATE_KEY: z.string().optional(),
  WEB_PUSH_VAPID_SUBJECT: z.string().optional(),
  PUSH_SUBSCRIPTION_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  PUSH_CAPABILITY_HMAC_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  // Independent keys for end-customer names/phone encryption and blind indexes.
  CUSTOMER_PII_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  CUSTOMER_PII_SEARCH_HMAC_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),

  // שדות חדשים שהתווספו לניהול תמונות ואחסון:
  STORAGE_DRIVER: z.enum(['s3', 'local']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('./.storage'),
  S3_ENDPOINT: z.string().url().optional().or(z.literal('')),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional().or(z.literal('')),
  S3_ACCESS_KEY_ID: z.string().optional().or(z.literal('')),
  S3_SECRET_ACCESS_KEY: z.string().optional().or(z.literal('')),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'),
}).superRefine((value, ctx) => {
  const encryptionConfigured = Boolean(value.CUSTOMER_PII_ENCRYPTION_KEY);
  const searchConfigured = Boolean(value.CUSTOMER_PII_SEARCH_HMAC_KEY);
  if (encryptionConfigured !== searchConfigured) {
    ctx.addIssue({ code: 'custom', path: ['CUSTOMER_PII_SEARCH_HMAC_KEY'], message: 'Customer PII encryption and search keys must be configured together.' });
  }
});

export const env = Env.parse(process.env);
// import { z } from 'zod';
//
// const Env = z.object({
//   PORT: z.coerce.number().default(3000),
//   APP_DATABASE_URL: z.string().min(1),
//   DATABASE_SSL: z.enum(['true', 'false']).default('false'),
//   MEDIA_BASE_URL: z.string().url(),
//   CORS_ORIGINS: z.string().default(''),
// });
//
// export const env = Env.parse(process.env);
