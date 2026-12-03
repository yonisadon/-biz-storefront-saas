import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { env } from '../config';
import { HttpError } from '../errors';
import { normalizeInternationalPhone } from '../util';
import { provisionBusinessForOwner } from '../provisioning';
import { createManagementToken, decryptManagementToken, encryptManagementToken, extractManagementTokenFromUrl, managementTokenMatches } from '../managementTokenCrypto';
import { sendBrevoEmail } from '../email';
import { retryTransientOperation } from '../retryTransient';
import { resolvePublishedPlatformLegalDocuments } from '../platformLegalLocalization';

const SESSION_COOKIE = 'btime_session';
const SESSION_DAYS = 3;
const VERIFY_HOURS = 24;
const RESET_MINUTES = 30;

const RegisterInput = z.object({
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(8).max(40),
  password: z.string().min(10).max(128),
  termsAccepted: z.literal(true),
  privacyAccepted: z.literal(true),
  consentLocale: z.enum(['he', 'en', 'ru']).default('he'),
  consentVersion: z.string().trim().min(1).max(64),
  preferredLanguage: z.enum(['he', 'en', 'ru']).default('he'),
  marketingEmail: z.boolean().default(false),
  marketingSms: z.boolean().default(false),
}).strict();

const LoginInput = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
}).strict();

const TokenInput = z.object({ token: z.string().min(32).max(128) }).strict();
const ResetInput = TokenInput.extend({ password: z.string().min(10).max(128) }).strict();
const OwnerBusinessInput = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().min(2).max(63).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  whatsapp_number: z.string().trim().max(40).optional(),
  storefront_language: z.enum(['he', 'en', 'ru']).default('he'),
}).strict();
const ManagementLinkAssociationInput = z.object({ management_url: z.string().url().max(2000) }).strict();
const ClaimBusinessInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/) }).strict();
const DeletionRequestInput = z.object({ reason: z.string().trim().max(1000).optional() }).strict();

let registryPool: pg.Pool | undefined;
function registry(): pg.Pool {
  if (!env.SUPERADMIN_DATABASE_URL) throw new HttpError(503, 'account_service_not_configured');
  if (!registryPool) {
    registryPool = new pg.Pool({
      connectionString: env.SUPERADMIN_DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    registryPool.on('error', (error) => console.error('platform account registry pool error', error.message));
  }
  return registryPool;
}

async function connectRegistryClient(): Promise<pg.PoolClient> {
  return retryTransientOperation(async () => {
    const client = await registry().connect();
    try {
      // A pool can hand out a socket just as a sleeping database is waking up.
      // Verify it before beginning a session transaction.
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }, 'platform account registry connection');
}

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const randomToken = () => randomBytes(32).toString('base64url');

function passwordHash(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function passwordMatches(password: string, encoded: string): boolean {
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' || parts[1] !== '32768' || parts[2] !== '8' || parts[3] !== '1') return false;
  try {
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (salt.length !== 16 || expected.length !== 64) return false;
    const actual = scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function cookieValue(req: FastifyRequest): string | null {
  const raw = String(req.headers.cookie ?? '');
  for (const item of raw.split(';')) {
    const [name, ...parts] = item.trim().split('=');
    if (name === SESSION_COOKIE) {
      try { return decodeURIComponent(parts.join('=')); } catch { return null; }
    }
  }
  return null;
}

function setSessionCookie(reply: FastifyReply, token: string): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 24 * 60 * 60}${secure}`);
}

function clearSessionCookie(reply: FastifyReply): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

async function createSession(userId: string, reply: FastifyReply): Promise<void> {
  const token = randomToken();
  const client = await connectRegistryClient();
  try {
    await client.query('BEGIN');
    // Keep active sessions on other devices, but remove expired rows for this user
    // when a new authenticated session is issued. No background cleanup is needed.
    await client.query(
      'DELETE FROM public.platform_sessions WHERE user_id = $1 AND expires_at <= now()',
      [userId],
    );
    await client.query(
      'INSERT INTO public.platform_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + ($3::int * interval \'1 day\'))',
      [userId, digest(token), SESSION_DAYS],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  setSessionCookie(reply, token);
}

async function currentUser(req: FastifyRequest): Promise<any | null> {
  const token = cookieValue(req);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const result = await registry().query(
    `SELECT u.id, u.email, u.phone, u.role, u.email_verified_at, u.created_at, u.preferred_language,
            b.id AS business_id, b.name AS business_name, b.slug AS business_slug, b.status AS business_status,
            EXISTS (
              SELECT 1 FROM public.platform_audit_log business_origin
               WHERE business_origin.tenant_id = b.id
                 AND business_origin.actor_type = 'owner'
                 AND business_origin.action = 'business_created'
            ) AS is_self_registered_business,
            s.status AS subscription_status, s.trial_ends_at, s.current_period_ends_at,
            (SELECT dr.status FROM public.business_deletion_requests dr WHERE dr.tenant_id = b.id ORDER BY dr.requested_at DESC LIMIT 1) AS deletion_request_status
       FROM public.platform_sessions ps
       JOIN public.platform_users u ON u.id = ps.user_id
       LEFT JOIN public.platform_business_owners bo ON bo.user_id = u.id
       LEFT JOIN public.businesses b ON b.id = bo.tenant_id
       LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
      WHERE ps.token_hash = $1 AND ps.revoked_at IS NULL AND ps.expires_at > now()
        AND u.disabled_at IS NULL AND (u.email_verified_at IS NOT NULL OR u.role = 'super_admin')
      LIMIT 1`,
    [digest(token)],
  );
  if (!result.rows[0]) return null;
  await registry().query(
    'UPDATE public.platform_sessions SET last_used_at = now() WHERE token_hash = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval \'10 minutes\')',
    [digest(token)],
  );
  return result.rows[0];
}

async function getPublishedLegalDocuments(language: 'he' | 'en' | 'ru') {
  const client = await connectRegistryClient();
  try {
    const result = await client.query(
      "SELECT content FROM public.platform_content WHERE content_key = 'legal_documents' LIMIT 1",
    );
    return resolvePublishedPlatformLegalDocuments(result.rows[0]?.content, language);
  } finally {
    client.release();
  }
}

async function sendEmail(to: string, subject: string, html: string, textContent: string): Promise<void> {
  if (!env.PUBLIC_BASE_URL) throw new HttpError(503, 'email_service_not_configured');
  await sendBrevoEmail({ to, subject, html, textContent });
}

type VerificationLanguage = 'he' | 'en' | 'ru';
function verificationEmailContent(language: VerificationLanguage, verifyUrl: string, resend = false) {
  const copy = {
    he: {
      subject: 'אימות כתובת המייל שלך ב-BTime',
      heading: resend ? 'השלמת ההרשמה ל-BTime' : 'ברוכים הבאים ל-BTime',
      intro: resend ? 'כדי להשלים את ההרשמה, יש לאמת את כתובת הדוא״ל באמצעות הקישור:' : 'כדי להשלים את פתיחת החשבון ולהמשיך להקמת העסק, יש לאמת את כתובת הדוא״ל באמצעות הקישור:',
      action: 'אימות כתובת הדוא״ל', expiry: 'הקישור תקף ל-24 שעות.',
      ignore: 'אם לא ביקשת להירשם, אפשר להתעלם מההודעה.',
    },
    en: {
      subject: 'Verify your BTime email address',
      heading: resend ? 'Complete your BTime registration' : 'Welcome to BTime',
      intro: 'To complete your account registration and continue setting up your business, verify your email address using this link:',
      action: 'Verify email address', expiry: 'This link is valid for 24 hours.',
      ignore: resend ? '' : 'If you did not request an account, you can ignore this email.',
    },
    ru: {
      subject: 'Подтвердите адрес электронной почты в BTime',
      heading: resend ? 'Завершение регистрации в BTime' : 'Добро пожаловать в BTime',
      intro: 'Чтобы завершить регистрацию аккаунта и продолжить настройку бизнеса, подтвердите адрес электронной почты по ссылке:',
      action: 'Подтвердить адрес электронной почты', expiry: 'Ссылка действительна в течение 24 часов.',
      ignore: resend ? '' : 'Если вы не запрашивали создание аккаунта, просто проигнорируйте это письмо.',
    },
  }[language];
  const direction = language === 'he' ? 'rtl' : 'ltr';
  const textContent = [copy.heading, '', copy.intro, verifyUrl, '', copy.expiry, copy.ignore].filter(Boolean).join('\n');
  const html = `<!doctype html><html lang="${language}" dir="${direction}"><body dir="${direction}" style="font-family:Arial,sans-serif;line-height:1.7"><h2>${copy.heading}</h2><p>${copy.intro}</p><p><a href="${verifyUrl}">${copy.action}</a></p><p>${copy.expiry}</p>${copy.ignore ? `<p>${copy.ignore}</p>` : ''}</body></html>`;
  return { subject: copy.subject, html, textContent };
}

async function issueEmailToken(userId: string, purpose: 'verify_email' | 'reset_password'): Promise<string> {
  const token = randomToken();
  const interval = purpose === 'verify_email' ? `interval '${VERIFY_HOURS} hours'` : `interval '${RESET_MINUTES} minutes'`;
  await registry().query(
    'UPDATE public.platform_email_tokens SET consumed_at = now() WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL',
    [userId, purpose],
  );
  await registry().query(
    `INSERT INTO public.platform_email_tokens (user_id, token_hash, purpose, expires_at) VALUES ($1, $2, $3, now() + ${interval})`,
    [userId, digest(token), purpose],
  );
  return token;
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('onClose', async () => {
    if (registryPool) {
      const pool = registryPool;
      registryPool = undefined;
      await pool.end();
    }
  });

  app.post('/register', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const input = RegisterInput.parse(req.body);
    if (!env.BREVO_API_KEY || !env.EMAIL_FROM || !env.PUBLIC_BASE_URL) throw new HttpError(503, 'email_service_not_configured');
    const email = input.email.toLowerCase();
    const phone = normalizeInternationalPhone(input.phone);
    if (!phone) throw new HttpError(400, 'invalid_phone');
    const legalDocuments = await getPublishedLegalDocuments(input.consentLocale);
    if (!legalDocuments.available || !legalDocuments.version) throw new HttpError(409, 'legal_documents_unavailable');
    if (input.consentVersion !== legalDocuments.version) throw new HttpError(409, 'legal_documents_version_changed');
    const client = await connectRegistryClient();
    let token: string;
    try {
      await client.query('BEGIN');
      const role = 'owner';
      const inserted = await client.query(
        'INSERT INTO public.platform_users (email, phone, password_hash, role, preferred_language) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [email, phone, passwordHash(input.password), role, input.preferredLanguage],
      );
      const userId = inserted.rows[0].id as string;
      const consentVersion = legalDocuments.version;
      await client.query(
        `INSERT INTO public.platform_user_consents (user_id, consent_type, granted, consent_version, consent_locale, source)
         VALUES ($1, 'terms_of_use', true, $2, $3, 'registration'),
                ($1, 'privacy_policy', true, $2, $3, 'registration'),
                ($1, 'marketing_email', $4, $2, NULL, 'registration'),
                ($1, 'marketing_sms', $5, $2, NULL, 'registration')`,
        [userId, consentVersion, legalDocuments.language, input.marketingEmail, input.marketingSms],
      );
      // Keep account creation, consent records and verification token atomic.
      // Only connection acquisition/health check is retried; this transaction is not.
      token = randomToken();
      await client.query(
        "INSERT INTO public.platform_email_tokens (user_id, token_hash, purpose, expires_at) VALUES ($1, $2, 'verify_email', now() + interval '24 hours')",
        [userId, digest(token)],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if ((error as { code?: string }).code === '23505') {
        return reply.code(202).send({ message: 'בקשת ההרשמה התקבלה. אם ניתן להשלים הרשמה עם כתובת הדוא״ל הזו, נשלח אליה קישור לאימות ולהמשך הקמת העסק. כדאי לבדוק גם בתיקיית הספאם.' });
      }
      throw error;
    } finally {
      client.release();
    }

    const verifyUrl = `${env.PUBLIC_BASE_URL!.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
    const verificationEmail = verificationEmailContent(input.preferredLanguage, verifyUrl);
    await sendEmail(email, verificationEmail.subject, verificationEmail.html, verificationEmail.textContent);
    return reply.code(202).send({ message: 'בקשת ההרשמה התקבלה. אם ניתן להשלים הרשמה עם כתובת הדוא״ל הזו, נשלח אליה קישור לאימות ולהמשך הקמת העסק. כדאי לבדוק גם בתיקיית הספאם.' });
  });

  app.post('/resend-verification', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const { email } = z.object({ email: z.string().trim().email().max(254) }).strict().parse(req.body);
    const result = await registry().query(
      'SELECT id, email, preferred_language FROM public.platform_users WHERE email = $1 AND email_verified_at IS NULL AND disabled_at IS NULL LIMIT 1',
      [email.toLowerCase()],
    );
    if (result.rows[0] && env.BREVO_API_KEY && env.EMAIL_FROM && env.PUBLIC_BASE_URL) {
      try {
        const token = await issueEmailToken(result.rows[0].id, 'verify_email');
        const verifyUrl = `${env.PUBLIC_BASE_URL!.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
        const language: VerificationLanguage = result.rows[0].preferred_language === 'en' || result.rows[0].preferred_language === 'ru'
          ? result.rows[0].preferred_language
          : 'he';
        const verificationEmail = verificationEmailContent(language, verifyUrl, true);
        await sendEmail(result.rows[0].email, verificationEmail.subject, verificationEmail.html, verificationEmail.textContent);
      } catch (error) {
        req.log.warn({ err: error }, 'verification email could not be resent');
      }
    }
    return reply.code(202).send({ message: 'אם קיים חשבון שעדיין ממתין לאימות, נשלח אליו קישור חדש. כדאי לבדוק גם בתיקיית הספאם.' });
  });

  app.post('/verify-email', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const { token } = TokenInput.parse(req.body);
    const db = registry();
    const client = await db.connect();
    let userId: string | undefined;
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT t.id AS token_id, u.id AS user_id, u.email, u.phone, u.role
           FROM public.platform_email_tokens t
           JOIN public.platform_users u ON u.id = t.user_id
          WHERE t.token_hash = $1 AND t.purpose = 'verify_email'
            AND t.consumed_at IS NULL AND t.expires_at > now() AND u.disabled_at IS NULL
          FOR UPDATE OF t`,
        [digest(token)],
      );
      if (!result.rows[0]) throw new HttpError(400, 'verification_link_invalid_or_expired');
      const { token_id, user_id } = result.rows[0];
      userId = user_id as string;
      await client.query('UPDATE public.platform_email_tokens SET consumed_at = now() WHERE id = $1', [token_id]);
      await client.query('UPDATE public.platform_users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1', [user_id]);
      if (result.rows[0].role !== 'super_admin') {
        const matches = await client.query(
          `SELECT b.id
             FROM public.businesses b
             LEFT JOIN public.platform_business_owners bo ON bo.tenant_id = b.id
            WHERE bo.tenant_id IS NULL
              AND lower(COALESCE(b.email, '')) = $1
            ORDER BY b.created_at DESC
            LIMIT 2`,
          [result.rows[0].email],
        );
        if (matches.rows.length === 1) {
          const claimed = await client.query(
            'INSERT INTO public.platform_business_owners (user_id, tenant_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING tenant_id',
            [user_id, matches.rows[0].id],
          );
          if (claimed.rowCount) {
            await client.query(
              "INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, tenant_id) VALUES ('owner', $1, $2, 'business_claimed', $3)",
              [user_id, result.rows[0].email, matches.rows[0].id],
            );
          }
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await createSession(userId!, reply);
    return { verified: true, message: 'כתובת המייל אומתה בהצלחה.' };
  });

  app.post('/login', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const input = LoginInput.parse(req.body);
    const result = await retryTransientOperation(
      () => registry().query(
        'SELECT id, password_hash, email_verified_at, disabled_at, role FROM public.platform_users WHERE email = $1 LIMIT 1',
        [input.email.toLowerCase()],
      ),
      'platform account login lookup',
    );
    const user = result.rows[0];
    if (!user || user.disabled_at || !passwordMatches(input.password, user.password_hash)) {
      throw new HttpError(401, 'invalid_credentials');
    }
    const role = user.role as string;
    if (!user.email_verified_at && role !== 'super_admin') throw new HttpError(403, 'email_not_verified');
    await createSession(user.id, reply);
    return { authenticated: true, role };
  });

  app.get('/me', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    return { user };
  });

  // Account access is reserved for accounts that created their business through
  // self-service registration. An admin-created business remains a management-link
  // business even if it is later claimed by an account with a matching email.
  app.get('/account-access', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (user.role === 'super_admin') throw new HttpError(403, 'account_access_not_available');
    if (user.business_id && user.is_self_registered_business !== true) {
      throw new HttpError(403, 'account_access_not_available');
    }
    return { allowed: true };
  });

  app.put('/language', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    const input = z.object({ language: z.enum(['he', 'en', 'ru']) }).strict().parse(req.body);
    await registry().query(
      'UPDATE public.platform_users SET preferred_language = $2, updated_at = now() WHERE id = $1',
      [user.id, input.language],
    );
    return { language: input.language };
  });

  app.get('/consents', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    const result = await registry().query(
      `SELECT DISTINCT ON (consent_type) consent_type, granted, consent_version, recorded_at
         FROM public.platform_user_consents
        WHERE user_id = $1 AND consent_type IN ('marketing_email', 'marketing_sms')
        ORDER BY consent_type, recorded_at DESC, id DESC`,
      [user.id],
    );
    const latest = new Map(result.rows.map((row: any) => [row.consent_type, row.granted]));
    return { marketingEmail: latest.get('marketing_email') === true, marketingSms: latest.get('marketing_sms') === true };
  });

  app.put('/consents', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    const input = z.object({ marketingEmail: z.boolean(), marketingSms: z.boolean() }).strict().parse(req.body);
    const db = registry();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        `SELECT DISTINCT ON (consent_type) consent_type, granted
           FROM public.platform_user_consents
          WHERE user_id = $1 AND consent_type IN ('marketing_email', 'marketing_sms')
          ORDER BY consent_type, recorded_at DESC, id DESC`,
        [user.id],
      );
      const latest = new Map(current.rows.map((row: any) => [row.consent_type, row.granted]));
      const version = '2026-11-18-v1';
      for (const [type, granted] of [['marketing_email', input.marketingEmail], ['marketing_sms', input.marketingSms]] as const) {
        if (latest.get(type) !== granted) {
          await client.query(
            `INSERT INTO public.platform_user_consents (user_id, consent_type, granted, consent_version, source)
             VALUES ($1, $2, $3, $4, 'account_settings')`,
            [user.id, type, granted, version],
          );
        }
      }
      await client.query(
        `INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, metadata)
         VALUES ('owner', $1, $2, 'consent_preferences_updated', $3::jsonb)`,
        [user.id, user.email, JSON.stringify({ marketingEmail: input.marketingEmail, marketingSms: input.marketingSms })],
      );
      await client.query('COMMIT');
      return { marketingEmail: input.marketingEmail, marketingSms: input.marketingSms };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/logout', async (req, reply) => {
    const token = cookieValue(req);
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      await registry().query('DELETE FROM public.platform_sessions WHERE token_hash = $1', [digest(token)]);
    }
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.post('/forgot-password', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const { email } = z.object({ email: z.string().trim().email().max(254) }).strict().parse(req.body);
    const result = await registry().query(
      `SELECT id, email FROM public.platform_users WHERE email = $1 AND (email_verified_at IS NOT NULL OR role = 'super_admin') AND disabled_at IS NULL LIMIT 1`,
      [email.toLowerCase()],
    );
    if (result.rows[0]) {
      const token = await issueEmailToken(result.rows[0].id, 'reset_password');
      const resetUrl = `${env.PUBLIC_BASE_URL!.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
      try {
        await sendEmail(result.rows[0].email, 'איפוס סיסמה ל-BTime',
          `<!doctype html><html lang="he" dir="rtl"><body dir="rtl" style="font-family:Arial,sans-serif;line-height:1.7"><h2>איפוס סיסמה</h2><p>כדי לבחור סיסמה חדשה, לחצו על הקישור:</p><p><a href="${resetUrl}">איפוס סיסמה</a></p><p>הקישור תקף ל-30 דקות. אם לא ביקשת לאפס סיסמה, אפשר להתעלם מההודעה.</p></body></html>`,
          `איפוס סיסמה ל-BTime\n\nכדי לבחור סיסמה חדשה, פתחו את הקישור הבא:\n${resetUrl}\n\nהקישור תקף ל-30 דקות. אם לא ביקשת לאפס סיסמה, אפשר להתעלם מההודעה.`);
      } catch (error) {
        req.log.warn({ err: error }, 'password reset email could not be sent');
      }
    }
    return reply.code(202).send({ message: 'בקשת איפוס הסיסמה התקבלה. אם קיימת כתובת מייל מאומתת המשויכת לחשבון, יישלח אליה קישור חד-פעמי. הקישור יהיה בתוקף למשך 30 דקות. כדאי לבדוק גם בתיקיית הספאם.' });
  });

  app.post('/reset-password', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req) => {
    const { token, password } = ResetInput.parse(req.body);
    const db = registry();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT t.id AS token_id, u.id AS user_id
           FROM public.platform_email_tokens t
           JOIN public.platform_users u ON u.id = t.user_id
          WHERE t.token_hash = $1 AND t.purpose = 'reset_password'
            AND t.consumed_at IS NULL AND t.expires_at > now() AND u.disabled_at IS NULL
          FOR UPDATE OF t`,
        [digest(token)],
      );
      if (!result.rows[0]) throw new HttpError(400, 'reset_link_invalid_or_expired');
      const userId = result.rows[0].user_id as string;
      await client.query('UPDATE public.platform_email_tokens SET consumed_at = now() WHERE user_id = $1 AND purpose = \'reset_password\' AND consumed_at IS NULL', [userId]);
      await client.query('UPDATE public.platform_users SET password_hash = $2, updated_at = now() WHERE id = $1', [userId, passwordHash(password)]);
      await client.query('DELETE FROM public.platform_sessions WHERE user_id = $1', [userId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { reset: true, message: 'הסיסמה עודכנה. אפשר להתחבר מחדש.' };
  });
  app.post('/business', async (req, reply) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (user.role === 'super_admin') throw new HttpError(403, 'super_admin_cannot_own_business');
    if (user.business_id) throw new HttpError(409, 'business_already_exists');
    const input = OwnerBusinessInput.parse(req.body);
    const created = await provisionBusinessForOwner(
      { id: user.id, email: user.email, phone: user.phone },
      input,
    );
    return reply.code(201).send({
      business: created,
      management_url: created.management_url,
      public_url: `${env.PUBLIC_BASE_URL!.replace(/\/+$/, '')}/biz/${created.slug}`,
      trial_days: 30,
    });
  });

  app.post('/management-link', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (user.role === 'super_admin') throw new HttpError(403, 'super_admin_has_no_business_management_link');
    if (!user.business_id) throw new HttpError(404, 'business_not_found');
    if (!env.PUBLIC_BASE_URL) throw new HttpError(503, 'management_link_not_configured');
    const access = await registry().query(
      'SELECT app.is_tenant_subscription_accessible($1) AS allowed',
      [user.business_id],
    );
    if (access.rows[0]?.allowed !== true) throw new HttpError(403, 'subscription_inactive');

    const client = await registry().connect();
    let managementToken = '';
    try {
      await client.query('BEGIN');
      const business = await client.query(
        'SELECT id FROM public.businesses WHERE id = $1 FOR UPDATE',
        [user.business_id],
      );
      if (!business.rowCount) throw new HttpError(404, 'business_not_found');
      const existing = await client.query(
        `SELECT id, token_hash, encrypted_token
           FROM public.access_tokens
          WHERE tenant_id = $1 AND expires_at IS NULL AND revoked_at IS NULL
          ORDER BY created_at
          FOR UPDATE`,
        [user.business_id],
      );
      if (existing.rows.length > 1) throw new HttpError(409, 'management_link_ambiguous');
      if (existing.rows.length === 0) {
        // Older owner-created businesses had only short-lived links. Since no
        // permanent link existed, create their first fixed link now.
        const generated = createManagementToken();
        await client.query(
          "INSERT INTO public.access_tokens (tenant_id, token_hash, encrypted_token, label) VALUES ($1, $2, $3, 'permanent seller link')",
          [user.business_id, generated.tokenHash, generated.encryptedToken],
        );
        managementToken = generated.token;
      } else {
        const row = existing.rows[0];
        if (!row.encrypted_token) throw new HttpError(409, 'management_link_association_required');
        managementToken = decryptManagementToken(row.encrypted_token);
        if (!managementTokenMatches(managementToken, Buffer.from(row.token_hash))) {
          throw new HttpError(503, 'management_link_unavailable');
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { management_url: `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/manage/${managementToken}` };
  });

  app.post('/management-link/associate', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (user.role === 'super_admin') throw new HttpError(403, 'super_admin_has_no_business_management_link');
    if (!user.business_id) throw new HttpError(404, 'business_not_found');
    if (!env.PUBLIC_BASE_URL) throw new HttpError(503, 'management_link_not_configured');
    const input = ManagementLinkAssociationInput.parse(req.body);
    const token = extractManagementTokenFromUrl(input.management_url, env.PUBLIC_BASE_URL);
    const tokenHash = digest(token);
    const encryptedToken = encryptManagementToken(token);
    const client = await registry().connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT id, token_hash, encrypted_token
           FROM public.access_tokens
          WHERE tenant_id = $1 AND token_hash = $2
            AND expires_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [user.business_id, tokenHash],
      );
      if (!existing.rowCount) throw new HttpError(404, 'management_link_not_found');
      if (existing.rows[0].encrypted_token) {
        if (!managementTokenMatches(token, Buffer.from(existing.rows[0].token_hash))) {
          throw new HttpError(409, 'management_link_already_associated');
        }
      } else {
        const other = await client.query(
          `SELECT 1 FROM public.access_tokens
            WHERE tenant_id = $1 AND expires_at IS NULL AND revoked_at IS NULL
              AND encrypted_token IS NOT NULL AND id <> $2
            LIMIT 1`,
          [user.business_id, existing.rows[0].id],
        );
        if (other.rowCount) throw new HttpError(409, 'management_link_already_associated');
        await client.query(
          'UPDATE public.access_tokens SET encrypted_token = $2 WHERE id = $1',
          [existing.rows[0].id, encryptedToken],
        );
      }
      await client.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, tenant_id) VALUES ('owner', $1, $2, 'management_link_associated', $3)",
        [user.id, user.email, user.business_id],
      );
      await client.query('COMMIT');
      return { associated: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/claim-business', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (user.role === 'super_admin') throw new HttpError(403, 'super_admin_cannot_claim_business');
    const input = ClaimBusinessInput.parse(req.body);
    const tokenHash = digest(input.token);
    const client = await registry().connect();
    try {
      await client.query('BEGIN');
      const businessResult = await client.query(
        `SELECT b.id, b.email, app.is_tenant_subscription_accessible(b.id) AS accessible
           FROM public.access_tokens t
           JOIN public.businesses b ON b.id = t.tenant_id
          WHERE t.token_hash = $1
            AND t.revoked_at IS NULL
            AND (t.expires_at IS NULL OR t.expires_at > now())
          FOR UPDATE OF t, b`,
        [tokenHash],
      );
      if (!businessResult.rowCount) throw new HttpError(404, 'management_link_not_found');
      const business = businessResult.rows[0];
      if (business.accessible !== true) throw new HttpError(403, 'subscription_inactive');
      if (!business.email) throw new HttpError(409, 'business_claim_email_required');
      if (String(business.email).trim().toLowerCase() !== String(user.email).trim().toLowerCase()) {
        throw new HttpError(403, 'business_claim_email_mismatch');
      }

      const existingOwner = await client.query(
        'SELECT user_id FROM public.platform_business_owners WHERE tenant_id = $1 FOR UPDATE',
        [business.id],
      );
      if (existingOwner.rowCount) {
        if (existingOwner.rows[0].user_id === user.id) {
          await client.query('COMMIT');
          return { claimed: true, already_claimed: true };
        }
        throw new HttpError(409, 'business_already_claimed');
      }
      const existingBusiness = await client.query(
        'SELECT tenant_id FROM public.platform_business_owners WHERE user_id = $1 FOR UPDATE',
        [user.id],
      );
      if (existingBusiness.rowCount) throw new HttpError(409, 'business_already_exists');

      await client.query(
        'INSERT INTO public.platform_business_owners (user_id, tenant_id) VALUES ($1, $2)',
        [user.id, business.id],
      );
      await client.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, tenant_id, metadata) VALUES ('owner', $1, $2, 'business_claimed', $3, $4::jsonb)",
        [user.id, user.email, business.id, JSON.stringify({ source: 'management_link' })],
      );
      await client.query('COMMIT');
      return { claimed: true, already_claimed: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if ((error as { code?: string }).code === '23505') {
        throw new HttpError(409, 'business_already_exists');
      }
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/subscription/cancel', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (!user.business_id) throw new HttpError(404, 'business_not_found');
    const db = registry();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        "UPDATE public.platform_subscriptions SET status = 'canceled', canceled_at = now(), updated_at = now() WHERE tenant_id = $1 AND status IN ('trialing', 'active') RETURNING status",
        [user.business_id],
      );
      if (!updated.rowCount) throw new HttpError(409, 'subscription_not_cancellable');
      await client.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, tenant_id) VALUES ('owner', $1, $2, 'subscription_cancelled', $3)",
        [user.id, user.email, user.business_id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { canceled: true, message: 'המנוי בוטל. אתר העסק וממשק הניהול נחסמו; החשבון האישי נשאר זמין.' };
  });

  app.post('/deletion-request', async (req, reply) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'not_authenticated');
    if (!user.business_id) throw new HttpError(404, 'business_not_found');
    const { reason } = DeletionRequestInput.parse(req.body ?? {});
    const db = registry();
    const inserted = await db.query(
      `INSERT INTO public.business_deletion_requests (tenant_id, business_name, business_slug, requested_by_user_id, reason)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id) WHERE status = 'pending' DO NOTHING
       RETURNING id, status, requested_at`,
      [user.business_id, user.business_name, user.business_slug, user.id, reason || null],
    );
    const request = inserted.rows[0] ?? (await db.query(
      "SELECT id, status, requested_at FROM public.business_deletion_requests WHERE tenant_id = $1 AND status = 'pending' LIMIT 1",
      [user.business_id],
    )).rows[0];
    if (inserted.rowCount) {
      await db.query(
        "INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, tenant_id, metadata) VALUES ('owner', $1, $2, 'business_deletion_requested', $3, $4::jsonb)",
        [user.id, user.email, user.business_id, JSON.stringify({ request_id: request.id })],
      );
    }
    return reply.code(inserted.rowCount ? 201 : 200).send({
      request,
      message: 'בקשת המחיקה נשלחה וממתינה לאישור מנהל. העסק והנתונים לא יימחקו עד לאישור מפורש.',
    });
  });


  app.get('/platform-legal', async (req) => {
    const query = z.object({ language: z.enum(['he', 'en', 'ru']).default('he') }).parse(req.query);
    return getPublishedLegalDocuments(query.language);
  });

  app.get('/notifications', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'unauthorized');
    const result = await registry().query(
      `SELECT r.id, COALESCE(r.localized_title, m.title) AS title,
              COALESCE(r.localized_body, m.body) AS body,
              r.language, m.created_at, r.in_app_read_at
         FROM public.platform_message_recipients r
         JOIN public.platform_messages m ON m.id = r.message_id
        WHERE r.user_id = $1 AND m.channel IN ('in_app', 'both')
        ORDER BY m.created_at DESC
        LIMIT 30`,
      [user.id],
    );
    return { notifications: result.rows };
  });

  app.post('/notifications/:id/read', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'unauthorized');
    const id = String((req.params as { id: string }).id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'notification_not_found');
    const result = await registry().query(
      `UPDATE public.platform_message_recipients r
          SET in_app_read_at = COALESCE(in_app_read_at, now())
         FROM public.platform_messages m
        WHERE r.id = $1 AND r.user_id = $2 AND m.id = r.message_id
          AND m.channel IN ('in_app', 'both')
        RETURNING r.id, r.in_app_read_at`,
      [id, user.id],
    );
    if (!result.rowCount) throw new HttpError(404, 'notification_not_found');
    return { id: result.rows[0].id, read_at: result.rows[0].in_app_read_at };
  });




};
