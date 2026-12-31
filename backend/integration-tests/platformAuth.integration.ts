import assert from 'node:assert/strict';
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { derivePushCapabilityToken, generateVapidKeys, hashPushCapability } from '../src/pushCrypto';
import { loadBusyMinuteRanges } from '../src/appointmentAvailability';

test('platform account lifecycle and independent marketing consents', async () => {
  const databaseUrl = 'postgres://postgres:postgres@localhost:5432/btime_registry_test';
  const runtimeUrl = new URL(databaseUrl);
  runtimeUrl.username = 'app_runtime';
  runtimeUrl.password = 'integration-runtime-password';
  process.env.APP_DATABASE_URL = runtimeUrl.toString();
  process.env.SUPERADMIN_DATABASE_URL = databaseUrl;
  process.env.DATABASE_ADMIN_URL = databaseUrl;
  process.env.MEDIA_BASE_URL = 'http://localhost:3000';
  process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
  process.env.BREVO_API_KEY = 'integration-test-key';
  process.env.EMAIL_FROM = 'BTime Tests <noreply@example.test>';
  process.env.DATABASE_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.SUPERADMIN_API_TOKEN = 't'.repeat(48);
  process.env.MANAGEMENT_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  const vapidKeys = generateVapidKeys();
  process.env.WEB_PUSH_VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.WEB_PUSH_VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.WEB_PUSH_VAPID_SUBJECT = 'mailto:push-tests@example.test';
  process.env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY = 'c'.repeat(64);
  process.env.PUSH_CAPABILITY_HMAC_KEY = 'd'.repeat(64);
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'integration-google-client';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'integration-google-secret';
  process.env.GOOGLE_OAUTH_REDIRECT_URI = 'http://localhost:3000/api/google-calendar/callback';
  process.env.GOOGLE_OAUTH_STATE_SECRET = 'f'.repeat(64);
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'e'.repeat(64);
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = 'b'.repeat(64);
  process.env.CUSTOMER_PII_SEARCH_HMAC_KEY = 'c'.repeat(64);

  const sentEmails: Array<{ to: Array<{ email: string }>; subject: string; htmlContent: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), 'https://api.brevo.com/v3/smtp/email');
    sentEmails.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 201 });
  }) as typeof fetch;

  const pgModule = await import('pg');
  const roleSetup = new pgModule.default.Client({ connectionString: databaseUrl });
  await roleSetup.connect();
  await roleSetup.query("DO $role_setup$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN CREATE ROLE app_runtime LOGIN; END IF; END $role_setup$");
  await roleSetup.query(`ALTER ROLE app_runtime WITH LOGIN PASSWORD 'integration-runtime-password'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
  await roleSetup.end();
  const { buildServer } = await import('../src/server');
  const { storage } = await import('../src/storage');
  const originalStorageRemove = storage.remove;
  const Pool = pgModule.default.Pool;
  const pool = new Pool({ connectionString: databaseUrl });
  let inventoryAccountId: string | null = null;
  let emptyInventoryAccountId: string | null = null;
  let reminderWorkerAppointmentId = '';
  const inventoryProviderCode = 'integration_test_provider';
  const email = `platform-test-${randomUUID()}@example.test`;
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  let sessionCookie = '';
  let ownerSessionCookie = '';
  let claimSessionCookie = '';
  const pushClientEcdh = createECDH('prime256v1');
  pushClientEcdh.generateKeys();
  const customerSubscription = {
    endpoint: `https://fcm.googleapis.com/fcm/send/integration-${randomUUID()}`,
    keys: {
      p256dh: pushClientEcdh.getPublicKey(undefined, 'uncompressed').toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };

  const extractToken = (html: string, route: 'verify-email' | 'reset-password') => {
    const match = html.match(new RegExp(`/${route}\\?token=([^"&]+)`));
    assert.ok(match, `expected ${route} token in mocked email`);
    return decodeURIComponent(match[1]);
  };

  try {
    app = await buildServer();
    // This long lifecycle integration test exercises many independent API calls.
    // Give each injected request its own synthetic client IP so the production
    // per-IP abuse limiter does not make unrelated assertions order-dependent.
    // Rate-limit behavior is covered separately; this changes test traffic only.
    const originalInject = app.inject.bind(app);
    let integrationRequestIp = 1;
    app.inject = ((options: any) => {
      const n = integrationRequestIp++;
      const remoteAddress = `10.${Math.floor((n - 1) / 65025) % 256}.${Math.floor(((n - 1) % 65025) / 255)}.${((n - 1) % 255) + 1}`;
      return originalInject({ ...options, remoteAddress });
    }) as typeof app.inject;
    await app.ready();

    // The owner provisioning function now follows the persisted administrator
    // default. Configure the disposable Registry's primary server and set an
    // explicit Dedicated policy before exercising the legacy owner lifecycle.
    const storageAdminHeaders = { authorization: `Bearer ${process.env.SUPERADMIN_API_TOKEN}` };
    const primaryStorageServer = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/servers',
      headers: storageAdminHeaders,
      payload: { server_id: 'primary', display_name: 'CI Primary PostgreSQL', provider: 'postgres' },
    });
    assert.equal(primaryStorageServer.statusCode, 200, primaryStorageServer.body);
    const dedicatedStorageDefault = await app.inject({
      method: 'PUT',
      url: '/api/admin/storage/default-policy',
      headers: storageAdminHeaders,
      payload: { default_mode: 'dedicated', default_server_id: 'primary', default_shared_target_id: null },
    });
    assert.equal(dedicatedStorageDefault.statusCode, 200, dedicatedStorageDefault.body);

    const dispatchEventConstraint = await pool.query(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'public.platform_communication_dispatch_queue'::regclass
          AND conname = 'platform_communication_dispatch_queue_event_type_check'`,
    );
    assert.equal(dispatchEventConstraint.rowCount, 1, 'central communication dispatch event constraint must exist');
    assert.match(dispatchEventConstraint.rows[0].definition, /waitlist_rejected/,
      'the registered platform migration must allow waitlist rejection events in the central queue');

    const seededHebrewLegal = await app.inject({ method: 'GET', url: '/api/auth/platform-legal?language=he' });
    assert.equal(seededHebrewLegal.statusCode, 200);
    assert.equal(seededHebrewLegal.json().available, true, 'the registry migration publishes the initial Hebrew legal set');
    assert.equal(seededHebrewLegal.json().version, '2026-12-02-sms-v1');
    assert.match(seededHebrewLegal.json().documents.privacy_policy.body, /Brevo/);

    const englishLegal = await app.inject({ method: 'GET', url: '/api/auth/platform-legal?language=en' });
    assert.equal(englishLegal.statusCode, 200);
    assert.equal(englishLegal.json().available, true, 'English visitors must receive the complete administrator-selected Hebrew fallback');
    assert.equal(englishLegal.json().language, 'he');
    assert.equal(englishLegal.json().requestedLanguage, 'en');

    const staleLegalRegistration = await app.inject({
      remoteAddress: '127.0.0.2',
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `stale-legal-version-${randomUUID()}@example.test`,
        phone: '0501234567',
        password: 'correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentLocale: 'he',
        consentVersion: 'stale-version',
      },
    });
    assert.equal(staleLegalRegistration.statusCode, 409);
    assert.equal(staleLegalRegistration.json().error, 'legal_documents_version_changed');

    const englishFallbackEmail = `english-fallback-${randomUUID()}@example.test`;
    const englishFallbackRegistration = await app.inject({
      remoteAddress: '127.0.0.3',
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: englishFallbackEmail,
        phone: '0501234568',
        password: 'correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentLocale: 'en',
        consentVersion: '2026-12-02-sms-v1',
        preferredLanguage: 'en',
      },
    });
    assert.equal(englishFallbackRegistration.statusCode, 202, 'English visitors can register after being shown the complete Hebrew fallback');
    assert.match(sentEmails[0].subject, /Verify your BTime email address/);
    assert.match(sentEmails[0].htmlContent, /lang="en" dir="ltr"/);
    const englishFallbackUser = await pool.query(
      'SELECT id FROM public.platform_users WHERE email = $1',
      [englishFallbackEmail],
    );
    assert.equal(englishFallbackUser.rowCount, 1);
    const englishFallbackConsents = await pool.query(
      "SELECT consent_locale, consent_version FROM public.platform_user_consents WHERE user_id = $1 AND consent_type IN ('terms_of_use', 'privacy_policy')",
      [englishFallbackUser.rows[0].id],
    );
    assert.equal(englishFallbackConsents.rowCount, 2);
    assert.ok(englishFallbackConsents.rows.every((row) => row.consent_locale === 'he' && row.consent_version === '2026-12-02-sms-v1'),
      'registration stores the actual Hebrew fallback language and version shown to the English visitor');
    const resentVerification = await app.inject({
      method: 'POST',
      url: '/api/auth/resend-verification',
      payload: { email: englishFallbackEmail },
    });
    assert.equal(resentVerification.statusCode, 202);
    assert.equal(sentEmails.length, 2);
    assert.match(sentEmails[1].subject, /Verify your BTime email address/);
    assert.match(sentEmails[1].htmlContent, /lang="en" dir="ltr"/);
    sentEmails.length = 0;

    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email,
        password: 'correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentVersion: '2026-12-02-sms-v1',
      },
    });
    assert.equal(registration.statusCode, 202);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].subject, /אימות/);
    assert.match(sentEmails[0].htmlContent, /lang="he" dir="rtl"/);

    const registrationRow = await pool.query(
      'SELECT id, email_verified_at FROM public.platform_users WHERE email = $1',
      [email],
    );
    assert.equal(registrationRow.rowCount, 1);
    assert.equal(registrationRow.rows[0].email_verified_at, null);
    const registrationPhone = await pool.query('SELECT phone FROM public.platform_users WHERE id = $1', [registrationRow.rows[0].id]);
    assert.equal(registrationPhone.rows[0].phone, null, 'owner registration must work without collecting a phone number');
    const userId = registrationRow.rows[0].id as string;

    const initialConsents = await pool.query(
      'SELECT consent_type, granted, consent_locale, consent_version FROM public.platform_user_consents WHERE user_id = $1',
      [userId],
    );
    assert.equal(initialConsents.rowCount, 4);
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'terms_of_use')?.granted, true);
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'privacy_policy')?.granted, true);
    assert.ok(initialConsents.rows.filter((row) => ['terms_of_use', 'privacy_policy'].includes(row.consent_type)).every((row) => row.consent_locale === 'he'), 'registration records the language of the Hebrew legal documents shown');
    assert.ok(initialConsents.rows.filter((row) => ['terms_of_use', 'privacy_policy'].includes(row.consent_type)).every((row) => row.consent_version === '2026-12-02-sms-v1'), 'registration records the exact legal document version');
    assert.ok(initialConsents.rows.filter((row) => ['marketing_email', 'marketing_sms'].includes(row.consent_type)).every((row) => row.consent_locale === null), 'marketing preferences are not legal document acknowledgements');
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'marketing_email')?.granted, false);
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'marketing_sms')?.granted, false);

    const verifyToken = extractToken(sentEmails[0].htmlContent, 'verify-email');
    const verification = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-email',
      payload: { token: verifyToken },
    });
    assert.equal(verification.statusCode, 200);
    sessionCookie = String(verification.headers['set-cookie']).split(';')[0];
    assert.match(sessionCookie, /^btime_session=/);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie } });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.email, email);
    const accountAccessBeforeBusiness = await app.inject({ method: 'GET', url: '/api/auth/account-access', headers: { cookie: sessionCookie } });
    assert.equal(accountAccessBeforeBusiness.statusCode, 200, 'a registered account without a business can access account setup');

    assert.equal(me.json().user.preferred_language, 'he', 'new accounts must default to Hebrew');
    const saveLanguage = await app.inject({
      method: 'PUT',
      url: '/api/auth/language',
      headers: { cookie: sessionCookie },
      payload: { language: 'ru' },
    });
    assert.equal(saveLanguage.statusCode, 200);
    assert.deepEqual(saveLanguage.json(), { language: 'ru' });
    const meAfterLanguage = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie } });
    assert.equal(meAfterLanguage.json().user.preferred_language, 'ru', 'account language preference must persist');

    const preferences = await app.inject({ method: 'GET', url: '/api/auth/consents', headers: { cookie: sessionCookie } });
    assert.equal(preferences.statusCode, 200);
    assert.deepEqual(preferences.json(), { marketingEmail: false, marketingSms: false });

    const updatePreferences = await app.inject({
      method: 'PUT',
      url: '/api/auth/consents',
      headers: { cookie: sessionCookie },
      payload: { marketingEmail: true, marketingSms: false },
    });
    assert.equal(updatePreferences.statusCode, 200);
    assert.deepEqual(updatePreferences.json(), { marketingEmail: true, marketingSms: false });

    const consentHistory = await pool.query(
      `SELECT consent_type, granted FROM public.platform_user_consents
        WHERE user_id = $1 AND consent_type IN ('marketing_email', 'marketing_sms')
        ORDER BY recorded_at ASC, id ASC`,
      [userId],
    );
    assert.equal(consentHistory.rowCount, 3);
    assert.equal(consentHistory.rows.filter((row) => row.consent_type === 'marketing_email').length, 2);
    assert.equal(consentHistory.rows.filter((row) => row.consent_type === 'marketing_sms').length, 1);

    const forgot = await app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      payload: { email },
    });
    assert.equal(forgot.statusCode, 202);
    assert.equal(sentEmails.length, 2, 'operational password-reset email must not require marketing consent');
    const resetToken = extractToken(sentEmails[1].htmlContent, 'reset-password');

    const reset = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: resetToken, password: 'new-correct-horse-battery' },
    });
    assert.equal(reset.statusCode, 200);

    const oldSession = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie } });
    assert.equal(oldSession.statusCode, 401, 'password reset must revoke previous sessions');

    const expiredSessionToken = `expired-${randomUUID()}`;
    const expiredSessionHash = createHash('sha256').update(expiredSessionToken).digest();
    const activeSessionToken = `active-${randomUUID()}`;
    const activeSessionHash = createHash('sha256').update(activeSessionToken).digest();
    await pool.query(
      `INSERT INTO public.platform_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() - interval '1 day'), ($1, $3, now() + interval '2 days')`,
      [userId, expiredSessionHash, activeSessionHash],
    );

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'new-correct-horse-battery' },
    });
    assert.equal(login.statusCode, 200);
    const setCookie = String(login.headers['set-cookie']);
    assert.match(setCookie, /Max-Age=259200/);
    const newCookie = setCookie.split(';')[0];
    sessionCookie = newCookie;
    const newSessionToken = decodeURIComponent(newCookie.slice('btime_session='.length));
    const newSessionHash = createHash('sha256').update(newSessionToken).digest();
    const sessionRows = await pool.query(
      `SELECT token_hash, expires_at FROM public.platform_sessions WHERE user_id = $1`,
      [userId],
    );
    assert.equal(sessionRows.rowCount, 2, 'login must remove expired sessions but preserve active sessions');
    assert.ok(sessionRows.rows.some((row) => Buffer.from(row.token_hash).equals(activeSessionHash)));
    assert.ok(!sessionRows.rows.some((row) => Buffer.from(row.token_hash).equals(expiredSessionHash)));
    const createdSession = sessionRows.rows.find((row) => Buffer.from(row.token_hash).equals(newSessionHash));
    assert.ok(createdSession, 'login must create a fresh session');
    const remainingMs = new Date(createdSession.expires_at).getTime() - Date.now();
    assert.ok(remainingMs > 2.99 * 24 * 60 * 60 * 1000 && remainingMs <= 3 * 24 * 60 * 60 * 1000 + 5000,
      'database session expiry must be three days from creation');

    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: newCookie } });
    assert.equal(logout.statusCode, 204);
    const afterLogout = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: newCookie } });
    assert.equal(afterLogout.statusCode, 401);
    const loggedOutRow = await pool.query('SELECT 1 FROM public.platform_sessions WHERE token_hash = $1', [newSessionHash]);
    assert.equal(loggedOutRow.rowCount, 0, 'logout must delete the session row immediately');
    const preservedSession = await pool.query('SELECT 1 FROM public.platform_sessions WHERE token_hash = $1', [activeSessionHash]);
    assert.equal(preservedSession.rowCount, 1, 'logout must not delete another active session');
    await pool.query('DELETE FROM public.platform_sessions WHERE token_hash = $1', [activeSessionHash]);
    const ownerManagementLogin = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { email, password: 'new-correct-horse-battery' },
    });
    assert.equal(ownerManagementLogin.statusCode, 200);
    sessionCookie = String(ownerManagementLogin.headers['set-cookie']).split(';')[0];

    // Exercise the real dedicated-database provisioning path against the disposable CI registry.
    const { provisionBusinessForOwner } = await import('../src/provisioning');
    const businessSlug = `integration-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    let provisioned: Awaited<ReturnType<typeof provisionBusinessForOwner>> | undefined;
    try {
      provisioned = await provisionBusinessForOwner(
        { id: userId, email, phone: '+972501234567' },
        { name: 'Integration Test Business', slug: businessSlug, storefront_language: 'en' },
      );
      assert.match(provisioned.database, /^biz_[a-f0-9]{24}$/);
      const ownerStorageAssignment = await pool.query(
        `SELECT a.storage_mode, t.server_id, t.database_name
           FROM app.tenant_storage_assignments a
           JOIN app.storage_targets t ON t.target_id = a.target_id
          WHERE a.tenant_id = $1`,
        [provisioned.id],
      );
      assert.equal(ownerStorageAssignment.rows[0]?.storage_mode, 'dedicated');
      assert.equal(ownerStorageAssignment.rows[0]?.server_id, 'primary');
      assert.equal(ownerStorageAssignment.rows[0]?.database_name, provisioned.database);
      assert.equal(provisioned.slug, businessSlug);
      const ownerAccountAccess = await app.inject({ method: 'GET', url: '/api/auth/account-access', headers: { cookie: sessionCookie } });
      assert.equal(ownerAccountAccess.statusCode, 200, 'self-registered business owners can access their account');
      assert.match(provisioned.management_url, /^http:\/\/localhost:3000\/manage\/[A-Za-z0-9_-]{43}$/);
      const permanentToken = new URL(provisioned.management_url).pathname.split('/').pop()!;
      const permanentTokenRow = await pool.query(
        'SELECT token_hash, encrypted_token, expires_at, label FROM public.access_tokens WHERE tenant_id = $1',
        [provisioned.id],
      );
      assert.equal(permanentTokenRow.rowCount, 1);
      assert.ok(permanentTokenRow.rows[0].encrypted_token);
      assert.equal(permanentTokenRow.rows[0].expires_at, null);
      assert.equal(permanentTokenRow.rows[0].label, 'permanent seller link');
      assert.ok(!String(permanentTokenRow.rows[0].encrypted_token).includes(permanentToken));

      const anonymousManagement = await app.inject({
        method: 'GET', url: `/api/manage/${permanentToken}/business`,
      });
      assert.equal(anonymousManagement.statusCode, 401, 'claimed businesses must require an owner session');

      const tenantDatabaseUrl = new URL(databaseUrl);
      tenantDatabaseUrl.pathname = `/${provisioned.database}`;
      const tenantDb = new pgModule.default.Client({ connectionString: tenantDatabaseUrl.toString() });
      await tenantDb.connect();
      try {
        const { assertTenantRlsSecurity } = await import('../src/tenantRlsPostflight');
        await assertTenantRlsSecurity(tenantDb, provisioned.database);
        const pushSettings = await tenantDb.query(
          'SELECT seller_enabled, customer_enabled FROM public.push_settings WHERE tenant_id = $1',
          [provisioned.id],
        );
        assert.equal(pushSettings.rowCount, 1, 'self-service provisioning must create Push settings after the tenant business row');
        assert.equal(pushSettings.rows[0].seller_enabled, true);
        assert.equal(pushSettings.rows[0].customer_enabled, true);
        const tenantBusinessConfig = await tenantDb.query(
          'SELECT config FROM public.businesses WHERE id = $1',
          [provisioned.id],
        );
        assert.equal(tenantBusinessConfig.rows[0].config.contact_options.products.crm_enabled, true);
        assert.equal(tenantBusinessConfig.rows[0].config.contact_options.services.calendar_enabled, true);
        assert.equal(tenantBusinessConfig.rows[0].config.storefront_language, 'en', 'new business storefront language must follow the selected owner language');
        const retentionClosedAt = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'retention_closed_at'",
        );
        assert.equal(retentionClosedAt.rowCount, 1, 'newly provisioned businesses must track lead closure timestamps');
        const retentionOpenedAt = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'retention_opened_at'",
        );
        assert.equal(retentionOpenedAt.rowCount, 1, 'newly provisioned businesses must track the current open retention period');
        const oldDeadlineColumn = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'retention_expires_at'",
        );
        assert.equal(oldDeadlineColumn.rowCount, 0, 'legacy hard-coded retention deadline must be removed');

        const appointmentPhoneConstraint = await tenantDb.query(
          "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.appointments'::regclass AND conname = 'appointments_customer_phone_storage_present'",
        );
        assert.ok(appointmentPhoneConstraint.rows[0].definition.includes('customer_phone IS NULL') && appointmentPhoneConstraint.rows[0].definition.includes('customer_phone_encrypted IS NULL') && appointmentPhoneConstraint.rows[0].definition.includes(' OR '));
        const noPhoneStart = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
        const noPhoneAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, start_at, end_at, source, status)
           VALUES ($1, 'Legacy API booking without phone', NULL, NULL, $2, $3, 'manual', 'reserved')
           RETURNING id, customer_phone, customer_phone_encrypted`,
          [provisioned.id, noPhoneStart, new Date(noPhoneStart.getTime() + 30 * 60 * 1000)],
        );
        assert.equal(noPhoneAppointment.rowCount, 1, 'legacy/direct API bookings may be stored without a phone');
        assert.equal(noPhoneAppointment.rows[0].customer_phone, null);
        assert.equal(noPhoneAppointment.rows[0].customer_phone_encrypted, null);
        const communicationLedger = await tenantDb.query(
          "SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c WHERE c.oid = 'public.communication_outbox'::regclass",
        );
        assert.equal(communicationLedger.rowCount, 1, 'freshly provisioned tenants must receive the shared communication ledger');
        assert.equal(communicationLedger.rows[0].relrowsecurity, true);
        assert.equal(communicationLedger.rows[0].relforcerowsecurity, true, 'communication history must retain forced tenant RLS');
        const providerAccountingColumns = await tenantDb.query(
          `SELECT table_name, column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (table_name, column_name) IN (
                ('communication_outbox', 'provider_run_id'),
                ('communication_outbox', 'provider_refunded_units'),
                ('communication_quota_counters', 'provider_units_refunded'),
                ('communication_monthly_summaries', 'provider_units_refunded'),
                ('communication_provider_event_ledger', 'provider_refunded_units'),
                ('communication_outbox', 'appointment_start_at_snapshot'),
                ('communication_outbox', 'appointment_updated_at_snapshot'),
                ('communication_outbox', 'dispatch_not_before'),
                ('customer_communication_preferences', 'reminder_lead_minutes')
              )`,
        );
        assert.equal(providerAccountingColumns.rowCount, 9,
          'newly provisioned tenants must receive provider accounting and appointment version snapshot migrations');
        const tenantMigrationLedger = await tenantDb.query(
          `SELECT version FROM public.tenant_schema_migrations
            WHERE version IN ('tenant-053-provider-run-id.sql', 'tenant-054-provider-refund-accounting.sql', 'tenant-055-disable-whatsapp-business-settings.sql', 'tenant-056-provider-event-monthly-periods.sql', 'tenant-057-communication-appointment-start-snapshot.sql', 'tenant-058-communication-appointment-updated-at-snapshot.sql', 'tenant-059-customer-reviews.sql', 'tenant-060-business-activity-analytics.sql', 'tenant-061-crm-calendar-independent.sql', 'tenant-062-service-whatsapp-crm-mode.sql', 'tenant-063-appointment-customer-name-pii.sql', 'tenant-064-appointment-reminder-lead.sql', 'tenant-065-communication-outbox-scheduled-dispatch.sql', 'tenant-066-appointment-buffer-snapshot.sql', 'tenant-067-appointment-overlap-tenant-scope.sql')`,
        );
        assert.equal(tenantMigrationLedger.rowCount, 15,
          'new tenant provisioning must record communication snapshots, reviews, analytics, CRM/calendar separation, service contact modes, appointment PII, buffer snapshots and tenant-aware overlap');
        const serviceContactDefaults = await tenantDb.query(
          "SELECT config #>> '{contact_options,services,whatsapp_enabled}' AS whatsapp_enabled, config #>> '{contact_options,services,crm_enabled}' AS crm_enabled FROM public.businesses WHERE id = $1",
          [provisioned.id],
        );
        assert.equal(serviceContactDefaults.rows[0]?.whatsapp_enabled, 'false', 'new businesses start with service WhatsApp disabled');
        assert.equal(serviceContactDefaults.rows[0]?.crm_enabled, 'false', 'new businesses must not enable service CRM without WhatsApp');
        // Exercise the real public HTTP routes, not only the visibility helper:
        // enabled reviews can be submitted/reported, and disabling reviews blocks both.
        await tenantDb.query(
          "UPDATE public.businesses SET config = COALESCE(config, '{}'::jsonb) || '{\"reviews\":{\"enabled\":true}}'::jsonb WHERE id = $1",
          [provisioned.id],
        );
        const enabledReview = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews`,
          payload: { rating: 5, display_name: 'Review integration', body: 'Works while enabled' },
        });
        assert.equal(enabledReview.statusCode, 201, enabledReview.body);
        const reviewId = enabledReview.json().review.id as string;
        const enabledReviewReport = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews/${reviewId}/report`,
          payload: { reason: 'other', details: 'Integration test report' },
        });
        assert.equal(enabledReviewReport.statusCode, 201, enabledReviewReport.body);

        await tenantDb.query(
          "UPDATE public.businesses SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{reviews}', '{\"enabled\":false}'::jsonb, true) WHERE id = $1",
          [provisioned.id],
        );
        const disabledReviewSubmission = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews`,
          payload: { rating: 4, body: 'Must be rejected while disabled' },
        });
        assert.equal(disabledReviewSubmission.statusCode, 403, disabledReviewSubmission.body);
        assert.equal(disabledReviewSubmission.json().error, 'reviews_disabled');
        const disabledReviewReport = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews/${reviewId}/report`,
          payload: { reason: 'spam' },
        });
        assert.equal(disabledReviewReport.statusCode, 403, disabledReviewReport.body);
        assert.equal(disabledReviewReport.json().error, 'reviews_disabled');

        // Deleting a CRM inquiry must not delete a future calendar appointment.
        // It only removes the CRM link; the appointment remains reserved and visible in the calendar.
        const crmDeleteLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'approved') RETURNING id",
          [provisioned.id],
        );
        const futureCalendarStart = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
        const crmDeleteAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'CRM deletion must preserve calendar booking', NULL, NULL, $3, $4, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, crmDeleteLead.rows[0].id, futureCalendarStart,
            new Date(futureCalendarStart.getTime() + 30 * 60 * 1000)],
        );
        const crmLeadDeletion = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/leads/${crmDeleteLead.rows[0].id}`,
          headers: { cookie: sessionCookie },
        });
        assert.equal(crmLeadDeletion.statusCode, 204, crmLeadDeletion.body);
        const preservedCalendarAppointment = await tenantDb.query(
          'SELECT status, lead_id, start_at FROM public.appointments WHERE id = $1',
          [crmDeleteAppointment.rows[0].id],
        );
        assert.equal(preservedCalendarAppointment.rowCount, 1,
          'CRM lead deletion must not remove the linked calendar appointment');
        assert.equal(preservedCalendarAppointment.rows[0].status, 'reserved',
          'future calendar appointment must remain reserved after CRM lead deletion');
        assert.equal(preservedCalendarAppointment.rows[0].lead_id, null,
          'the deleted CRM lead must be unlinked without deleting the appointment');
        assert.equal(new Date(preservedCalendarAppointment.rows[0].start_at).getTime(), futureCalendarStart.getTime(),
          'the original future appointment time must remain unchanged');
        const genericPreferences = await tenantDb.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity,
                  count(p.event_type)::int AS preference_count,
                  bool_and(p.channel = 'sms' AND p.enabled) AS default_sms_selected
             FROM pg_class c
             JOIN public.customer_communication_preferences p ON p.tenant_id = $1
            WHERE c.oid = 'public.customer_communication_preferences'::regclass
            GROUP BY c.relrowsecurity, c.relforcerowsecurity`,
          [provisioned.id],
        );
        assert.equal(genericPreferences.rowCount, 1, 'new tenants must receive channel-neutral communication preferences');
        assert.equal(genericPreferences.rows[0].relrowsecurity, true);
        assert.equal(genericPreferences.rows[0].relforcerowsecurity, true,
          'channel-neutral communication preferences must retain forced tenant RLS');
        assert.equal(genericPreferences.rows[0].preference_count, 5,
          'all supported appointment and waitlist events must receive one channel selection');
        assert.equal(genericPreferences.rows[0].default_sms_selected, true,
          'existing seller behavior must migrate to SMS without changing defaults');
        // This lifecycle suite exercises confirmations/updates independently;
        // keep the default-on reminder preference off here to avoid background
        // scheduled messages racing the disposable tenant database teardown.
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisioned.id],
        );
        const legacySmsSettingsTable = await tenantDb.query(
          "SELECT to_regclass('public.customer_sms_settings') AS legacy_table",
        );
        assert.equal(legacySmsSettingsTable.rows[0].legacy_table, null,
          'the old SMS-only settings table must be dropped after preference migration');

        const businessUpdateEvent = await tenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit, status, quota_units)
           VALUES ($1, 'appointment_updated_by_business', 'sms', 'he', 'seller changed appointment', 'GSM-7', 1, true, 'expired', 1)
           RETURNING event_type`,
          [provisioned.id],
        );
        assert.equal(businessUpdateEvent.rows[0].event_type, 'appointment_updated_by_business',
          'the outbox event constraint must allow seller-initiated appointment updates');

        await tenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit,
              status, quota_units, idempotency_key)
           VALUES ($1, 'appointment_confirmation', 'sms', 'he', 'idempotency integration message',
                   'GSM-7', 1, true, 'pending_dispatch', 1, 'ci-communication-event-key')`,
          [provisioned.id],
        );
        await assert.rejects(
          tenantDb.query(
            `INSERT INTO public.communication_outbox
               (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit,
                status, quota_units, idempotency_key)
             VALUES ($1, 'appointment_confirmation', 'sms', 'he', 'duplicate integration message',
                     'GSM-7', 1, true, 'pending_dispatch', 1, 'ci-communication-event-key')`,
            [provisioned.id],
          ),
          (error: { code?: string }) => error.code === '23505',
          'a repeated event idempotency key must be rejected by PostgreSQL',
        );
        await assert.rejects(
          tenantDb.query(
            `INSERT INTO public.communication_outbox
               (tenant_id, event_type, channel, language, message_text, status, quota_units, idempotency_key)
             VALUES ($1, 'appointment_confirmation', 'whatsapp', 'he', 'cross-channel duplicate',
                     'pending_dispatch', 1, 'ci-communication-event-key')`,
            [provisioned.id],
          ),
          (error: { code?: string }) => error.code === '23505',
          'the same business event must not be queued through a second channel',
        );

        const quotaSecurity = await tenantDb.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity
             FROM pg_class c
            WHERE c.oid = 'public.communication_quota_counters'::regclass`,
        );
        assert.equal(quotaSecurity.rowCount, 1);
        assert.equal(quotaSecurity.rows[0].relrowsecurity, true);
        assert.equal(quotaSecurity.rows[0].relforcerowsecurity, true,
          'BTime quota counters must retain forced tenant RLS');

        const provisionedTenantId = provisioned.id;
        const quotaPool = new Pool({ connectionString: tenantDatabaseUrl.toString(), max: 2 });
        try {
          const reserveOneUnit = async () => {
            const client = await quotaPool.connect();
            try {
              await client.query('BEGIN');
              await client.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
              const reserved = await client.query(
                `INSERT INTO public.communication_quota_counters
                   (tenant_id, channel, period_start, provider_quota_units_reserved)
                 VALUES (app.current_tenant_id(), 'sms', date_trunc('month', now() AT TIME ZONE 'UTC')::date, 1)
                 ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
                   SET provider_quota_units_reserved = communication_quota_counters.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved,
                       updated_at = now()
                 WHERE communication_quota_counters.provider_quota_units_reserved
                     + communication_quota_counters.provider_quota_units_used
                     + EXCLUDED.provider_quota_units_reserved <= 1
                 RETURNING provider_quota_units_reserved`,
              );
              await client.query('COMMIT');
              return reserved.rowCount;
            } catch (error) {
              await client.query('ROLLBACK').catch(() => {});
              throw error;
            } finally {
              client.release();
            }
          };
          const reservations = await Promise.all([reserveOneUnit(), reserveOneUnit()]);
          assert.deepEqual(reservations.sort(), [0, 1],
            'two concurrent reservations for the final unit must never exceed the monthly quota');
          const used = await tenantDb.query(
            `SELECT provider_quota_units_reserved FROM public.communication_quota_counters
              WHERE tenant_id = $1 AND channel = 'sms'
                AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
            [provisionedTenantId],
          );
          assert.equal(Number(used.rows[0]?.provider_quota_units_reserved ?? 0), 1);
        } finally {
          await quotaPool.end();
          await tenantDb.query('DELETE FROM public.communication_quota_counters WHERE tenant_id = $1', [provisionedTenantId]);
        }

        // Exercise the full provider-free preparation path: platform entitlement,
        // atomic tenant quota, tenant outbox, central relay and preparation worker.
        await tenantDb.query("DELETE FROM public.communication_outbox WHERE idempotency_key = 'ci-communication-event-key'");
        const plan = await pool.query(
          `SELECT COALESCE(plan_code, 'standard') AS plan_code
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisionedTenantId],
        );
        const planCode = plan.rows[0]?.plan_code ?? 'standard';
        const originalPlanLimit = await pool.query(
          `SELECT enabled, monthly_limit FROM public.platform_communication_plan_limits
            WHERE plan_code = $1 AND channel = 'sms'`,
          [planCode],
        );
        const originalEntitlement = await pool.query(
          `SELECT enabled FROM public.platform_channel_entitlements
            WHERE tenant_id = $1 AND channel = 'sms'`,
          [provisionedTenantId],
        );
        const originalSubscription = await pool.query(
          `SELECT status, trial_ends_at, current_period_ends_at
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisionedTenantId],
        );
        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = true, monthly_limit = 1000, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [planCode],
        );
        await pool.query(
          `UPDATE public.platform_channel_entitlements
              SET enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND channel = 'sms'`,
          [provisionedTenantId],
        );
        await pool.query(
          `UPDATE public.platform_subscriptions
              SET status = 'active', current_period_ends_at = now() + interval '30 days'
            WHERE tenant_id = $1`,
          [provisionedTenantId],
        );

        // Exercise reminder creation, idempotency, rescheduling and cancellation
        // directly, without waking the background Relay in this disposable test.
        const { withTenant } = await import('../src/db');
        const { scheduleAppointmentReminder } = await import('../src/appointmentReminderScheduling');
        const { supersedePendingAppointmentCommunicationsBestEffort } = await import('../src/communicationOutbox');
        const { encryptCustomerPii: encryptReminderCustomerPii } = await import('../src/customerPiiCrypto');
        const reminderStart = new Date(Date.now() + 4 * 60 * 60 * 1000);
        const reminderAppointmentId = await withTenant(provisioned!.id, async (db) => {
          await db.query(
            "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, noPhoneAppointment.rows[0].id), false,
            'appointments without a phone number must not receive reminders');
          const nearStart = new Date(Date.now() + 60 * 60 * 1000);
          const nearAppointment = await db.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Near-window reminder integration', NULL, $2, 'en', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisioned!.id, encryptReminderCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234568'),
             nearStart, new Date(nearStart.getTime() + 30 * 60 * 1000)],
          );
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, nearAppointment.rows[0].id), false,
            'an initial booking inside the lead window must not receive an immediate second message');
          await db.query('DELETE FROM public.appointments WHERE id = $1', [nearAppointment.rows[0].id]);
          const inserted = await db.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Reminder integration', NULL, $2, 'ru', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisioned!.id, encryptReminderCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
             reminderStart, new Date(reminderStart.getTime() + 30 * 60 * 1000)],
          );
          const appointmentId = inserted.rows[0].id as string;
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, appointmentId), true);
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, appointmentId), false,
            'retries for the same appointment start must not create duplicate reminder Outbox rows');
          const firstReminder = await db.query(
            `SELECT event_type, language, idempotency_key, dispatch_not_before, status
               FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'`,
            [appointmentId],
          );
          assert.equal(firstReminder.rowCount, 1);
          assert.equal(firstReminder.rows[0].language, 'ru', 'reminder language must follow the stored customer language');
          assert.equal(firstReminder.rows[0].status, 'pending_dispatch');
          assert.equal(new Date(firstReminder.rows[0].dispatch_not_before).getTime(),
            reminderStart.getTime() - 120 * 60 * 1000, 'NULL lead preference must use the two-hour default');

          await db.query("UPDATE public.appointments SET service_name = 'Reminder integration updated' WHERE id = $1", [appointmentId]);
          const preserved = await supersedePendingAppointmentCommunicationsBestEffort(db, appointmentId, {
            preserveReminderForSameStart: true,
          });
          assert.deepEqual(preserved, [], 'service-only edits must preserve the reminder when start_at is unchanged');
          const unchangedReminder = await db.query(
            "SELECT status FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'",
            [appointmentId],
          );
          assert.equal(unchangedReminder.rows[0].status, 'pending_dispatch');

          await supersedePendingAppointmentCommunicationsBestEffort(db, appointmentId);
          const newStart = new Date(reminderStart.getTime() + 60 * 60 * 1000);
          await db.query('UPDATE public.appointments SET start_at = $1, end_at = $2 WHERE id = $3',
            [newStart, new Date(newStart.getTime() + 30 * 60 * 1000), appointmentId]);
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, appointmentId, { allowDueNow: true }), true);
          const remindersAfterReschedule = await db.query(
            `SELECT status, idempotency_key, dispatch_not_before
               FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'
              ORDER BY dispatch_not_before`,
            [appointmentId],
          );
          assert.equal(remindersAfterReschedule.rowCount, 2);
          assert.equal(remindersAfterReschedule.rows[0].status, 'cancelled');
          assert.equal(remindersAfterReschedule.rows[1].status, 'pending_dispatch');
          assert.notEqual(remindersAfterReschedule.rows[0].idempotency_key, remindersAfterReschedule.rows[1].idempotency_key,
            'a changed appointment start must receive a new reminder identity');

          await supersedePendingAppointmentCommunicationsBestEffort(db, appointmentId);
          const cancelledReminder = await db.query(
            "SELECT status FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder' AND status = 'pending_dispatch'",
            [appointmentId],
          );
          assert.equal(cancelledReminder.rowCount, 0, 'cancelling an appointment must cancel its unsent reminder');
          await db.query('DELETE FROM public.communication_outbox WHERE appointment_id = $1', [appointmentId]);
          await db.query('DELETE FROM public.appointments WHERE id = $1', [appointmentId]);
          await db.query(
            "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          return appointmentId;
        });
        assert.ok(reminderAppointmentId);

        const { writeAuthorizedCommunicationBestEffort } = await import('../src/communicationOutbox');
        const { scheduleAppointmentReminder: scheduleWorkerReminder } = await import('../src/appointmentReminderScheduling');
        const { encryptCustomerPii: encryptReminderWorkerPhone } = await import('../src/customerPiiCrypto');
        const { cancelCommunicationDispatchJobsBestEffort, expireStaleProviderReadyMessages, relayTenantCommunicationOutbox, runCommunicationWorker } = await import('../src/communicationQueue');
        const providerReadyEventKey = 'integration-provider-ready-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedCommunication = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: providerReadyEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'תור בדיקת סימולציה',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedCommunication, true, 'authorized communication must persist an Outbox intent without reserving quota');

          await tenantDb.query(
            "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          const reminderWorkerStart = new Date(Date.now() + 119 * 60 * 1000);
          const reminderWorkerAppointment = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Reminder worker integration', NULL, $2, 'ru', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisionedTenantId, encryptReminderWorkerPhone(provisionedTenantId, 'appointments', 'customer_phone', '+972501234569'),
             reminderWorkerStart, new Date(reminderWorkerStart.getTime() + 30 * 60 * 1000)],
          );
          reminderWorkerAppointmentId = reminderWorkerAppointment.rows[0].id as string;
          assert.equal(await scheduleWorkerReminder(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            reminderWorkerAppointmentId,
            { allowDueNow: true },
          ), true, 'a rescheduled reminder inside the grace window must enter the shared Outbox');

          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        const providerReadyOutbox = await tenantDb.query(
          `SELECT id, status, provider_status, provider_quota_units_reserved,
                  provider_quota_units_consumed, provider_billed_units
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerReadyEventKey],
        );
        assert.equal(providerReadyOutbox.rowCount, 1);
        assert.equal(providerReadyOutbox.rows[0].status, 'pending_dispatch');
        assert.equal(providerReadyOutbox.rows[0].provider_status, null);
        assert.equal(Number(providerReadyOutbox.rows[0].provider_quota_units_reserved), 0,
          'Outbox creation must not reserve business quota before the central Worker runs');
        assert.equal(Number(providerReadyOutbox.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(providerReadyOutbox.rows[0].provider_billed_units), 0);

        const { recordCommunicationProviderResponse } = await import('../src/communicationOutbox');
        const prematureProviderResponse = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'accepted',
          responseAt: new Date(),
          source: 'api_response',
          eventId: 'integration-premature-provider-event-' + randomUUID(),
        });
        assert.equal(prematureProviderResponse, false,
          'provider response must not be accepted before internal processing succeeds');

        // The central Worker requires a centrally configured admin inventory route; Relay only creates the reference.
        await pool.query(
          `INSERT INTO public.platform_communication_providers
             (provider_code, display_name, adapter_key, supported_channels, enabled)
           VALUES ($1, 'Integration Test Provider', 'integration_test', ARRAY['sms']::text[], true)
           ON CONFLICT (provider_code) DO UPDATE SET enabled = true`,
          [inventoryProviderCode],
        );
        const inventoryAccount = await pool.query(
          `INSERT INTO public.platform_communication_provider_accounts
             (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
           VALUES ($1, 'sms', 'Integration Test SMS account', $2, true, 'btime_sms_segments')
           RETURNING id`,
          [inventoryProviderCode, 'test-' + randomUUID()],
        );
        inventoryAccountId = inventoryAccount.rows[0].id as string;
        await pool.query(
          `INSERT INTO public.platform_communication_provider_channel_routes (channel, account_id, enabled)
           VALUES ('sms', $1, true)
           ON CONFLICT (channel) DO UPDATE SET account_id = EXCLUDED.account_id, enabled = true`,
          [inventoryAccountId],
        );
        await pool.query(
          `INSERT INTO public.platform_communication_provider_inventory_events
             (account_id, event_type, idempotency_key, units, available_delta, purchased_delta, reason)
           VALUES ($1, 'opening_balance', 'platform-auth-inventory-opening', 100, 100, 100,
                   'Integration test opening stock')`,
          [inventoryAccountId],
        );

        const relayed = await relayTenantCommunicationOutbox(provisionedTenantId);
        assert.equal(relayed, 2, 'confirmation and reminder Outbox events must be relayed to the same central queue');
        const workerResult = await runCommunicationWorker();
        assert.equal(workerResult.readyForProvider, 1, 'the shared Worker must prepare the first tenant-head message without sending');
        const reminderWorkerResult = await runCommunicationWorker();
        assert.equal(reminderWorkerResult.readyForProvider, 1,
          'the same Worker must process the reminder on the next tenant FIFO turn without a provider');
        const providerReadyMessage = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved,
                  provider_quota_units_consumed, provider_billed_units
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerReadyEventKey],
        );
        assert.equal(providerReadyMessage.rows[0].status, 'ready_for_provider');
        
        assert.equal(providerReadyMessage.rows[0].provider_status, null,
          'internal preparation success must not be mistaken for provider acceptance');
        assert.equal(Number(providerReadyMessage.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(providerReadyMessage.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(providerReadyMessage.rows[0].provider_billed_units), 0);
        const reminderWorkerOutbox = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved,
                  provider_quota_units_consumed, provider_billed_units, dispatch_not_before
             FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'`,
          [reminderWorkerAppointmentId],
        );
        assert.equal(reminderWorkerOutbox.rowCount, 1);
        assert.equal(reminderWorkerOutbox.rows[0].status, 'ready_for_provider',
          'appointment reminders must reach the same provider-ready stage as confirmations');

        // Inject a Registry failure after the Tenant Outbox is reopened by the
        // Super Admin retry route. The five-minute central lease must preserve
        // a recoverable state; after lease expiry the ordinary Worker must
        // inspect the Tenant Outbox and finish preparation without a duplicate.
        const manualRetryEventKey = 'integration-manual-retry-saga-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedRetryIntent = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: manualRetryEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת התאוששות של ניסיון חוזר',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedRetryIntent, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const manualRetryIntent = await tenantDb.query(
          'SELECT id FROM public.communication_outbox WHERE idempotency_key = $1',
          [manualRetryEventKey],
        );
        assert.equal(manualRetryIntent.rowCount, 1);
        const manualRetryCommunicationId = manualRetryIntent.rows[0].id as string;
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.communication_outbox
                SET status = 'failed', failed_at = now(), last_error_code = 'integration_manual_retry_seed',
                    provider_quota_units_reserved = 0, provider_units_reserved = 0
              WHERE id = $1`,
            [manualRetryCommunicationId],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET status = 'failed', attempt_count = 4, last_error_code = 'integration_manual_retry_seed',
                  locked_until = NULL, locked_by = NULL, provider_status = NULL,
                  provider_run_id = NULL, provider_account_id = $3, provider_inventory_reserved_units = 0,
                  provider_inventory_reservation_key = 'stale-manual-retry-single'
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, manualRetryCommunicationId, inventoryAccountId],
        );
        const manualRetryFailureSuffix = randomUUID().replace(/-/g, '').slice(0, 16);
        const manualRetryFailureFunction = 'fail_manual_retry_finalize_' + manualRetryFailureSuffix;
        const manualRetryFailureTrigger = 'fail_manual_retry_finalize_trigger_' + manualRetryFailureSuffix;
        await pool.query(`
          CREATE FUNCTION public.${manualRetryFailureFunction}()
          RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF OLD.locked_by LIKE 'manual-retry:%' AND NEW.status = 'pending' THEN
              RAISE EXCEPTION 'forced_manual_retry_finalize_failure';
            END IF;
            RETURN NEW;
          END;
          $$`);
        await pool.query(`
          CREATE TRIGGER ${manualRetryFailureTrigger}
          BEFORE UPDATE ON public.platform_communication_dispatch_queue
          FOR EACH ROW EXECUTE FUNCTION public.${manualRetryFailureFunction}()`);
        let batchRetryCommunicationId = '';
        try {
          const manualRetryResponse = await app.inject({
            method: 'POST',
            url: `/api/admin/communication-queue/${provisionedTenantId}/${manualRetryCommunicationId}/retry`,
            headers: storageAdminHeaders,
          });
          assert.equal(manualRetryResponse.statusCode, 500,
            'the injected Registry finalization failure must be visible, not reported as a successful retry');
          const outboxAfterInterruptedRetry = await tenantDb.query(
            'SELECT status FROM public.communication_outbox WHERE id = $1',
            [manualRetryCommunicationId],
          );
          assert.equal(outboxAfterInterruptedRetry.rows[0]?.status, 'pending_dispatch',
            'the Tenant intent may be reopened before the central finalization failure');
          const queueAfterInterruptedRetry = await pool.query(
            `SELECT status, attempt_count, locked_by, locked_until, provider_account_id, provider_inventory_reservation_key
               FROM public.platform_communication_dispatch_queue
              WHERE tenant_id = $1 AND communication_id = $2`,
            [provisionedTenantId, manualRetryCommunicationId],
          );
          assert.equal(queueAfterInterruptedRetry.rows[0]?.status, 'processing',
            'the durable manual retry lease must remain as the recovery marker');
          assert.equal(queueAfterInterruptedRetry.rows[0]?.attempt_count, 0,
            'the retry budget must reset before lease recovery so a prior failed attempt limit cannot strand the reopened intent');
          assert.equal(queueAfterInterruptedRetry.rows[0]?.provider_account_id, null,
            'the manual retry lease must clear the previous provider account before recovery');
          assert.equal(queueAfterInterruptedRetry.rows[0]?.provider_inventory_reservation_key, null);
          assert.match(queueAfterInterruptedRetry.rows[0]?.locked_by, /^manual-retry:/);

          // Exercise the batch transient-retry route under the same injected
          // central finalization failure. It must retain an independent lease
          // for this message and report it as deferred rather than claiming
          // that it was requeued.
          const manualRetryBatchEventKey = 'integration-manual-retry-batch-saga-' + randomUUID();
          await tenantDb.query('BEGIN');
          try {
            await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
            const savedBatchRetryIntent = await writeAuthorizedCommunicationBestEffort(
              tenantDb as unknown as import('pg').PoolClient,
              provisionedTenantId,
              {
                channel: 'sms',
                appointmentId: noPhoneAppointment.rows[0].id,
                eventType: 'appointment_confirmation',
                idempotencyKey: manualRetryBatchEventKey,
                language: 'he',
                recipientPhone: '+972501234567',
                messageText: 'בדיקת התאוששות של ניסיון חוזר מרוכז',
                smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
              },
            );
            assert.equal(savedBatchRetryIntent, true);
            await tenantDb.query('COMMIT');
          } catch (error) {
            await tenantDb.query('ROLLBACK').catch(() => {});
            throw error;
          }
          assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
          const batchRetryIntent = await tenantDb.query(
            'SELECT id FROM public.communication_outbox WHERE idempotency_key = $1',
            [manualRetryBatchEventKey],
          );
          assert.equal(batchRetryIntent.rowCount, 1);
          batchRetryCommunicationId = batchRetryIntent.rows[0].id as string;
          await tenantDb.query('BEGIN');
          try {
            await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
            await tenantDb.query(
              `UPDATE public.communication_outbox
                  SET status = 'failed', failed_at = now(), last_error_code = 'tenant_database_unavailable',
                      provider_quota_units_reserved = 0, provider_units_reserved = 0
                WHERE id = $1`,
              [batchRetryCommunicationId],
            );
            await tenantDb.query('COMMIT');
          } catch (error) {
            await tenantDb.query('ROLLBACK').catch(() => {});
            throw error;
          }
          await pool.query(
            `UPDATE public.platform_communication_dispatch_queue
                SET status = 'failed', attempt_count = 4, last_error_code = 'tenant_database_unavailable',
                    locked_until = NULL, locked_by = NULL, provider_status = NULL,
                    provider_run_id = NULL, provider_account_id = $3, provider_inventory_reserved_units = 0,
                    provider_inventory_reservation_key = 'stale-manual-retry-batch'
              WHERE tenant_id = $1 AND communication_id = $2`,
            [provisionedTenantId, batchRetryCommunicationId, inventoryAccountId],
          );
          const batchRetryResponse = await app.inject({
            method: 'POST',
            url: `/api/admin/businesses/${provisionedTenantId}/communication-queue/retry`,
            headers: storageAdminHeaders,
          });
          assert.equal(batchRetryResponse.statusCode, 200, batchRetryResponse.body);
          assert.ok(batchRetryResponse.json().deferred_count >= 1,
            'batch retry must report the message as deferred when Registry finalization fails');
          const batchQueueAfterInterruptedRetry = await pool.query(
            `SELECT status, attempt_count, locked_by, provider_account_id, provider_inventory_reservation_key
               FROM public.platform_communication_dispatch_queue
              WHERE tenant_id = $1 AND communication_id = $2`,
            [provisionedTenantId, batchRetryCommunicationId],
          );
          assert.equal(batchQueueAfterInterruptedRetry.rows[0]?.status, 'processing');
          assert.equal(batchQueueAfterInterruptedRetry.rows[0]?.attempt_count, 0,
            'batch retry must reset the Worker attempt budget before lease recovery');
          assert.equal(batchQueueAfterInterruptedRetry.rows[0]?.provider_account_id, null);
          assert.equal(batchQueueAfterInterruptedRetry.rows[0]?.provider_inventory_reservation_key, null);
          assert.match(batchQueueAfterInterruptedRetry.rows[0]?.locked_by, /^manual-retry:/);
          const batchOutboxAfterInterruptedRetry = await tenantDb.query(
            'SELECT status FROM public.communication_outbox WHERE id = $1',
            [batchRetryCommunicationId],
          );
          assert.equal(batchOutboxAfterInterruptedRetry.rows[0]?.status, 'pending_dispatch');

        } finally {
          await pool.query(`DROP TRIGGER IF EXISTS ${manualRetryFailureTrigger} ON public.platform_communication_dispatch_queue`).catch(() => {});
          await pool.query(`DROP FUNCTION IF EXISTS public.${manualRetryFailureFunction}()`).catch(() => {});
        }
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET locked_until = now() - interval '1 second'
            WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[]) AND status = 'processing'`,
          [provisionedTenantId, [manualRetryCommunicationId, batchRetryCommunicationId]],
        );
        for (let recoveryAttempt = 0; recoveryAttempt < 20; recoveryAttempt++) {
          await runCommunicationWorker({ skipProviderDispatch: true });
          const recoveredRows = await tenantDb.query(
            'SELECT id, status, provider_status FROM public.communication_outbox WHERE id = ANY($1::uuid[])',
            [[manualRetryCommunicationId, batchRetryCommunicationId]],
          );
          if (recoveredRows.rowCount === 2 && recoveredRows.rows.every((row: any) => row.status === 'ready_for_provider')) break;
        }
        const recoveredRetryOutboxes = await tenantDb.query(
          'SELECT id, status, provider_status FROM public.communication_outbox WHERE id = ANY($1::uuid[])',
          [[manualRetryCommunicationId, batchRetryCommunicationId]],
        );
        assert.equal(recoveredRetryOutboxes.rowCount, 2);
        for (const row of recoveredRetryOutboxes.rows) {
          assert.equal(row.status, 'ready_for_provider',
            'the ordinary Worker must recover each reopened intent after the manual lease expires');
          assert.equal(row.provider_status, null,
            'recovery tests must not call a provider or claim delivery');
        }
        const recoveredRetryQueues = await pool.query(
          `SELECT communication_id, status, locked_by
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])`,
          [provisionedTenantId, [manualRetryCommunicationId, batchRetryCommunicationId]],
        );
        assert.equal(recoveredRetryQueues.rowCount, 2);
        for (const row of recoveredRetryQueues.rows) {
          assert.equal(row.status, 'completed');
          assert.equal(row.locked_by, null);
        }

        assert.equal(reminderWorkerOutbox.rows[0].provider_status, null,
          'without an active provider the reminder must not be marked accepted or sent');
        assert.equal(Number(reminderWorkerOutbox.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(reminderWorkerOutbox.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(reminderWorkerOutbox.rows[0].provider_billed_units), 0);

        await tenantDb.query('BEGIN');
        let reminderSupersededIds: string[] = [];
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          reminderSupersededIds = await supersedePendingAppointmentCommunicationsBestEffort(
            tenantDb as unknown as import('pg').PoolClient, reminderWorkerAppointmentId,
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await cancelCommunicationDispatchJobsBestEffort(provisionedTenantId, reminderSupersededIds);
        await pool.query(
          "DELETE FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])",
          [provisionedTenantId, reminderSupersededIds],
        );
        await tenantDb.query(
          "DELETE FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'",
          [reminderWorkerAppointmentId],
        );
        await tenantDb.query('DELETE FROM public.appointments WHERE id = $1', [reminderWorkerAppointmentId]);
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisionedTenantId],
        );

        // Verify the same reminder stops at the existing no-provider block,
        // without consuming quota or pretending a provider accepted the message.
        await pool.query(
          "UPDATE public.platform_communication_provider_channel_routes SET enabled = false WHERE channel = 'sms'",
        );
        const noProviderStart = new Date(Date.now() + 119 * 60 * 1000);
        let noProviderReminderAppointmentId = '';
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          const insertedNoProviderReminder = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Reminder no-provider integration', NULL, $2, 'en', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisionedTenantId, encryptReminderWorkerPhone(provisionedTenantId, 'appointments', 'customer_phone', '+972501234570'),
             noProviderStart, new Date(noProviderStart.getTime() + 30 * 60 * 1000)],
          );
          noProviderReminderAppointmentId = insertedNoProviderReminder.rows[0].id as string;
          assert.equal(await scheduleWorkerReminder(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            noProviderReminderAppointmentId,
            { allowDueNow: true },
          ), true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1,
          'the due reminder must enter the existing central queue before provider routing');
        await runCommunicationWorker();
        const noProviderReminder = await tenantDb.query(
          `SELECT id, status, last_error_code, provider_status,
                  provider_quota_units_reserved, provider_quota_units_consumed, provider_billed_units
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_reminder'`,
          [noProviderReminderAppointmentId],
        );
        assert.equal(noProviderReminder.rowCount, 1);
        assert.equal(noProviderReminder.rows[0].status, 'blocked');
        assert.equal(noProviderReminder.rows[0].last_error_code, 'no_active_provider_route');
        assert.equal(noProviderReminder.rows[0].provider_status, null);
        assert.equal(Number(noProviderReminder.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(noProviderReminder.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(noProviderReminder.rows[0].provider_billed_units), 0);
        await pool.query(
          "UPDATE public.platform_communication_provider_channel_routes SET enabled = true WHERE channel = 'sms'",
        );
        await pool.query(
          "DELETE FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2",
          [provisionedTenantId, noProviderReminder.rows[0].id],
        );
        await tenantDb.query('DELETE FROM public.communication_outbox WHERE id = $1', [noProviderReminder.rows[0].id]);
        await tenantDb.query('DELETE FROM public.appointments WHERE id = $1', [noProviderReminderAppointmentId]);
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisionedTenantId],
        );

        // Any appointment edit, even a service-name-only change, invalidates older unsent messages.
        await tenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [provisionedTenantId]);
        const serviceEditStart = new Date(Date.now() + 61 * 24 * 60 * 60 * 1000);
        const serviceEditAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, start_at, end_at, source, status)
           VALUES ($1, 'Original service snapshot test', NULL, NULL, $2, $3, 'manual', 'reserved')
           RETURNING id`,
          [provisionedTenantId, serviceEditStart, new Date(serviceEditStart.getTime() + 30 * 60 * 1000)],
        );
        const serviceEditEventKey = 'integration-service-edit-snapshot-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedServiceEditMessage = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: serviceEditAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: serviceEditEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'הודעה ישנה לפני שינוי שירות',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedServiceEditMessage, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET service_name = 'Updated service after Outbox creation'
              WHERE id = $1`,
            [serviceEditAppointment.rows[0].id],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await relayTenantCommunicationOutbox(provisionedTenantId);
        await runCommunicationWorker();
        const staleServiceEditMessage = await tenantDb.query(
          `SELECT status, last_error_code, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [serviceEditEventKey],
        );
        assert.equal(staleServiceEditMessage.rows[0].status, 'expired',
          'service-only appointment edits must expire the previous Outbox message');
        assert.equal(staleServiceEditMessage.rows[0].last_error_code, 'appointment_updated_since_message_created');
        assert.equal(Number(staleServiceEditMessage.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(staleServiceEditMessage.rows[0].provider_units_reserved), 0);

        const acceptedAt = new Date();
        const providerRunId = 'integration-run-' + randomUUID();
        const providerAccepted = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerRunId,
          providerStatus: 'accepted',
          responseAt: acceptedAt,
          source: 'api_response',
          eventId: 'integration-provider-accepted-' + randomUUID(),
        });
        assert.equal(providerAccepted, true, 'a provider response must update the same internally successful Outbox row');
        const afterAccepted = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_consumed, provider_run_id
             FROM public.communication_outbox WHERE id = $1`,
          [providerReadyOutbox.rows[0].id],
        );
        assert.equal(Number(afterAccepted.rows[0].provider_quota_units_reserved), 1,
          'accepted is only acknowledgement; the business reservation remains held');
        assert.equal(Number(afterAccepted.rows[0].provider_quota_units_consumed), 0,
          'accepted must not consume business quota');
        assert.equal(afterAccepted.rows[0].provider_run_id, providerRunId,
          'the provider batch/run id is stored separately from the individual provider message id');
        const acceptedQueueRun = await pool.query(
          `SELECT provider_run_id FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, providerReadyOutbox.rows[0].id],
        );
        assert.equal(acceptedQueueRun.rows[0].provider_run_id, providerRunId,
          'the provider run id is mirrored to the central queue for webhook correlation');

        // A later-arriving but earlier lifecycle stage must not move the provider
        // state or its timestamp forward and thereby hide a valid sent event.
        const lateSubmittedAt = new Date(acceptedAt.getTime() + 2_000);
        const lateSubmitted = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'submitted',
          responseAt: lateSubmittedAt,
          source: 'webhook',
          eventId: 'integration-provider-late-submitted-' + randomUUID(),
        });
        assert.equal(lateSubmitted, true, 'late provider events are recorded even when they cannot regress the current state');
        const sentAt = new Date(acceptedAt.getTime() + 1_000);
        const providerSent = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'sent',
          responseAt: sentAt,
          source: 'webhook',
          eventId: 'integration-provider-sent-' + randomUUID(),
        });
        assert.equal(providerSent, true, 'a valid sent progression must still apply after a rejected late submitted event');

        const providerFinal = await tenantDb.query(
          `SELECT status, provider_status, provider_response_at,
                  provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox WHERE id = $1`,
          [providerReadyOutbox.rows[0].id],
        );
        assert.equal(providerFinal.rows[0].status, 'ready_for_provider',
          'provider response must not overwrite the internal processing status');
        assert.equal(providerFinal.rows[0].provider_status, 'sent',
          'a later valid provider progression must apply after a newer but regressive event was ignored');
        assert.equal(new Date(providerFinal.rows[0].provider_response_at).getTime(), sentAt.getTime(),
          'the provider response timestamp must remain tied to the latest valid lifecycle transition');
        assert.equal(Number(providerFinal.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(providerFinal.rows[0].provider_quota_units_consumed), 1);
        const inventoryAfterSent = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryAfterSent.rows[0].reserved_units), 0);
        assert.equal(Number(inventoryAfterSent.rows[0].consumed_units), 1,
          'admin inventory is consumed only after provider sent/delivered confirmation');
        assert.equal(Number(inventoryAfterSent.rows[0].available_units), 99);

        const centralQueueState = await pool.query(
          `SELECT status, attempt_count, provider_status FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, providerReadyOutbox.rows[0].id],
        );
        assert.equal(centralQueueState.rows[0].status, 'completed');
        assert.equal(centralQueueState.rows[0].provider_status, 'sent',
          'provider acceptance must be mirrored without replacing the internal completed status');
        assert.equal(Number(centralQueueState.rows[0].attempt_count), 1);
        const providerUsage = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(providerUsage.rows[0]?.provider_quota_units_reserved ?? 0), 0);
        assert.equal(Number(providerUsage.rows[0]?.provider_quota_units_used ?? 0), 1,
          'BTime quota becomes consumed only after provider sent/delivered confirmation');

        const providerFailureEventKey = 'integration-provider-failure-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedProviderFailure = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: providerFailureEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת כשל ספק',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedProviderFailure, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const providerFailureWorker = await runCommunicationWorker();
        assert.equal(providerFailureWorker.readyForProvider, 1);
        const providerFailureOutbox = await tenantDb.query(
          `SELECT id, status, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerFailureEventKey],
        );
        assert.equal(providerFailureOutbox.rows[0].status, 'ready_for_provider');
        assert.equal(Number(providerFailureOutbox.rows[0].provider_quota_units_reserved), 1);
        const providerRejected = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerFailureOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'rejected',
          responseAt: new Date(),
          source: 'api_response',
          eventId: 'integration-provider-rejected-' + randomUUID(),
        });
        assert.equal(providerRejected, true);
        const rejectedWithoutBillingEvidence = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved, provider_quota_units_consumed,
                  provider_units_reserved, provider_billing_confirmed
             FROM public.communication_outbox WHERE id = $1`,
          [providerFailureOutbox.rows[0].id],
        );
        assert.equal(rejectedWithoutBillingEvidence.rows[0].status, 'ready_for_provider',
          'provider rejection must not overwrite internal internal preparation success');
        assert.equal(rejectedWithoutBillingEvidence.rows[0].provider_status, 'rejected');
        assert.equal(Number(rejectedWithoutBillingEvidence.rows[0].provider_quota_units_reserved), 0,
          'BTime quota is released on a definitive pre-send failure independently from supplier billing');
        assert.equal(Number(rejectedWithoutBillingEvidence.rows[0].provider_units_reserved), 1,
          'admin inventory remains reserved while supplier billing is unknown');
        assert.equal(Number(rejectedWithoutBillingEvidence.rows[0].provider_quota_units_consumed), 0);
        assert.equal(rejectedWithoutBillingEvidence.rows[0].provider_billing_confirmed, false);
        const inventoryWithoutBillingEvidence = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryWithoutBillingEvidence.rows[0].reserved_units), 1,
          'a provider failure without explicit billing evidence must retain admin inventory');
        assert.equal(Number(inventoryWithoutBillingEvidence.rows[0].consumed_units), 1);
        assert.equal(Number(inventoryWithoutBillingEvidence.rows[0].available_units), 98,
          'available inventory excludes both the earlier consumed unit and this unresolved reservation');

        const providerNoChargeConfirmed = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerFailureOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'rejected',
          responseAt: new Date(Date.now() + 1000),
          source: 'reconciliation',
          eventId: 'integration-provider-no-charge-' + randomUUID(),
          providerBilledUnits: 0,
        });
        assert.equal(providerNoChargeConfirmed, true);
        const rejectedFinal = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved, provider_quota_units_consumed,
                  provider_units_reserved, provider_billing_confirmed
             FROM public.communication_outbox WHERE id = $1`,
          [providerFailureOutbox.rows[0].id],
        );
        assert.equal(rejectedFinal.rows[0].provider_billing_confirmed, true,
          'explicit zero-billing evidence is persisted separately from missing evidence');
        assert.equal(Number(rejectedFinal.rows[0].provider_units_reserved), 0,
          'the tenant reservation projection is cleared when the supplier confirms no billing');
        const inventoryAfterRejected = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryAfterRejected.rows[0].reserved_units), 0,
          'explicit zero-billing evidence plus definitive rejection releases admin inventory');
        assert.equal(Number(inventoryAfterRejected.rows[0].consumed_units), 1);
        assert.equal(Number(inventoryAfterRejected.rows[0].available_units), 99,
          'releasing the second reservation restores only that unit; the earlier accepted send remains consumed');
        const centralRejected = await pool.query(
          `SELECT status, provider_status FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, providerFailureOutbox.rows[0].id],
        );
        assert.equal(centralRejected.rows[0].status, 'completed',
          'provider rejection must not mark the internal dispatch job failed');
        assert.equal(centralRejected.rows[0].provider_status, 'rejected');

        // A provider-confirmed pre-carrier failure returns supplier credits.
        const providerRefundEventKey = 'integration-provider-refund-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedProviderRefund = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: providerRefundEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת זיכוי ספק',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedProviderRefund, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const providerRefundWorker = await runCommunicationWorker();
        assert.equal(providerRefundWorker.readyForProvider, 1);
        const providerRefundOutbox = await tenantDb.query(
          `SELECT id FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerRefundEventKey],
        );
        const refundCommunicationId = String(providerRefundOutbox.rows[0].id);
        const refundRunId = 'integration-vibrate-refund-run-' + randomUUID();
        const refundAcceptedAt = new Date();
        assert.equal(await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerName: 'vibrate',
          providerRunId: refundRunId,
          providerStatus: 'accepted',
          responseAt: refundAcceptedAt,
          source: 'api_response',
          eventId: 'integration-vibrate-refund-accepted-' + randomUUID(),
          providerBilledUnits: 1,
        }), true);
        const refundMessageId = 'integration-vibrate-message-' + randomUUID();
        const refundFailedAt = new Date(refundAcceptedAt.getTime() + 1000);
        const refundFailureEventId = 'vibrate:' + createHash('sha256')
          .update(refundMessageId + ':failed').digest('hex');
        assert.equal(await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerName: 'vibrate',
          providerMessageId: refundMessageId,
          providerRunId: refundRunId,
          providerStatus: 'failed',
          responseCode: 'SMPP_NO_RESPONSE',
          responseAt: refundFailedAt,
          source: 'webhook',
          eventId: refundFailureEventId,
        }), true);
        const { recordCommunicationProviderRefund } = await import('../src/communicationOutbox');
        assert.equal(await recordCommunicationProviderRefund({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerMessageId: refundMessageId,
          eventId: refundFailureEventId,
          responseAt: refundFailedAt,
        }), true);
        assert.equal(await recordCommunicationProviderRefund({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerMessageId: refundMessageId,
          eventId: refundFailureEventId,
          responseAt: refundFailedAt,
        }), true, 'replaying the same refund event must remain idempotent');
        const refundedOutbox = await tenantDb.query(
          `SELECT provider_billed_units, provider_refunded_units,
                  provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox WHERE id = $1`,
          [refundCommunicationId],
        );
        assert.equal(Number(refundedOutbox.rows[0].provider_billed_units), 1);
        assert.equal(Number(refundedOutbox.rows[0].provider_refunded_units), 1);
        assert.equal(Number(refundedOutbox.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(refundedOutbox.rows[0].provider_quota_units_consumed), 0,
          'a pre-carrier failure releases the BTime quota reservation');
        const refundedQuota = await tenantDb.query(
          `SELECT provider_units_billed, provider_units_refunded
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(refundedQuota.rows[0].provider_units_billed), 1);
        assert.equal(Number(refundedQuota.rows[0].provider_units_refunded), 1);
        const tenantRefundSummary = await tenantDb.query(
          `SELECT provider_units_billed, provider_units_refunded
             FROM public.communication_monthly_summaries
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(tenantRefundSummary.rows[0].provider_units_billed), 1);
        assert.equal(Number(tenantRefundSummary.rows[0].provider_units_refunded), 1);
        const inventoryAfterRefund = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryAfterRefund.rows[0].available_units), 99,
          'supplier refund returns one unit to the available provider inventory');
        assert.equal(Number(inventoryAfterRefund.rows[0].reserved_units), 0);
        assert.equal(Number(inventoryAfterRefund.rows[0].consumed_units), 2,
          'gross historical consumption remains auditable after the supplier credit');
        const refundMovementCount = await pool.query(
          `SELECT count(*)::int AS count
             FROM public.platform_communication_provider_inventory_events
            WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3
              AND event_type = 'refund'`,
          [inventoryAccountId, provisionedTenantId, refundCommunicationId],
        );
        assert.equal(Number(refundMovementCount.rows[0].count), 1,
          'the supplier refund is recorded once in the append-only inventory ledger');
        const centralRefundSummary = await pool.query(
          `SELECT provider_units_refunded
             FROM public.platform_communication_monthly_summaries
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(centralRefundSummary.rows[0].provider_units_refunded), 1);

        // Capacity shortage keeps the eligible intent in the central queue.
        // When inventory is later added, the same message is retried and prepared.
        const emptyInventoryAccount = await pool.query(
          `INSERT INTO public.platform_communication_provider_accounts
             (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
           VALUES ($1, 'sms', 'Integration Test Empty SMS account', $2, true, 'btime_sms_segments')
           RETURNING id`,
          [inventoryProviderCode, 'empty-' + randomUUID()],
        );
        emptyInventoryAccountId = emptyInventoryAccount.rows[0].id as string;
        await pool.query(
          `INSERT INTO public.platform_communication_provider_channel_routes (channel, account_id, enabled)
           VALUES ('sms', $1, true)
           ON CONFLICT (channel) DO UPDATE SET account_id = EXCLUDED.account_id, enabled = true`,
          [emptyInventoryAccountId],
        );
        const capacityWaitEventKey = 'integration-capacity-wait-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedCapacityWait = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: capacityWaitEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת המתנה למלאי',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedCapacityWait, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const capacityWaitWorker = await runCommunicationWorker();
        assert.equal(capacityWaitWorker.readyForProvider, 0);
        const capacityWaitOutbox = await tenantDb.query(
          `SELECT id, status, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [capacityWaitEventKey],
        );
        assert.equal(capacityWaitOutbox.rows[0].status, 'waiting_for_capacity');
        assert.equal(Number(capacityWaitOutbox.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(capacityWaitOutbox.rows[0].provider_units_reserved), 0);
        const capacityWaitQueue = await pool.query(
          `SELECT status, attempt_count, capacity_attempt_count
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, capacityWaitOutbox.rows[0].id],
        );
        assert.equal(capacityWaitQueue.rows[0].status, 'waiting_for_capacity');
        assert.equal(Number(capacityWaitQueue.rows[0].capacity_attempt_count), 1);

        await pool.query(
          `INSERT INTO public.platform_communication_provider_inventory_events
             (account_id, event_type, idempotency_key, units, available_delta, purchased_delta, reason)
           VALUES ($1, 'opening_balance', $2, 10, 10, 10, 'Capacity became available during integration test')`,
          [emptyInventoryAccountId, 'capacity-opening-' + randomUUID()],
        );
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET available_at = now()
            WHERE tenant_id = $1 AND communication_id = $2 AND status = 'waiting_for_capacity'`,
          [provisionedTenantId, capacityWaitOutbox.rows[0].id],
        );
        const capacityReadyWorker = await runCommunicationWorker();
        assert.equal(capacityReadyWorker.readyForProvider, 1);
        const capacityReadyOutbox = await tenantDb.query(
          `SELECT status, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE id = $1`,
          [capacityWaitOutbox.rows[0].id],
        );
        assert.equal(capacityReadyOutbox.rows[0].status, 'ready_for_provider');
        assert.equal(Number(capacityReadyOutbox.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(capacityReadyOutbox.rows[0].provider_units_reserved), 1);
        const capacityReadyQueue = await pool.query(
          `SELECT status, attempt_count, capacity_attempt_count, provider_inventory_reserved_units
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, capacityWaitOutbox.rows[0].id],
        );
        assert.equal(capacityReadyQueue.rows[0].status, 'completed');
        assert.equal(Number(capacityReadyQueue.rows[0].attempt_count), Number(capacityWaitQueue.rows[0].attempt_count),
          'capacity retry must not consume a technical retry attempt');
        assert.equal(Number(capacityReadyQueue.rows[0].capacity_attempt_count), 1);
        assert.equal(Number(capacityReadyQueue.rows[0].provider_inventory_reserved_units), 1);
        const capacitySent = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: capacityWaitOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'sent',
          responseAt: new Date(),
          source: 'api_response',
          eventId: 'integration-capacity-sent-' + randomUUID(),
        });
        assert.equal(capacitySent, true);
        const emptyAccountAfterSend = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [emptyInventoryAccountId],
        );
        assert.equal(Number(emptyAccountAfterSend.rows[0].available_units), 9);
        assert.equal(Number(emptyAccountAfterSend.rows[0].reserved_units), 0);
        assert.equal(Number(emptyAccountAfterSend.rows[0].consumed_units), 1);
        await pool.query(
          `UPDATE public.platform_communication_provider_channel_routes
              SET account_id = $1, enabled = true WHERE channel = 'sms'`,
          [inventoryAccountId],
        );

        // If a seller disables the event after enqueue but before processing,
        // the worker blocks it before reserving either quota.
        const blockedEventKey = 'integration-blocked-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedBlockedEvent = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_updated',
              idempotencyKey: blockedEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'עדכון תור מדומה',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedBlockedEvent, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = false, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'appointment_updated'`,
          [provisionedTenantId],
        );
        const blockedWorkerResult = await runCommunicationWorker();
        assert.equal(blockedWorkerResult.blocked, 1,
          'worker must respect a seller preference changed after the event was queued');
        const blockedOutbox = await tenantDb.query(
          `SELECT status, provider_quota_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [blockedEventKey],
        );
        assert.equal(blockedOutbox.rows[0].status, 'blocked');
        assert.equal(Number(blockedOutbox.rows[0].provider_quota_units_reserved), 0);
        const usageAfterBlock = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(usageAfterBlock.rows[0]?.provider_quota_units_reserved ?? 0), 0,
          'a message blocked before provider dispatch must release its reservation');
        assert.equal(Number(usageAfterBlock.rows[0]?.provider_quota_units_used ?? 0), 2,
          'the previously sent provider messages remain consumed');
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'appointment_updated'`,
          [provisionedTenantId],
        );

        // Historical appointments remain manageable, but must not create a new customer message.
        const pastDateEventKey = 'integration-past-appointment-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET start_at = now() - interval '2 days',
                    end_at = now() - interval '2 days' + interval '30 minutes'
              WHERE id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          const pastDateCommunication = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_cancelled',
              idempotencyKey: pastDateEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'ביטול תור ישן',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(pastDateCommunication, false,
            'a business action on an appointment from a previous local date must not create a customer message');
          const pastDateOutbox = await tenantDb.query(
            'SELECT 1 FROM public.communication_outbox WHERE idempotency_key = $1',
            [pastDateEventKey],
          );
          assert.equal(pastDateOutbox.rowCount, 0);
          await tenantDb.query('ROLLBACK');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        // A confirmation for a same-day appointment whose exact start time has passed
        // must not be written to Outbox, even though the local calendar date is still today.
        const sameDayPastConfirmationKey = 'integration-same-day-past-confirmation-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments a
                SET start_at = ((now() AT TIME ZONE b.timezone)::date + time '00:00:00') AT TIME ZONE b.timezone,
                    end_at = ((now() AT TIME ZONE b.timezone)::date + time '00:30:00') AT TIME ZONE b.timezone
               FROM public.businesses b
              WHERE b.id = app.current_tenant_id() AND a.id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          const sameDayPastConfirmation = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: sameDayPastConfirmationKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'אישור תור שכבר התחיל',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(sameDayPastConfirmation, false,
            'a confirmation must not be created after the exact appointment start time, even on the same local date');
          const sameDayPastOutbox = await tenantDb.query(
            'SELECT 1 FROM public.communication_outbox WHERE idempotency_key = $1',
            [sameDayPastConfirmationKey],
          );
          assert.equal(sameDayPastOutbox.rowCount, 0);
          await tenantDb.query('ROLLBACK');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        // Provider-ready messages with no provider response expire 24 hours after preparation,
        // even if later provider retries refresh updated_at. The Outbox and central queue stay in sync.
        const expiryEventKey = 'integration-provider-ready-expiry-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedExpiryEvent = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: expiryEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת תפוגת הודעה',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedExpiryEvent, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const expiryWorkerReady = await runCommunicationWorker();
        assert.equal(expiryWorkerReady.readyForProvider, 1);
        const expiryOutboxBefore = await tenantDb.query(
          `SELECT id, status, provider_status, provider_quota_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [expiryEventKey],
        );
        assert.equal(expiryOutboxBefore.rows[0].status, 'ready_for_provider');
        assert.equal(expiryOutboxBefore.rows[0].provider_status, null);
        assert.equal(Number(expiryOutboxBefore.rows[0].provider_quota_units_reserved), 1);
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET completed_at = now() - interval '25 hours', updated_at = now()
            WHERE tenant_id = $1 AND communication_id = $2 AND status = 'completed'`,
          [provisionedTenantId, expiryOutboxBefore.rows[0].id],
        );
        await runCommunicationWorker();
        const expiryOutboxAfter = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox WHERE id = $1`,
          [expiryOutboxBefore.rows[0].id],
        );
        assert.equal(expiryOutboxAfter.rows[0].status, 'expired');
        assert.equal(expiryOutboxAfter.rows[0].provider_status, null);
        assert.equal(Number(expiryOutboxAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(expiryOutboxAfter.rows[0].provider_quota_units_consumed), 0);
        const expiryQueueAfter = await pool.query(
          `SELECT status, provider_status
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, expiryOutboxBefore.rows[0].id],
        );
        assert.equal(expiryQueueAfter.rows[0].status, 'cancelled');
        assert.equal(expiryQueueAfter.rows[0].provider_status, null);
        const expiryQuotaAfter = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(expiryQuotaAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(expiryQuotaAfter.rows[0].provider_quota_units_used), 2,
          'expiry releases only the new reservation and preserves the previously sent units');

        // A provider-ready confirmation can become stale while waiting for the supplier.
        // Revalidate the exact appointment time before any send attempt and release both reservations.
        const appointmentTimeExpiryKey = 'integration-provider-ready-appointment-expiry-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedAppointmentTimeExpiry = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: appointmentTimeExpiryKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת תפוגת תור לפני ספק',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedAppointmentTimeExpiry, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const appointmentTimeReady = await runCommunicationWorker({ skipProviderDispatch: true });
        assert.equal(appointmentTimeReady.readyForProvider, 1);
        const appointmentTimeOutboxBefore = await tenantDb.query(
          'SELECT id, status, provider_quota_units_reserved FROM public.communication_outbox WHERE idempotency_key = $1',
          [appointmentTimeExpiryKey],
        );
        assert.equal(appointmentTimeOutboxBefore.rows[0].status, 'ready_for_provider');
        assert.equal(Number(appointmentTimeOutboxBefore.rows[0].provider_quota_units_reserved), 1);

        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET start_at = now() - interval '1 hour',
                    end_at = now() - interval '30 minutes'
              WHERE id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        const appointmentTimeQueueBefore = await pool.query(
          `SELECT id FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2 AND status = 'completed'`,
          [provisionedTenantId, appointmentTimeOutboxBefore.rows[0].id],
        );
        const appointmentTimeExpired = await expireStaleProviderReadyMessages(
          1,
          [appointmentTimeQueueBefore.rows[0].id],
          'appointment_date_passed_before_provider_dispatch',
        );
        assert.equal(appointmentTimeExpired, 1);
        const appointmentTimeOutboxAfter = await tenantDb.query(
          `SELECT status, last_error_code, provider_status,
                  provider_quota_units_reserved, provider_quota_units_consumed, provider_units_reserved
             FROM public.communication_outbox WHERE id = $1`,
          [appointmentTimeOutboxBefore.rows[0].id],
        );
        assert.equal(appointmentTimeOutboxAfter.rows[0].status, 'expired');
        assert.equal(appointmentTimeOutboxAfter.rows[0].last_error_code, 'appointment_date_passed_before_provider_dispatch');
        assert.equal(appointmentTimeOutboxAfter.rows[0].provider_status, null);
        assert.equal(Number(appointmentTimeOutboxAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(appointmentTimeOutboxAfter.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(appointmentTimeOutboxAfter.rows[0].provider_units_reserved), 0);
        const appointmentTimeQueueAfter = await pool.query(
          'SELECT status, last_error_code, provider_inventory_reserved_units FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2',
          [provisionedTenantId, appointmentTimeOutboxBefore.rows[0].id],
        );
        assert.equal(appointmentTimeQueueAfter.rows[0].status, 'cancelled');
        assert.equal(appointmentTimeQueueAfter.rows[0].last_error_code, 'appointment_date_passed_before_provider_dispatch');
        assert.equal(Number(appointmentTimeQueueAfter.rows[0].provider_inventory_reserved_units), 0);
        const appointmentTimeQuotaAfter = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(appointmentTimeQuotaAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(appointmentTimeQuotaAfter.rows[0].provider_quota_units_used), 2);

        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET start_at = now() + interval '2 days',
                    end_at = now() + interval '2 days 30 minutes'
              WHERE id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = $2, monthly_limit = $3, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [planCode, originalPlanLimit.rows[0]?.enabled ?? false, originalPlanLimit.rows[0]?.monthly_limit ?? null],
        );
        await pool.query(
          `UPDATE public.platform_channel_entitlements SET enabled = $2, updated_at = now()
            WHERE tenant_id = $1 AND channel = 'sms'`,
          [provisionedTenantId, originalEntitlement.rows[0]?.enabled ?? false],
        );
        if (originalSubscription.rows[0]) {
          await pool.query(
            `UPDATE public.platform_subscriptions
                SET status = $2, trial_ends_at = $3, current_period_ends_at = $4
              WHERE tenant_id = $1`,
            [provisionedTenantId, originalSubscription.rows[0].status,
             originalSubscription.rows[0].trial_ends_at, originalSubscription.rows[0].current_period_ends_at],
          );
        }

        const channelColumns = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'communication_outbox' AND column_name = 'channel'",
        );
        assert.equal(channelColumns.rowCount, 1, 'the common outbox must distinguish SMS and WhatsApp channels');
        const historicalChannelRows = await tenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit, status, quota_units)
           VALUES
             ($1, 'appointment_confirmation', 'sms', 'he', 'historical-sms-row', 'UCS-2', 1, true, 'expired', 1),
             ($1, 'appointment_confirmation', 'whatsapp', 'he', 'historical-whatsapp-row', NULL, NULL, NULL, 'expired', 1)
           RETURNING channel`,
          [provisioned.id],
        );
        assert.deepEqual(historicalChannelRows.rows.map((row) => row.channel).sort(), ['sms', 'whatsapp'],
          'SMS and WhatsApp must share one ledger while keeping channel-specific length metadata');
        const customerCancelledLead = await tenantDb.query(
          `INSERT INTO public.leads (tenant_id, submission_channel, status)
           VALUES ($1, 'site', 'customer_cancelled')
           RETURNING id, retention_opened_at, retention_closed_at`,
          [provisioned.id],
        );
        assert.equal(customerCancelledLead.rowCount, 1, 'customer cancellation must be a valid CRM terminal status');
        assert.equal(customerCancelledLead.rows[0].retention_opened_at, null);
        assert.ok(customerCancelledLead.rows[0].retention_closed_at,
          'customer-cancelled CRM inquiries must enter the closed retention bucket');
        const crmConstraint = await tenantDb.query(
          "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check'",
        );
        assert.match(crmConstraint.rows[0].definition, /customer_cancelled/);
        const { readFileSync } = await import('node:fs');
        const retentionCleanup = readFileSync('scripts/cleanup-expired-crm.ts', 'utf8');
        assert.match(retentionCleanup, /status IN \('rejected','cancelled','completed','customer_cancelled'\)/,
          'customer-cancelled CRM inquiries must use the configured closed-record retention period');
        assert.match(retentionCleanup, /provider_units_reserved = 0/,
          'Outbox rows with unsettled provider inventory must not be deleted by retention');
        assert.match(retentionCleanup, /provider_quota_units_reserved = 0/,
          'Outbox rows with outstanding BTime quota reservations must not be deleted by retention');
        assert.match(retentionCleanup, /provider_inventory_reserved_units = 0/,
          'central queue rows with unsettled provider inventory must not be deleted by retention');
        await tenantDb.query(readFileSync('migrations/tenant-026-communication-outbox-and-customer-cancelled-crm.sql', 'utf8'));
        const rerunCommunicationMigration = await tenantDb.query(
          "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'communication_outbox' AND column_name = 'channel'",
        );
        assert.equal(rerunCommunicationMigration.rows[0].n, 1, 'communication migration must be safe to re-run');

        // Customer cancellation changes calendar state only; legacy CRM links remain untouched.
        const { encryptCustomerPii } = await import('../src/customerPiiCrypto');
        const linkedLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'pending_approval') RETURNING id",
          [provisioned.id],
        );
        const unrelatedLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'pending_approval') RETURNING id",
          [provisioned.id],
        );
        await tenantDb.query(
          "INSERT INTO public.lead_notes (tenant_id, lead_id, body) VALUES ($1, $2, 'Seller note must survive customer cancellation')",
          [provisioned.id, linkedLead.rows[0].id],
        );
        const customerToken = randomBytes(12).toString('base64url');
        const customerTokenHash = createHash('sha256').update(customerToken, 'utf8').digest('hex');
        const customerStart = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
        const customerEnd = new Date(customerStart.getTime() + 30 * 60 * 1000);
        const customerAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              customer_language, start_at, end_at, source, status)
           VALUES ($1, $2, 'Customer cancellation integration service', NULL, $3,
                   'he', $4, $5, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, linkedLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            customerStart, customerEnd],
        );
        await tenantDb.query(
          `INSERT INTO public.customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           VALUES ($1, $2, $3, 'he', $4)`,
          [provisioned.id, customerAppointment.rows[0].id, customerTokenHash, customerEnd],
        );
        await tenantDb.query(
          "UPDATE public.appointments SET start_at = start_at + interval '15 minutes', end_at = end_at + interval '15 minutes' WHERE tenant_id = $1 AND id = $2",
          [provisioned.id, customerAppointment.rows[0].id],
        );
        const accessAfterReschedule = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE tenant_id = $1 AND appointment_id = $2',
          [provisioned.id, customerAppointment.rows[0].id],
        );
        assert.equal(accessAfterReschedule.rows[0].revoked_at, null,
          'rescheduling must keep the same customer appointment link active');
        const customerCancellation = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerToken}/cancel`,
        });
        assert.equal(customerCancellation.statusCode, 200, customerCancellation.body);
        const cancellationActor = await tenantDb.query(
          'SELECT cancelled_by FROM public.appointments WHERE id = $1',
          [customerAppointment.rows[0].id],
        );
        assert.equal(cancellationActor.rows[0].cancelled_by, 'customer',
          'the calendar must identify a customer-initiated cancellation');
        const linkedLeadAfterCancel = await tenantDb.query(
          'SELECT status FROM public.leads WHERE id = $1',
          [linkedLead.rows[0].id],
        );
        assert.equal(linkedLeadAfterCancel.rows[0].status, 'pending_approval', 'customer appointment cancellation must not change CRM status');
        const preservedNotes = await tenantDb.query(
          'SELECT body FROM public.lead_notes WHERE lead_id = $1',
          [linkedLead.rows[0].id],
        );
        assert.equal(preservedNotes.rowCount, 1, 'customer cancellation must preserve seller notes');
        const unrelatedLeadAfterCancel = await tenantDb.query(
          'SELECT status FROM public.leads WHERE id = $1',
          [unrelatedLead.rows[0].id],
        );
        assert.equal(unrelatedLeadAfterCancel.rows[0].status, 'pending_approval',
          'customer cancellation must not change unrelated CRM inquiries');
        const cancelledAccess = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE appointment_id = $1',
          [customerAppointment.rows[0].id],
        );
        assert.ok(cancelledAccess.rows[0].revoked_at,
          'customer cancellation must revoke appointment actions immediately');
        const cancelledAppointmentView = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerToken}`,
        });
        assert.equal(cancelledAppointmentView.statusCode, 200, cancelledAppointmentView.body);
        assert.equal(cancelledAppointmentView.json().status, 'cancelled');
        assert.equal(cancelledAppointmentView.json().cancelled_by, 'customer');
        assert.equal(cancelledAppointmentView.json().business_slug, provisioned.slug);
        for (const sensitiveField of ['service_name', 'service_items', 'start_at', 'end_at', 'timezone', 'language']) {
          assert.equal(cancelledAppointmentView.json()[sensitiveField], null,
            'a revoked cancellation link must expose only the cancellation landing state');
        }
        assert.equal(cancelledAppointmentView.json().customer_phone, undefined,
          'the read-only cancellation view must not expose the customer phone');
        const invalidAppointmentView = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/customer-appointments/${randomBytes(12).toString('base64url')}`,
        });
        assert.equal(invalidAppointmentView.statusCode, 404);
        assert.equal(invalidAppointmentView.json().error, 'appointment_link_unavailable');
        const cancelledAppointmentAction = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerToken}/cancel`,
          payload: {},
        });
        assert.equal(cancelledAppointmentAction.statusCode, 404,
          'a cancelled appointment link must remain read-only');

        const sellerCancelToken = randomBytes(12).toString('base64url');
        const sellerCancelTokenHash = createHash('sha256').update(sellerCancelToken, 'utf8').digest('hex');
        const sellerCancelStart = new Date(customerStart.getTime() + 2 * 24 * 60 * 60 * 1000);
        const sellerCancelEnd = new Date(sellerCancelStart.getTime() + 30 * 60 * 1000);
        const sellerCancelledAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
              start_at, end_at, source, status)
           VALUES ($1, 'Seller cancellation integration service', NULL, $2, 'he', $3, $4, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            sellerCancelStart, sellerCancelEnd],
        );
        await tenantDb.query(
          `INSERT INTO public.customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           VALUES ($1, $2, $3, 'he', $4)`,
          [provisioned.id, sellerCancelledAppointment.rows[0].id, sellerCancelTokenHash, sellerCancelEnd],
        );
        await tenantDb.query(
          "UPDATE public.appointments SET status = 'cancelled', cancelled_by = 'seller', status_changed_at = now() WHERE id = $1",
          [sellerCancelledAppointment.rows[0].id],
        );
        const sellerCancelledAccess = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE appointment_id = $1',
          [sellerCancelledAppointment.rows[0].id],
        );
        assert.ok(sellerCancelledAccess.rows[0].revoked_at,
          'seller cancellation must revoke appointment actions immediately');
        const sellerCancelledView = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/customer-appointments/${sellerCancelToken}`,
        });
        assert.equal(sellerCancelledView.statusCode, 200, sellerCancelledView.body);
        assert.equal(sellerCancelledView.json().status, 'cancelled');
        assert.equal(sellerCancelledView.json().cancelled_by, 'seller');
        assert.equal(sellerCancelledView.json().service_name, null);
        assert.equal(sellerCancelledView.json().start_at, null);

        // Seller cancellation must not change the independent CRM inquiry.
        const crmManageHeaders = { cookie: sessionCookie };
        const sellerCancelLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'approved') RETURNING id",
          [provisioned.id],
        );
        const sellerRouteAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Seller cancellation CRM service', NULL, $3, $4, $5, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, sellerCancelLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            sellerCancelStart, sellerCancelEnd],
        );
        const sellerRouteCancel = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerRouteAppointment.rows[0].id}`,
          headers: { ...crmManageHeaders, 'content-type': 'application/json' },
          payload: { status: 'cancelled', notify_customer: false },
        });
        assert.equal(sellerRouteCancel.statusCode, 200, sellerRouteCancel.body);
        const sellerCancelledLeadStatus = await tenantDb.query(
          'SELECT status, retention_closed_at FROM public.leads WHERE id = $1',
          [sellerCancelLead.rows[0].id],
        );
        assert.equal(sellerCancelledLeadStatus.rows[0].status, 'approved');
        assert.equal(sellerCancelledLeadStatus.rows[0].retention_closed_at, null,
          'seller cancellation must not close an independent CRM inquiry');
        
        // Changing a CRM inquiry status must never cancel an independently managed calendar appointment.
        const crmOnlyLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'whatsapp', 'whatsapp_initiated') RETURNING id",
          [provisioned.id],
        );
        const crmIndependentStart = new Date(sellerCancelStart.getTime() + 6 * 24 * 60 * 60 * 1000);
        const crmIndependentEnd = new Date(crmIndependentStart.getTime() + 30 * 60 * 1000);
        const crmIndependentAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Independent calendar appointment', NULL, $3, $4, $5, 'manual', 'reserved')
           RETURNING id`,
          [provisioned.id, crmOnlyLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            crmIndependentStart, crmIndependentEnd],
        );
        const crmStatusChange = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/leads/${crmOnlyLead.rows[0].id}`,
          headers: { ...crmManageHeaders, 'content-type': 'application/json' },
          payload: { status: 'cancelled' },
        });
        assert.equal(crmStatusChange.statusCode, 200, crmStatusChange.body);
        const appointmentAfterCrmStatusChange = await tenantDb.query(
          'SELECT status FROM public.appointments WHERE id = $1',
          [crmIndependentAppointment.rows[0].id],
        );
        assert.equal(appointmentAfterCrmStatusChange.rows[0].status, 'reserved',
          'CRM cancellation must not cancel or otherwise alter a calendar appointment');

        // Hard deletion of an appointment is also a cancellation for CRM purposes.
        const deletedAppointmentLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'approved') RETURNING id",
          [provisioned.id],
        );
        const deletedAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Deleted appointment CRM service', NULL, $3, $4, $5, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, deletedAppointmentLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            sellerCancelStart, sellerCancelEnd],
        );
        const sellerDeleteAppointment = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${deletedAppointment.rows[0].id}`,
          headers: { ...crmManageHeaders, 'content-type': 'application/json' },
          payload: { notify_customer: false },
        });
        assert.equal(sellerDeleteAppointment.statusCode, 204, sellerDeleteAppointment.body);
        const deletedAppointmentLeadStatus = await tenantDb.query(
          'SELECT status, retention_closed_at FROM public.leads WHERE id = $1',
          [deletedAppointmentLead.rows[0].id],
        );
        assert.equal(deletedAppointmentLeadStatus.rows[0].status, 'approved');
        assert.equal(deletedAppointmentLeadStatus.rows[0].retention_closed_at, null,
          'deleting an appointment must not close an independent CRM inquiry');

        const snapshotLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'pending_approval') RETURNING id",
          [provisioned.id],
        );
        const snapshotToken = randomBytes(12).toString('base64url');
        const snapshotTokenHash = createHash('sha256').update(snapshotToken, 'utf8').digest('hex');
        const snapshotStart = new Date(Date.now() + 12 * 24 * 60 * 60 * 1000);
        const snapshotEnd = new Date(snapshotStart.getTime() + 45 * 60 * 1000);
        const snapshotItems = [{ product_id: randomUUID(), quantity: 2 }, { product_id: randomUUID(), quantity: 1 }];
        const snapshotAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, service_items_snapshot, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Two services', $3::jsonb, NULL, $4, $5, $6, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, snapshotLead.rows[0].id, JSON.stringify(snapshotItems),
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            snapshotStart, snapshotEnd],
        );
        await tenantDb.query(
          `INSERT INTO public.customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           VALUES ($1, $2, $3, 'he', $4)`,
          [provisioned.id, snapshotAppointment.rows[0].id, snapshotTokenHash, snapshotEnd],
        );
        await tenantDb.query('DELETE FROM public.leads WHERE id = $1', [snapshotLead.rows[0].id]);
        const snapshotView = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${snapshotToken}`,
        });
        assert.equal(snapshotView.statusCode, 200, snapshotView.body);
        assert.deepEqual(snapshotView.json().service_items, snapshotItems,
          'multi-service rescheduling data must survive independent CRM lead retention');
        await tenantDb.query(
          "UPDATE public.customer_appointment_access SET expires_at = now() - interval '1 minute' WHERE appointment_id = $1",
          [snapshotAppointment.rows[0].id],
        );
        const expiredAppointmentView = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/customer-appointments/${snapshotToken}`,
        });
        assert.equal(expiredAppointmentView.statusCode, 404);
        assert.equal(expiredAppointmentView.json().error, 'appointment_link_unavailable',
          'expired links must use the same generic unavailable response as cancelled and invalid links');
        const cancellationLedger = await tenantDb.query(
          "SELECT channel, message_text FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_cancelled'",
          [customerAppointment.rows[0].id],
        );
        assert.equal(cancellationLedger.rowCount, 0,
          'a customer cancelling their own appointment must not receive a redundant cancellation SMS');
        // Restore the production default for the settings API assertion; keep it
        // disabled again for the remaining lifecycle tests to avoid background relays.
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisioned!.id],
        );
        const manageHeaders = { cookie: sessionCookie };
        const initialSmsSettings = await app.inject({
          method: 'GET', url: `/api/manage/${permanentToken}/sms/settings`, headers: manageHeaders,
        });
        assert.equal(initialSmsSettings.statusCode, 200, initialSmsSettings.body);
        assert.deepEqual(initialSmsSettings.json().settings, {
          appointment_confirmation: true,
          appointment_reminder: true,
          appointment_updated: true,
          appointment_cancelled: true,
          waitlist_rejected: true,
        });
        const disableConfirmationSms = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/sms/settings`,
          headers: manageHeaders, payload: { appointment_confirmation: false },
        });
        assert.equal(disableConfirmationSms.statusCode, 200, disableConfirmationSms.body);
        assert.equal(disableConfirmationSms.json().settings.appointment_confirmation, false);
        assert.equal(disableConfirmationSms.json().settings.appointment_cancelled, true,
          'changing one SMS event preference must not change the other events');
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisioned!.id],
        );

        // Give the disposable integration business deterministic opening hours so
        // the reschedule endpoint validates real, bookable wall-clock times.
        await tenantDb.query(
          `UPDATE public.businesses
              SET config = COALESCE(config, '{}'::jsonb) || $2::jsonb
            WHERE id = $1`,
          [provisioned!.id, JSON.stringify({
            opening_hours: {
              days: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
                .map((day) => [day, [{ open: '09:00', close: '18:00' }]])),
            },
          })],
        );
        const retiredBookingColumns = await tenantDb.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'products'
              AND column_name IN ('booking_mode', 'requires_appointment')`,
        );
        assert.equal(retiredBookingColumns.rowCount, 0,
          'fresh tenant provisioning must remove obsolete per-item booking fields');

        // SMS is an optional side effect: appointment lifecycle actions must remain
        // available when the platform entitlement is disabled or the monthly quota is zero.
        const smsIndependenceService = await tenantDb.query(
          `INSERT INTO public.products
             (tenant_id, kind, name, appointment_duration_minutes, is_active)
           VALUES ($1, 'service', 'SMS independence integration service', 30, true)
           RETURNING id`,
          [provisioned!.id],
        );

        const createSmsIndependenceAppointment = async (daysAhead: number) => {
          const startAt = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
          const endAt = new Date(startAt.getTime() + 30 * 60 * 1000);
          const token = randomBytes(12).toString('base64url');
          const appointment = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_id, service_name, customer_phone, customer_phone_encrypted,
                customer_language, start_at, end_at, source, status)
             VALUES ($1, $2, 'SMS independence integration service', NULL, $3, 'he', $4, $5, 'website', 'reserved')
             RETURNING id`,
            [provisioned!.id, smsIndependenceService.rows[0].id,
              encryptCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
              startAt, endAt],
          );
          const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
          await tenantDb.query(
            `INSERT INTO public.customer_appointment_access
               (tenant_id, appointment_id, token_hash, language, expires_at)
             VALUES ($1, $2, $3, 'he', $4)`,
            [provisioned!.id, appointment.rows[0].id, tokenHash, endAt],
          );
          return { id: appointment.rows[0].id as string, token, startAt };
        };
        const setSmsEntitlement = async (enabled: boolean) => {
          await pool.query(
            `INSERT INTO public.platform_channel_entitlements (tenant_id, channel, enabled)
             VALUES ($1, 'sms', $2)
             ON CONFLICT (tenant_id, channel) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
            [provisioned!.id, enabled],
          );
        };
        const smsOutboxCount = async (appointmentId: string) => Number((await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE appointment_id = $1 AND channel = 'sms'",
          [appointmentId],
        )).rows[0].n);

        // Public booking must reject a missing or malformed Israeli phone before creating an appointment.
        for (const invalidPhone of [undefined, '12345']) {
          const invalidBookingKey = randomUUID();
          const invalidBookingResponse: Awaited<ReturnType<typeof app.inject>> = await app.inject({
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: invalidPhone,
              items: [{ product_id: smsIndependenceService.rows[0].id, quantity: 1 }],
              appointment_at: new Date(Date.now() + 59 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00',
              idempotency_key: invalidBookingKey,
            },
          });
          assert.equal(invalidBookingResponse.statusCode, 400, invalidBookingResponse.body);
          const rejectedAppointment = await tenantDb.query(
            'SELECT 1 FROM public.appointments WHERE idempotency_key = $1', [invalidBookingKey],
          );
          assert.equal(rejectedAppointment.rowCount, 0,
            'a public appointment with a missing or malformed Israeli phone must not be created');
        }

        // Availability must exclude an already-reserved slot, and rescheduling into
        // that slot must return the specific slot_taken conflict.
        const occupiedDate = new Date(Date.now() + 62 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const occupiedSlot = occupiedDate + 'T12:00';
        const businessTimezone = 'Asia/Jerusalem';
        await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_id, service_name, customer_phone, customer_phone_encrypted,
              customer_language, start_at, end_at, source, status)
           VALUES ($1, $2, 'Occupied slot integration service', NULL, $3, 'he',
                   ($4::timestamp AT TIME ZONE $5),
                   (($4::timestamp AT TIME ZONE $5) + interval '30 minutes'), 'website', 'reserved')`,
          [provisioned!.id, smsIndependenceService.rows[0].id,
            encryptCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
            occupiedSlot, businessTimezone],
        );
        const availabilityItems = `${smsIndependenceService.rows[0].id}:1`;
        const dailyAvailability = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${occupiedDate}&items=${availabilityItems}`,
        });
        assert.equal(dailyAvailability.statusCode, 200, dailyAvailability.body);
        assert.ok(!dailyAvailability.json().slots.includes('12:00'),
          'daily availability must not offer a slot occupied by another reserved appointment');
        const rescheduleIntoOccupiedSlot = await createSmsIndependenceAppointment(63);
        const occupiedSlotUpdate = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${rescheduleIntoOccupiedSlot.token}/update`,
          payload: { start_at: occupiedSlot },
        });
        assert.equal(occupiedSlotUpdate.statusCode, 409, occupiedSlotUpdate.body);
        assert.equal(occupiedSlotUpdate.json().error, 'slot_taken');


        // Duration-grid integration: different service lengths must receive independent
        // availability, and a committed booking must remove only overlapping options.
        const durationServices = await tenantDb.query(
          `INSERT INTO public.products
             (tenant_id, kind, name, appointment_duration_minutes, appointment_buffer_minutes, is_active)
           VALUES
             ($1, 'service', '45-minute integration service', 45, 0, true),
             ($1, 'service', '60-minute plus buffer integration service', 60, 5, true)
           RETURNING id, name, appointment_duration_minutes, appointment_buffer_minutes`,
          [provisioned!.id],
        );
        const service45Id = durationServices.rows.find((row) => row.appointment_duration_minutes === 45)!.id as string;
        const service60BufferId = durationServices.rows.find((row) => row.appointment_duration_minutes === 60)!.id as string;
        const durationTestDate = new Date(Date.now() + 80 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const insertBusyAppointment = async (start: string, duration: number, buffer: number, serviceId: string) => {
          const end = new Date(new Date(start + ':00Z').getTime() + duration * 60_000);
          return tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_id, service_name, customer_phone, customer_phone_encrypted,
                customer_language, start_at, end_at, appointment_buffer_minutes_snapshot, source, status)
             VALUES ($1, $2, 'Duration-grid blocker', NULL, $3, 'he',
                     ($4::timestamp AT TIME ZONE $5), ($6::timestamp AT TIME ZONE $5),
                     $7, 'manual', 'reserved')
             RETURNING id`,
            [provisioned!.id, serviceId,
              encryptCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
              start, businessTimezone, end.toISOString().slice(0, 16).replace('T', 'T'), buffer],
          );
        };

        // An earlier one-hour appointment leaves a free window beginning at 14:50.
        await insertBusyAppointment(durationTestDate + 'T13:50', 60, 0, service45Id);
        const beforeMixedBooking = await app.inject({
            remoteAddress: '127.0.1.1',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service45Id}:1`,
        });
        assert.equal(beforeMixedBooking.statusCode, 200, beforeMixedBooking.body);
        assert.ok(beforeMixedBooking.json().slots.includes('14:50'));
        assert.ok(beforeMixedBooking.json().slots.includes('15:35'));

        const mixedDurationBookingKey = randomUUID();
        const mixedDurationBooking = await app.inject({
          remoteAddress: '127.0.0.10',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: service45Id, quantity: 1 }],
            appointment_at: durationTestDate + 'T15:35',
            idempotency_key: mixedDurationBookingKey,
          },
        });
        assert.equal(mixedDurationBooking.statusCode, 201, mixedDurationBooking.body);

        const shortServiceAvailability = await app.inject({
            remoteAddress: '127.0.1.2',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service45Id}:1`,
        });
        const longServiceAvailability = await app.inject({
            remoteAddress: '127.0.1.3',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service60BufferId}:1`,
        });
        assert.equal(shortServiceAvailability.statusCode, 200, shortServiceAvailability.body);
        assert.equal(longServiceAvailability.statusCode, 200, longServiceAvailability.body);
        assert.ok(shortServiceAvailability.json().slots.includes('14:50'),
          'the 45-minute service can still use the 45-minute gap before the next appointment');
        assert.ok(!longServiceAvailability.json().slots.includes('14:50'),
          'the 60-minute service plus its 5-minute buffer must not be offered in a 45-minute gap');
        assert.ok(!longServiceAvailability.json().slots.includes('15:55'),
          'the 60-minute service plus buffer must not overlap the 15:35–16:20 appointment');
        const mixedBookingRow = await tenantDb.query(
          'SELECT id FROM public.appointments WHERE idempotency_key = $1',
          [mixedDurationBookingKey],
        );
        assert.equal(mixedBookingRow.rowCount, 1);

        // Cancellation releases the occupied interval, so the longer service can use
        // the previously unavailable 14:50 start again.
        const cancelMixedBooking = await app.inject({
            remoteAddress: '127.0.1.4',
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${mixedBookingRow.rows[0].id}`,
          headers: manageHeaders,
          payload: { status: 'cancelled', notify_customer: false },
        });
        assert.equal(cancelMixedBooking.statusCode, 200, cancelMixedBooking.body);
        const longServiceAfterCancel = await app.inject({
            remoteAddress: '127.0.1.5',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service60BufferId}:1`,
        });
        assert.ok(longServiceAfterCancel.json().slots.includes('14:50'),
          'cancelling the 45-minute appointment must release the 14:50 window for a 65-minute reservation');

        // Two clients can see the same initially-free start for different service
        // lengths. The shared tenant advisory lock must allow only one reservation.
        const concurrentDate = new Date(Date.now() + 81 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const concurrentRequests = await Promise.all([
          app.inject({
            remoteAddress: '127.0.0.11',
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: '0501234567',
              items: [{ product_id: service45Id, quantity: 1 }],
              appointment_at: concurrentDate + 'T09:00', idempotency_key: randomUUID(),
            },
          }),
          app.inject({
            remoteAddress: '127.0.0.12',
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: '0501234568',
              items: [{ product_id: service60BufferId, quantity: 1 }],
              appointment_at: concurrentDate + 'T09:00', idempotency_key: randomUUID(),
            },
          }),
        ]);
        assert.equal(concurrentRequests.filter((response) => response.statusCode === 201).length, 1,
          'exactly one concurrent reservation may commit');
        assert.equal(concurrentRequests.filter((response) => response.statusCode === 409 && response.json().error === 'slot_taken').length, 1,
          'the losing overlapping reservation must receive slot_taken');

        // Seller rescheduling may change service duration and buffer, and must snapshot
        // the new service buffer while validating the new generated start.
        const sellerDurationDate = new Date(Date.now() + 83 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const sellerDurationBooking = await app.inject({
          remoteAddress: '127.0.0.13',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: service45Id, quantity: 1 }],
            appointment_at: sellerDurationDate + 'T10:30', idempotency_key: randomUUID(),
          },
        });
        assert.equal(sellerDurationBooking.statusCode, 201, sellerDurationBooking.body);
        const sellerDurationToken = new URL(sellerDurationBooking.json().customer_management_url).pathname.split('/').pop();
        const sellerDurationAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE token_hash = $1',
          [createHash('sha256').update(sellerDurationToken!, 'utf8').digest('hex')],
        );
        const sellerDurationUpdate = await app.inject({
            remoteAddress: '127.0.1.6',
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerDurationAccess.rows[0].appointment_id}`,
          headers: manageHeaders,
          payload: { service_id: service60BufferId, start_at: sellerDurationDate + 'T11:10', notify_customer: false },
        });
        assert.equal(sellerDurationUpdate.statusCode, 200, sellerDurationUpdate.body);
        const sellerDurationSnapshot = await tenantDb.query(
          `SELECT appointment_buffer_minutes_snapshot,
                  to_char(end_at AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS local_end_at
             FROM public.appointments WHERE id = $1`,
          [sellerDurationAccess.rows[0].appointment_id, businessTimezone],
        );
        assert.equal(sellerDurationSnapshot.rows[0].appointment_buffer_minutes_snapshot, 5,
          'changing the service must update the appointment buffer snapshot');
        assert.equal(sellerDurationSnapshot.rows[0].local_end_at, sellerDurationDate + 'T12:10',
          'end_at must remain treatment duration only; the five-minute buffer is stored separately');

        // Customer rescheduling into an occupied range must return the conflict,
        // even when the customer's original appointment is otherwise valid.
        const customerMoveDate = new Date(Date.now() + 82 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const customerMoveBooking = await app.inject({
          remoteAddress: '127.0.0.14',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: service45Id, quantity: 1 }],
            appointment_at: customerMoveDate + 'T09:00', idempotency_key: randomUUID(),
          },
        });
        assert.equal(customerMoveBooking.statusCode, 201, customerMoveBooking.body);
        const customerMoveToken = new URL(customerMoveBooking.json().customer_management_url).pathname.split('/').pop();
        await insertBusyAppointment(customerMoveDate + 'T11:10', 60, 5, service60BufferId);
        const customerMove = await app.inject({
            remoteAddress: '127.0.1.7',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerMoveToken}/update`,
          payload: { start_at: customerMoveDate + 'T11:15' },
        });
        assert.equal(customerMove.statusCode, 409, customerMove.body);
        assert.equal(customerMove.json().error, 'slot_taken',
          'customer rescheduling must not overlap another appointment including its buffer');


        // Waitlist conversion uses the combined service duration and the maximum
        // service buffer, and competes safely with an ordinary public booking.
        const waitlistConversionDate = new Date(Date.now() + 84 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const { customerPhoneLookupHash } = await import('../src/customerPiiCrypto');
        const createDurationWaitlistEntry = async (preferredDate: string, customerPhone: string) => {
          const entry = await tenantDb.query(
            `INSERT INTO public.waitlist_entries
               (tenant_id, customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted,
                customer_phone_lookup_hash, service_ids, service_names, preferred_date, preferred_time,
                note, customer_language, status)
             VALUES ($1, NULL, NULL, $2, $3, $4, ARRAY[$5::uuid], ARRAY['60-minute plus buffer integration service'],
                     $6::date, NULL, NULL, 'he', 'waiting')
             RETURNING id`,
            [provisioned!.id,
              encryptCustomerPii(provisioned!.id, 'waitlist_entries', 'customer_name', null),
              encryptCustomerPii(provisioned!.id, 'waitlist_entries', 'customer_phone', customerPhone),
              customerPhoneLookupHash(provisioned!.id, customerPhone), service60BufferId, preferredDate],
          );
          return entry.rows[0].id as string;
        };
        const waitlistRequestId = await createDurationWaitlistEntry(waitlistConversionDate, '+972501234567');
        const waitlistSchedule = await app.inject({
            remoteAddress: '127.0.1.8',
          method: 'POST',
          url: `/api/manage/${permanentToken}/waitlist/${waitlistRequestId}/schedule`,
          headers: manageHeaders,
          payload: { start_at: waitlistConversionDate + 'T12:15', notify_customer: false },
        });
        assert.equal(waitlistSchedule.statusCode, 201, waitlistSchedule.body);
        const convertedWaitlistAppointment = await tenantDb.query(
          `SELECT a.appointment_buffer_minutes_snapshot,
                  to_char(a.end_at AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS local_end_at,
                  w.status AS waitlist_status
             FROM public.appointments a
             JOIN public.waitlist_entries w ON w.appointment_id = a.id
            WHERE w.id = $1`,
          [waitlistRequestId, businessTimezone],
        );
        assert.equal(convertedWaitlistAppointment.rowCount, 1);
        assert.equal(convertedWaitlistAppointment.rows[0].appointment_buffer_minutes_snapshot, 5);
        assert.equal(convertedWaitlistAppointment.rows[0].local_end_at, waitlistConversionDate + 'T13:15');
        assert.equal(convertedWaitlistAppointment.rows[0].waitlist_status, 'closed');

        const concurrentWaitlistDate = new Date(Date.now() + 85 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const concurrentWaitlistId = await createDurationWaitlistEntry(concurrentWaitlistDate, '+972501234569');
        const waitlistVsPublic = await Promise.all([
          app.inject({
            remoteAddress: '127.0.1.9',
            method: 'POST',
            url: `/api/manage/${permanentToken}/waitlist/${concurrentWaitlistId}/schedule`,
            headers: manageHeaders,
            payload: { start_at: concurrentWaitlistDate + 'T09:00', notify_customer: false },
          }),
          app.inject({
            remoteAddress: '127.0.0.15',
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: '0501234570',
              items: [{ product_id: service45Id, quantity: 1 }],
              appointment_at: concurrentWaitlistDate + 'T09:00', idempotency_key: randomUUID(),
            },
          }),
        ]);
        assert.equal(waitlistVsPublic.filter((response) => response.statusCode === 201).length, 1,
          'only one of waitlist conversion and public booking may reserve the same overlapping time');
        assert.equal(waitlistVsPublic.filter((response) => response.statusCode === 409 && response.json().error === 'slot_taken').length, 1,
          'the losing waitlist/public reservation must receive slot_taken');

        // Public booking must persist a personal management link even when SMS is not authorized.
        await setSmsEntitlement(false);
        const publicBookingDate = new Date(Date.now() + 70 * 24 * 60 * 60 * 1000);
        const publicBookingAt = publicBookingDate.toISOString().slice(0, 10) + 'T12:00';
        const publicBooking = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: smsIndependenceService.rows[0].id, quantity: 1 }],
            appointment_at: publicBookingAt, idempotency_key: randomUUID(),
          },
        });
        assert.equal(publicBooking.statusCode, 201, publicBooking.body);
        const publicBookingBody = publicBooking.json() as { customer_management_url?: string; crm_record_created?: boolean };
        assert.ok(publicBookingBody.customer_management_url, 'personal management link must be returned even without SMS entitlement');
        assert.equal(publicBookingBody.crm_record_created, false, 'calendar booking must never create a CRM inquiry');
        assert.equal('sms_preview' in publicBookingBody, false, 'public booking must never return a legacy SMS preview to the customer');
        const publicManagementToken = new URL(publicBookingBody.customer_management_url!).pathname.split('/').pop();
        assert.ok(publicManagementToken);
        const publicManagementPage = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}`,
        });
        assert.equal(publicManagementPage.statusCode, 200, publicManagementPage.body);
        const publicRescheduleAt = new Date(Date.now() + 71 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const publicReschedule = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}/update`,
          payload: { start_at: publicRescheduleAt },
        });
        assert.equal(publicReschedule.statusCode, 200, publicReschedule.body);
        const publicManagementAfterUpdate = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}`,
        });
        assert.equal(publicManagementAfterUpdate.statusCode, 200,
          'the same personal link must remain active after rescheduling without SMS: ' + publicManagementAfterUpdate.body);
        const publicAccessLifecycle = await tenantDb.query(
          `SELECT c.revoked_at, c.expires_at, a.end_at
             FROM public.customer_appointment_access c
             JOIN public.appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
            WHERE c.tenant_id = $1 AND c.token_hash = $2`,
          [provisioned.id, createHash('sha256').update(publicManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(publicAccessLifecycle.rowCount, 1);
        assert.equal(publicAccessLifecycle.rows[0].revoked_at, null,
          'customer self-rescheduling must not revoke the active management token');
        assert.equal(
          new Date(publicAccessLifecycle.rows[0].expires_at).getTime(),
          new Date(publicAccessLifecycle.rows[0].end_at).getTime() + 90 * 24 * 60 * 60 * 1000,
          'customer self-rescheduling must extend the active token to 90 days after the new appointment end',
        );
        const publicAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE tenant_id = $1 AND token_hash = $2',
          [provisioned.id, createHash('sha256').update(publicManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(publicAccess.rowCount, 1, 'personal link token must be stored independently of SMS');
        const publicBookingLeadLink = await tenantDb.query('SELECT lead_id FROM public.appointments WHERE id = $1', [publicAccess.rows[0].appointment_id]);
        assert.equal(publicBookingLeadLink.rows[0].lead_id, null, 'new website calendar bookings must have no CRM link');
        const publicBookingOutbox = await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_confirmation' AND channel = 'sms'",
          [publicAccess.rows[0].appointment_id],
        );
        assert.equal(Number(publicBookingOutbox.rows[0].n), 0,
          'public booking without entitlement must not create an SMS Outbox row');

        // Seller-created appointments also get a personal link even when SMS is disabled.
        const manualBookingAt = new Date(Date.now() + 65 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const manualBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: {
            service_id: smsIndependenceService.rows[0].id,
            customer_phone: '0501234567',
            start_at: manualBookingAt,
          },
        });
        assert.equal(manualBooking.statusCode, 201, manualBooking.body);
        const manualBookingBody = manualBooking.json() as { id: string; customer_management_url?: string };
        assert.ok(manualBookingBody.customer_management_url,
          'seller-created appointment must return a management link independently of SMS');
        const manualBookingLeadLink = await tenantDb.query('SELECT lead_id FROM public.appointments WHERE id = $1', [manualBookingBody.id]);
        assert.equal(manualBookingLeadLink.rows[0].lead_id, null, 'manual calendar appointments must not be linked to CRM');
        const manualManagementToken = new URL(manualBookingBody.customer_management_url!).pathname.split('/').pop();
        const manualAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE token_hash = $1',
          [createHash('sha256').update(manualManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(manualAccess.rowCount, 1);
        assert.equal(await smsOutboxCount(manualBookingBody.id), 0,
          'seller-created appointment without SMS entitlement must not create an SMS Outbox row');

        // Route-level positive path: an authorized seller booking must enqueue,
        // relay and complete internal preparation without a real provider call.
        const routePlanCheck = await pool.query(
          `SELECT COALESCE(plan_code, 'standard') AS plan_code
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisioned.id],
        );
        const routePlanCode = routePlanCheck.rows[0]?.plan_code ?? 'standard';
        const routeOriginalPlan = await pool.query(
          `SELECT enabled, monthly_limit FROM public.platform_communication_plan_limits
            WHERE plan_code = $1 AND channel = 'sms'`,
          [routePlanCode],
        );
        const routeOriginalSubscription = await pool.query(
          `SELECT status, trial_ends_at, current_period_ends_at
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisioned.id],
        );
        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = true, monthly_limit = 1000, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [routePlanCode],
        );
        await pool.query(
          `UPDATE public.platform_subscriptions
              SET status = 'active', current_period_ends_at = now() + interval '30 days'
            WHERE tenant_id = $1`,
          [provisioned.id],
        );
        await setSmsEntitlement(true);
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET channel = 'sms', enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND event_type IN ('appointment_confirmation', 'appointment_updated')`,
          [provisioned.id],
        );

        // Authorized public booking must use the same outbox -> central queue
        // -> preparation worker path as seller-created appointments.
        const publicSmsBookingAt = new Date(Date.now() + 74 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const publicSmsBooking = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: smsIndependenceService.rows[0].id, quantity: 1 }],
            appointment_at: publicSmsBookingAt, idempotency_key: randomUUID(),
          },
        });
        assert.equal(publicSmsBooking.statusCode, 201, publicSmsBooking.body);
        const publicSmsBookingBody = publicSmsBooking.json() as { customer_management_url?: string; crm_record_created?: boolean };
        assert.equal('sms_preview' in publicSmsBookingBody, false,
          'authorized public booking must also keep internal SMS content out of the customer response');
        assert.ok(publicSmsBookingBody.customer_management_url);
        assert.equal(publicSmsBookingBody.crm_record_created, false, 'calendar bookings remain outside CRM even when service CRM is enabled');
        const publicSmsManagementToken = new URL(publicSmsBookingBody.customer_management_url!).pathname.split('/').pop();
        const publicSmsAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE token_hash = $1',
          [createHash('sha256').update(publicSmsManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(publicSmsAccess.rowCount, 1);
        const publicSmsLeadLink = await tenantDb.query('SELECT lead_id FROM public.appointments WHERE id = $1', [publicSmsAccess.rows[0].appointment_id]);
        assert.equal(publicSmsLeadLink.rows[0].lead_id, null, 'SMS-enabled calendar booking must still have no CRM link');
        const publicSmsOutbox = await tenantDb.query(
          `SELECT id, status FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_confirmation' AND channel = 'sms'`,
          [publicSmsAccess.rows[0].appointment_id],
        );
        assert.equal(publicSmsOutbox.rowCount, 1, 'authorized public booking must create one confirmation event');
        const { dispatchCommunicationOutboxAfterCommit: dispatchPublicBooking } = await import('../src/communicationQueue');
        await dispatchPublicBooking(provisioned.id);
        let publicSmsStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query('SELECT status FROM public.communication_outbox WHERE id = $1', [publicSmsOutbox.rows[0].id]);
          publicSmsStatus = state.rows[0]?.status ?? '';
          if (publicSmsStatus === 'ready_for_provider' || publicSmsStatus === 'blocked' || publicSmsStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(publicSmsStatus, 'ready_for_provider',
          'authorized public booking must relay and simulate its confirmation without a provider');

        // Customer-initiated rescheduling must not enqueue a paid SMS, even
        // when the business has SMS entitlement and the event preference is enabled.
        const customerRescheduleWithSmsEnabled = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}/update`,
          payload: { start_at: new Date(Date.now() + 72 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00' },
        });
        assert.equal(customerRescheduleWithSmsEnabled.statusCode, 200, customerRescheduleWithSmsEnabled.body);
        const customerUpdateSms = await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type IN ('appointment_updated', 'appointment_updated_by_business') AND channel = 'sms'`,
          [publicAccess.rows[0].appointment_id],
        );
        assert.equal(Number(customerUpdateSms.rows[0].n), 0,
          'customer self-rescheduling must not consume SMS quota or create an SMS outbox event');

        // Customer cancellation is silent and never updates CRM, even for legacy linked rows.
        const customerAppointmentBeforeCancel = await tenantDb.query(
          'SELECT lead_id FROM public.appointments WHERE id = $1',
          [publicAccess.rows[0].appointment_id],
        );
        if (customerAppointmentBeforeCancel.rows[0]?.lead_id) {
          await tenantDb.query(
            'INSERT INTO public.lead_notes (tenant_id, lead_id, body) VALUES ($1, $2, $3)',
            [provisioned.id, customerAppointmentBeforeCancel.rows[0].lead_id, 'preserve customer cancellation notes'],
          );
        }
        const customerCancelWithSmsEnabled = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}/cancel`,
        });
        assert.equal(customerCancelWithSmsEnabled.statusCode, 200, customerCancelWithSmsEnabled.body);
        const customerCancelSms = await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_cancelled' AND channel = 'sms'`,
          [publicAccess.rows[0].appointment_id],
        );
        assert.equal(Number(customerCancelSms.rows[0].n), 0,
          'customer self-cancellation must not enqueue an SMS');
        if (customerAppointmentBeforeCancel.rows[0]?.lead_id) {
          const cancelledLead = await tenantDb.query(
            'SELECT status FROM public.leads WHERE id = $1',
            [customerAppointmentBeforeCancel.rows[0].lead_id],
          );
          const preservedLeadNotes = await tenantDb.query(
            'SELECT body FROM public.lead_notes WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 1',
            [customerAppointmentBeforeCancel.rows[0].lead_id],
          );
          assert.equal(cancelledLead.rows[0]?.status, 'customer_cancelled');
          assert.equal(preservedLeadNotes.rows[0]?.body, 'preserve customer cancellation notes');
        }

        const routeBookingAt = new Date(Date.now() + 68 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const routeBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: {
            service_id: smsIndependenceService.rows[0].id,
            customer_phone: '0501234567',
            start_at: routeBookingAt,
            notify_customer: true,
          },
        });
        assert.equal(routeBooking.statusCode, 201, routeBooking.body);
        const routeAppointment = routeBooking.json() as { id: string };
        const routeReadyOutboxCreated = await tenantDb.query(
          `SELECT status, quota_units, provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
            ORDER BY created_at DESC LIMIT 1`,
          [routeAppointment.id],
        );
        assert.equal(routeReadyOutboxCreated.rowCount, 1,
          'authorized seller booking must persist a communication event before relay');
        const { dispatchCommunicationOutboxAfterCommit } = await import('../src/communicationQueue');
        await dispatchCommunicationOutboxAfterCommit(provisioned.id);
        let routeReadyStatus = '';
        let routeCommunicationError = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status, last_error_code FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
              ORDER BY created_at DESC LIMIT 1`,
            [routeAppointment.id],
          );
          routeReadyStatus = state.rows[0]?.status ?? '';
          routeCommunicationError = state.rows[0]?.last_error_code ?? '';
          if (routeReadyStatus === 'ready_for_provider' || routeReadyStatus === 'blocked' || routeReadyStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(routeReadyStatus, 'ready_for_provider',
          'seller booking route must relay and prepare the authorized confirmation; last error: ' + routeCommunicationError);
        const routeReadyOutbox = await tenantDb.query(
          `SELECT billable_units, provider_quota_units_reserved, provider_quota_units_consumed,
                  provider_status, provider_billed_units
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
            ORDER BY created_at DESC LIMIT 1`,
          [routeAppointment.id],
        );
        assert.ok(Number(routeReadyOutbox.rows[0].billable_units) > 1,
          'Hebrew confirmation with a management link must be allowed to span multiple SMS segments');
        assert.equal(routeReadyOutbox.rows[0].provider_status, null);
        assert.equal(
          Number(routeReadyOutbox.rows[0].provider_quota_units_reserved),
          Number(routeReadyOutbox.rows[0].billable_units),
          'BTime quota must reserve the exact measured number of SMS segments until provider sent/delivered confirmation',
        );
        assert.equal(Number(routeReadyOutbox.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(routeReadyOutbox.rows[0].provider_billed_units), 0);

        // Per-action opt-out: manual creation still creates the appointment and
        // personal link, but must not create an Outbox row when notify_customer=false.
        const manualSilentAt = new Date(Date.now() + 72 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const manualSilent = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: { service_id: smsIndependenceService.rows[0].id, customer_phone: '0501234567', start_at: manualSilentAt },
        });
        assert.equal(manualSilent.statusCode, 201, manualSilent.body);
        const manualSilentId = manualSilent.json().id as string;
        assert.ok(manualSilent.json().customer_management_url, 'notification opt-out must not suppress the personal management link');
        assert.equal(await smsOutboxCount(manualSilentId), 0, 'manual appointment creation with notify_customer=false must not create Outbox');

        // The same one-action override must suppress a seller cancellation only,
        // without changing the appointment state or the global SMS preference.
        const silentCancel = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${manualSilentId}`,
          headers: manageHeaders,
          payload: { status: 'cancelled', notify_customer: false },
        });
        assert.equal(silentCancel.statusCode, 200, silentCancel.body);
        const silentCancelState = await tenantDb.query('SELECT status FROM public.appointments WHERE id = $1', [manualSilentId]);
        assert.equal(silentCancelState.rows[0]?.status, 'cancelled');
        assert.equal(await smsOutboxCount(manualSilentId), 0, 'seller cancellation with notify_customer=false must not create Outbox');

        // DELETE is also a seller cancellation path and must honor the same override.
        const silentDeleteAt = new Date(Date.now() + 73 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const silentDeleteBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: { service_id: smsIndependenceService.rows[0].id, customer_phone: '0501234567', start_at: silentDeleteAt, notify_customer: false },
        });
        assert.equal(silentDeleteBooking.statusCode, 201, silentDeleteBooking.body);
        const silentDeleteId = silentDeleteBooking.json().id as string;
        const silentDelete = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${silentDeleteId}`,
          headers: manageHeaders,
          payload: { notify_customer: false },
        });
        assert.equal(silentDelete.statusCode, 204, silentDelete.body);
        assert.equal(await smsOutboxCount(silentDeleteId), 0, 'appointment DELETE with notify_customer=false must not create cancellation Outbox');
        const silentDeleteEvent = await tenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE idempotency_key = $1',
          ['appointment:' + silentDeleteId + ':appointment_cancelled:deleted'],
        );
        assert.equal(Number(silentDeleteEvent.rows[0].n), 0,
          'deleted appointment must not leave a cancellation Outbox row with its foreign key nulled');

        // Waitlist conversion must use the same central queue and provider-ready path.
        const waitlistDate = new Date(Date.now() + 67 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const waitlistCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Waitlist Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: waitlistDate,
            language: 'he',
          },
        });
        assert.equal(waitlistCreated.statusCode, 201, waitlistCreated.body);
        const waitlistEntryId = waitlistCreated.json().id as string;
        const waitlistScheduled = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/waitlist/${waitlistEntryId}/schedule`,
          headers: manageHeaders,
          payload: { start_at: waitlistDate + 'T14:00' },
        });
        assert.equal(waitlistScheduled.statusCode, 201, waitlistScheduled.body);
        const waitlistAppointmentId = waitlistScheduled.json().id as string;
        let waitlistReadyStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
              ORDER BY created_at DESC LIMIT 1`,
            [waitlistAppointmentId],
          );
          waitlistReadyStatus = state.rows[0]?.status ?? '';
          if (waitlistReadyStatus === 'ready_for_provider' || waitlistReadyStatus === 'blocked' || waitlistReadyStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(waitlistReadyStatus, 'ready_for_provider',
          'waitlist conversion must enqueue and simulate its appointment confirmation');
        const waitlistAppointmentLeadLink = await tenantDb.query(
          'SELECT lead_id FROM public.appointments WHERE id = $1',
          [waitlistAppointmentId],
        );
        assert.equal(waitlistAppointmentLeadLink.rows[0].lead_id, null,
          'appointments converted from waitlist must not be linked to CRM');

        // Waitlist scheduling with a per-action opt-out must still create and
        // reserve the appointment and its management link, without an SMS row.
        const silentScheduleDate = new Date(Date.now() + 74 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const silentScheduleRequest = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Silent Schedule Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: silentScheduleDate,
            language: 'he',
          },
        });
        assert.equal(silentScheduleRequest.statusCode, 201, silentScheduleRequest.body);
        const silentScheduleEntryId = silentScheduleRequest.json().id as string;
        const silentSchedule = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/waitlist/${silentScheduleEntryId}/schedule`,
          headers: manageHeaders,
          payload: { start_at: silentScheduleDate + 'T14:00', notify_customer: false },
        });
        assert.equal(silentSchedule.statusCode, 201, silentSchedule.body);
        const silentScheduleAppointmentId = silentSchedule.json().id as string;
        const silentScheduleLeadLink = await tenantDb.query(
          'SELECT lead_id FROM public.waitlist_entries WHERE id = $1',
          [silentScheduleEntryId],
        );
        assert.equal(silentScheduleLeadLink.rows[0].lead_id, null,
          'new waitlist requests must remain independent from CRM');
        assert.ok(silentSchedule.json().customer_management_url,
          'waitlist scheduling opt-out must not suppress the appointment management link');
        assert.equal(await smsOutboxCount(silentScheduleAppointmentId), 0,
          'waitlist scheduling with notify_customer=false must not create a confirmation Outbox row');

        // Seller rejection of a request that was not scheduled sends one
        // dedicated event, without inventing an appointment or management link.
        const rejectedWaitlistDate = new Date(Date.now() + 66 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const rejectedWaitlistCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Rejected Waitlist Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: rejectedWaitlistDate,
            language: 'he',
          },
        });
        assert.equal(rejectedWaitlistCreated.statusCode, 201, rejectedWaitlistCreated.body);
        const rejectedWaitlistId = rejectedWaitlistCreated.json().id as string;
        const rejectedWaitlistResponse = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/waitlist/${rejectedWaitlistId}`,
          headers: manageHeaders,
          payload: { status: 'rejected' },
        });
        assert.equal(rejectedWaitlistResponse.statusCode, 200, rejectedWaitlistResponse.body);
        const rejectionEventKey = 'waitlist:' + rejectedWaitlistId + ':waitlist_rejected';
        const rejectionEvent = await tenantDb.query(
          `SELECT id, appointment_id, status, management_url
             FROM public.communication_outbox
            WHERE idempotency_key = $1 AND event_type = 'waitlist_rejected'`,
          [rejectionEventKey],
        );
        assert.equal(rejectionEvent.rowCount, 1, 'seller rejection must create one idempotent waitlist notification');
        assert.equal(rejectionEvent.rows[0].appointment_id, null, 'waitlist rejection must not create or reference an appointment');
        assert.equal(rejectionEvent.rows[0].management_url, null, 'waitlist rejection must not include an appointment management link');
        await dispatchCommunicationOutboxAfterCommit(provisioned.id);
        let waitlistRejectionReadyStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox WHERE id = $1`,
            [rejectionEvent.rows[0].id],
          );
          waitlistRejectionReadyStatus = state.rows[0]?.status ?? '';
          if (waitlistRejectionReadyStatus === 'ready_for_provider' || waitlistRejectionReadyStatus === 'blocked' || waitlistRejectionReadyStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(waitlistRejectionReadyStatus, 'ready_for_provider',
          'authorized waitlist rejection must use the central communication preparation worker');

        // Disabling only the rejection preference must never prevent the
        // seller from rejecting a pending waitlist request.
        const silentWaitlistDate = new Date(Date.now() + 65 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const silentWaitlistCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Silent Waitlist Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: silentWaitlistDate,
            language: 'he',
          },
        });
        assert.equal(silentWaitlistCreated.statusCode, 201, silentWaitlistCreated.body);
        const silentWaitlistId = silentWaitlistCreated.json().id as string;
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = false, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'waitlist_rejected'`,
          [provisioned.id],
        );
        const silentWaitlistRejected = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/waitlist/${silentWaitlistId}`,
          headers: manageHeaders,
          payload: { status: 'rejected' },
        });
        assert.equal(silentWaitlistRejected.statusCode, 200,
          'waitlist rejection must succeed even when its SMS preference is disabled: ' + silentWaitlistRejected.body);
        const silentRejectionEvent = await tenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE idempotency_key = $1',
          ['waitlist:' + silentWaitlistId + ':waitlist_rejected'],
        );
        assert.equal(Number(silentRejectionEvent.rows[0].n), 0,
          'disabled waitlist rejection SMS must not create an outbox event');
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'waitlist_rejected'`,
          [provisioned.id],
        );

        // Even with global preference, entitlement and quota enabled, the
        // one-action opt-out on a rejection must leave the status update intact.
        const silentRejectedDate = new Date(Date.now() + 75 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const silentRejectedCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Silent Rejection Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: silentRejectedDate,
            language: 'he',
          },
        });
        assert.equal(silentRejectedCreated.statusCode, 201, silentRejectedCreated.body);
        const silentRejectedId = silentRejectedCreated.json().id as string;
        const silentRejectedResponse = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/waitlist/${silentRejectedId}`,
          headers: manageHeaders,
          payload: { status: 'rejected', notify_customer: false },
        });
        assert.equal(silentRejectedResponse.statusCode, 200, silentRejectedResponse.body);
        assert.equal(silentRejectedResponse.json().status, 'rejected');
        const silentRejectedOutbox = await tenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE idempotency_key = $1',
          ['waitlist:' + silentRejectedId + ':waitlist_rejected'],
        );
        assert.equal(Number(silentRejectedOutbox.rows[0].n), 0,
          'waitlist rejection with notify_customer=false must not create an Outbox row');

        // Seller-initiated changes still notify the customer, using a compact
        // business-attributed template; seller cancellation also stays queued.
        const sellerUpdateAt = new Date(Date.now() + 69 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T13:00';
        const sellerUpdate = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${routeAppointment.id}`,
          headers: manageHeaders,
          payload: { start_at: sellerUpdateAt, notify_customer: true },
        });
        assert.equal(sellerUpdate.statusCode, 200, sellerUpdate.body);
        let sellerUpdateStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'
              ORDER BY created_at DESC LIMIT 1`,
            [routeAppointment.id],
          );
          sellerUpdateStatus = state.rows[0]?.status ?? '';
          if (sellerUpdateStatus === 'ready_for_provider' || sellerUpdateStatus === 'blocked' || sellerUpdateStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(sellerUpdateStatus, 'ready_for_provider',
          'seller-initiated appointment update must enqueue and prepare a compact notification');
        const sellerUpdateOutbox = await tenantDb.query(
          `SELECT billable_units, provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'
            ORDER BY created_at DESC LIMIT 1`,
          [routeAppointment.id],
        );
        assert.equal(Number(sellerUpdateOutbox.rows[0].billable_units), 1,
          'compact seller update should fit one Hebrew SMS segment for this fixture');
        assert.equal(Number(sellerUpdateOutbox.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(sellerUpdateOutbox.rows[0].provider_quota_units_consumed), 0);

        // A seller can suppress exactly one update even after the global preference
        // and platform entitlement have allowed earlier messages for this appointment.
        const updateCountBeforeOptOut = Number((await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'`,
          [routeAppointment.id],
        )).rows[0].n);
        const silentSellerUpdateAt = new Date(Date.now() + 69 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T14:00';
        const silentSellerUpdate = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${routeAppointment.id}`,
          headers: manageHeaders,
          payload: { start_at: silentSellerUpdateAt, notify_customer: false },
        });
        assert.equal(silentSellerUpdate.statusCode, 200, silentSellerUpdate.body);
        const updateCountAfterOptOut = Number((await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'`,
          [routeAppointment.id],
        )).rows[0].n);
        assert.equal(updateCountAfterOptOut, updateCountBeforeOptOut,
          'seller update with notify_customer=false must preserve the update and not create a second Outbox row');

        const sellerCancelNotificationResponse = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${routeAppointment.id}`,
          headers: manageHeaders,
          payload: { status: 'cancelled', notify_customer: true },
        });
        assert.equal(sellerCancelNotificationResponse.statusCode, 200, sellerCancelNotificationResponse.body);
        let sellerCancelStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_cancelled'
              ORDER BY created_at DESC LIMIT 1`,
            [routeAppointment.id],
          );
          sellerCancelStatus = state.rows[0]?.status ?? '';
          if (sellerCancelStatus === 'ready_for_provider' || sellerCancelStatus === 'blocked' || sellerCancelStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(sellerCancelStatus, 'ready_for_provider',
          'seller cancellation must enqueue and simulate a cancellation notification');

        const deleteBookingAt = new Date(Date.now() + 70 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const deleteBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: {
            service_id: smsIndependenceService.rows[0].id,
            customer_phone: '0501234567',
            start_at: deleteBookingAt,
          },
        });
        assert.equal(deleteBooking.statusCode, 201, deleteBooking.body);
        const deleteAppointmentId = deleteBooking.json().id as string;
        const deleteAppointmentBefore = await tenantDb.query(
          'SELECT status, customer_phone_encrypted FROM public.appointments WHERE id = $1',
          [deleteAppointmentId],
        );
        assert.equal(deleteAppointmentBefore.rows[0]?.status, 'reserved');
        assert.ok(deleteAppointmentBefore.rows[0]?.customer_phone_encrypted,
          'seller-created appointment must retain its encrypted customer phone before deletion');
        const { decryptCustomerPii } = await import('../src/customerPiiCrypto');
        assert.equal(
          decryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', deleteAppointmentBefore.rows[0].customer_phone_encrypted),
          '+972501234567',
          'seller delete path must be able to decrypt the stored callback phone',
        );
        const cancellationPreference = await tenantDb.query(
          `SELECT channel, enabled FROM public.customer_communication_preferences
            WHERE tenant_id = $1 AND event_type = 'appointment_cancelled'`,
          [provisioned.id],
        );
        assert.equal(cancellationPreference.rows[0]?.channel, 'sms');
        assert.equal(cancellationPreference.rows[0]?.enabled, true);
        const deleteAppointment = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${deleteAppointmentId}`,
          headers: manageHeaders,
          payload: { notify_customer: true },
        });
        assert.equal(deleteAppointment.statusCode, 204, deleteAppointment.body);
        let deleteCancellationStatus = '';
        let deleteCancellationIdempotencyKey = '';
        let deleteCancellationAppointmentId: string | null | undefined;
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status, idempotency_key, appointment_id FROM public.communication_outbox
              WHERE event_type = 'appointment_cancelled'
                AND idempotency_key = $1
              ORDER BY created_at DESC LIMIT 1`,
            [`appointment:${deleteAppointmentId}:appointment_cancelled:deleted`],
          );
          deleteCancellationStatus = state.rows[0]?.status ?? '';
          deleteCancellationIdempotencyKey = state.rows[0]?.idempotency_key ?? '';
          deleteCancellationAppointmentId = state.rows[0]?.appointment_id;
          if (deleteCancellationStatus === 'ready_for_provider' || deleteCancellationStatus === 'blocked' || deleteCancellationStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (!deleteCancellationStatus) {
          const recentOutbox = await tenantDb.query(
            `SELECT appointment_id, event_type, status, idempotency_key, billable_units
               FROM public.communication_outbox ORDER BY created_at DESC LIMIT 10`,
          );
          assert.fail('delete cancellation outbox row missing; recent rows: ' + JSON.stringify(recentOutbox.rows));
        }
        assert.equal(deleteCancellationStatus, 'ready_for_provider',
          'deleting a reserved seller appointment must queue a cancellation notification');
        assert.equal(deleteCancellationIdempotencyKey,
          `appointment:${deleteAppointmentId}:appointment_cancelled:deleted`,
          'delete cancellation must retain its deterministic event key after the appointment row is removed');
        assert.equal(deleteCancellationAppointmentId, null,
          'the outbox must retain the message while releasing its foreign key to the deleted appointment');

        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = $2, monthly_limit = $3, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [routePlanCode, routeOriginalPlan.rows[0]?.enabled ?? false, routeOriginalPlan.rows[0]?.monthly_limit ?? null],
        );
        if (routeOriginalSubscription.rows[0]) {
          await pool.query(
            `UPDATE public.platform_subscriptions
                SET status = $2, trial_ends_at = $3, current_period_ends_at = $4
              WHERE tenant_id = $1`,
            [provisioned.id, routeOriginalSubscription.rows[0].status,
             routeOriginalSubscription.rows[0].trial_ends_at, routeOriginalSubscription.rows[0].current_period_ends_at],
          );
        }
        await setSmsEntitlement(false);

        // No entitlement: customer rescheduling and cancellation both succeed, with no SMS row.
        await setSmsEntitlement(false);
        const customerLifecycle = await createSmsIndependenceAppointment(35);
        const customerRescheduleAt = new Date(Date.now() + 36 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const customerReschedule = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerLifecycle.token}/update`,
          payload: { start_at: customerRescheduleAt },
        });
        assert.equal(customerReschedule.statusCode, 200, customerReschedule.body);
        assert.equal(await smsOutboxCount(customerLifecycle.id), 0,
          'customer rescheduling must not require an SMS entitlement or create an SMS preview');
        const customerCancel = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerLifecycle.token}/cancel`,
        });
        assert.equal(customerCancel.statusCode, 200, customerCancel.body);
        const customerLifecycleStatus = await tenantDb.query(
          'SELECT status FROM public.appointments WHERE id = $1', [customerLifecycle.id],
        );
        assert.equal(customerLifecycleStatus.rows[0].status, 'cancelled');
        assert.equal(await smsOutboxCount(customerLifecycle.id), 0,
          'customer cancellation must not require an SMS entitlement or create an SMS preview');

        // Entitlement on but no plan quota/add-on: rescheduling must still succeed silently.
        await setSmsEntitlement(true);
        const zeroQuotaLifecycle = await createSmsIndependenceAppointment(40);
        const zeroQuotaRescheduleAt = new Date(Date.now() + 41 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T13:00';
        const zeroQuotaReschedule = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${zeroQuotaLifecycle.token}/update`,
          payload: { start_at: zeroQuotaRescheduleAt },
        });
        assert.equal(zeroQuotaReschedule.statusCode, 200, zeroQuotaReschedule.body);
        assert.equal(await smsOutboxCount(zeroQuotaLifecycle.id), 0,
          'zero monthly SMS quota must not prevent customer rescheduling or create an SMS preview');

        // A seller may disable only the update event even when platform entitlement and quota exist.
        const smsPlan = await pool.query(
          'SELECT plan_code FROM public.platform_subscriptions WHERE tenant_id = $1',
          [provisioned!.id],
        );
        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = true, monthly_limit = 100, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [smsPlan.rows[0].plan_code],
        );
        await setSmsEntitlement(true);
        await tenantDb.query(
          'UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = \'appointment_updated\' AND channel = \'sms\'',
          [provisioned.id],
        );
        const sellerPreferenceLifecycle = await createSmsIndependenceAppointment(43);
        const sellerPreferenceRescheduleAt = new Date(Date.now() + 44 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T13:30';
        const sellerPreferenceReschedule = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerPreferenceLifecycle.id}`,
          headers: manageHeaders,
          payload: { start_at: sellerPreferenceRescheduleAt },
        });
        assert.equal(sellerPreferenceReschedule.statusCode, 200, sellerPreferenceReschedule.body);
        assert.equal(await smsOutboxCount(sellerPreferenceLifecycle.id), 0,
          'a disabled seller SMS event preference must not create an Outbox row even with platform quota available');
        await tenantDb.query(
          'UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = $1 AND event_type = \'appointment_updated\' AND channel = \'sms\'',
          [provisioned.id],
        );

        // Seller update and cancellation also remain available without SMS entitlement.
        await setSmsEntitlement(false);
        const sellerLifecycle = await createSmsIndependenceAppointment(45);
        const sellerRescheduleAt = new Date(Date.now() + 46 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T14:00';
        const sellerReschedule = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerLifecycle.id}`,
          headers: manageHeaders,
          payload: { start_at: sellerRescheduleAt },
        });
        assert.equal(sellerReschedule.statusCode, 200, sellerReschedule.body);
        const sellerAccessAfterReschedule = await tenantDb.query(
          `SELECT c.revoked_at, c.expires_at, a.end_at
             FROM public.customer_appointment_access c
             JOIN public.appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
            WHERE c.tenant_id = $1 AND c.appointment_id = $2`,
          [provisioned.id, sellerLifecycle.id],
        );
        assert.equal(sellerAccessAfterReschedule.rowCount, 1);
        assert.equal(sellerAccessAfterReschedule.rows[0].revoked_at, null,
          'seller rescheduling must keep the existing customer management token active');
        assert.equal(
          new Date(sellerAccessAfterReschedule.rows[0].expires_at).getTime(),
          new Date(sellerAccessAfterReschedule.rows[0].end_at).getTime() + 90 * 24 * 60 * 60 * 1000,
          'seller rescheduling must extend the active token to 90 days after the new appointment end',
        );
        const sellerCancel = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerLifecycle.id}`,
          headers: manageHeaders,
          payload: { status: 'cancelled' },
        });
        assert.equal(sellerCancel.statusCode, 200, sellerCancel.body);
        const sellerAccessAfterCancel = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE tenant_id = $1 AND appointment_id = $2',
          [provisioned.id, sellerLifecycle.id],
        );
        assert.ok(sellerAccessAfterCancel.rows[0]?.revoked_at,
          'seller cancellation must revoke the customer management token');
        const revokedSellerLinkUpdate = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${sellerLifecycle.token}/update`,
          payload: { start_at: new Date(Date.now() + 47 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T14:30' },
        });
        assert.equal(revokedSellerLinkUpdate.statusCode, 404,
          'a revoked appointment token must not be revived by a self-reschedule attempt');
        assert.equal(await smsOutboxCount(sellerLifecycle.id), 0,
          'seller update and cancellation must not require an SMS entitlement or create SMS previews');

        // Deleting from the seller calendar must obey the same optional-channel rule.
        const sellerDeleteLifecycle = await createSmsIndependenceAppointment(50);
        const cancellationSmsBeforeDelete = Number((await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE channel = 'sms' AND event_type = 'appointment_cancelled'",
        )).rows[0].n);
        const sellerDelete = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${sellerDeleteLifecycle.id}`,
          headers: manageHeaders,
        });
        assert.equal(sellerDelete.statusCode, 204, sellerDelete.body);
        const cancellationSmsAfterDelete = Number((await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE channel = 'sms' AND event_type = 'appointment_cancelled'",
        )).rows[0].n);
        assert.equal(cancellationSmsAfterDelete, cancellationSmsBeforeDelete,
          'seller deletion must not create an SMS preview when the platform entitlement is disabled');

        const appointmentBeforeLeadDeletion = await tenantDb.query(
          'SELECT lead_id FROM public.appointments WHERE id = $1', [customerAppointment.rows[0].id],
        );
        assert.equal(appointmentBeforeLeadDeletion.rows[0].lead_id, linkedLead.rows[0].id,
          'the appointment must be linked to the intended CRM inquiry before seller deletion');
        const sellerDeletedCancelledLead = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/leads/${linkedLead.rows[0].id}`,
          headers: manageHeaders,
        });
        assert.equal(sellerDeletedCancelledLead.statusCode, 204, 'seller must be able to permanently delete the customer-cancelled CRM inquiry');
        const appointmentAfterLeadDeletion = await tenantDb.query(
          'SELECT id, lead_id, status FROM public.appointments WHERE id = $1',
          [customerAppointment.rows[0].id],
        );
        assert.equal(appointmentAfterLeadDeletion.rowCount, 1, 'deleting the CRM inquiry must not delete the calendar appointment');
        assert.equal(appointmentAfterLeadDeletion.rows[0].lead_id, null, 'the optional CRM link must be cleared on lead deletion');
        assert.equal(appointmentAfterLeadDeletion.rows[0].status, 'cancelled');

        const pushConfig = await app.inject({ method: 'GET', url: `/api/biz/${provisioned.slug}/push/config` });
        assert.equal(pushConfig.statusCode, 200);
        assert.equal(pushConfig.json().enabled, true, 'fresh tenant Push must be available immediately after provisioning');

        const initialPushSettings = await app.inject({ method: 'GET', url: `/api/manage/${permanentToken}/push/settings`, headers: manageHeaders });
        assert.equal(initialPushSettings.statusCode, 200);
        assert.equal(initialPushSettings.json().seller_effective, true);
        assert.equal(initialPushSettings.json().customer_effective, true);
        const sellerOff = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { seller_enabled: false },
        });
        assert.equal(sellerOff.statusCode, 200);
        const sellerDisabledAttempt = await app.inject({
          method: 'POST', url: `/api/manage/${permanentToken}/push/subscriptions`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { subscription: customerSubscription },
        });
        assert.equal(sellerDisabledAttempt.statusCode, 403);
        const sellerOn = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { seller_enabled: true },
        });
        assert.equal(sellerOn.statusCode, 200);
        const sellerRegistered = await app.inject({
          method: 'POST', url: `/api/manage/${permanentToken}/push/subscriptions`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { subscription: customerSubscription },
        });
        assert.equal(sellerRegistered.statusCode, 200, sellerRegistered.body);

        let pushTargetCounter = 0;
        const createPushTarget = async () => {
          pushTargetCounter += 1;
          const startAt = new Date(Date.now() + (60 + pushTargetCounter * 60) * 60 * 1000);
          const endAt = new Date(startAt.getTime() + 30 * 60 * 1000);
          const appointment = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, start_at, end_at, source, status)
             VALUES ($1, 'Push integration service', '+972501234567', $2, $3, 'website', 'reserved')
             RETURNING id`,
            [provisioned!.id, startAt, endAt],
          );
          const targetId = appointment.rows[0].id as string;
          const capabilityId = randomUUID();
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          const token = derivePushCapabilityToken(
            provisioned!.id, 'appointment', targetId, capabilityId, expiresAt, process.env.PUSH_CAPABILITY_HMAC_KEY!,
          );
          await tenantDb.query(
            `INSERT INTO public.push_target_link_capabilities
               (id, tenant_id, target_type, target_id, token_hash, expires_at)
             VALUES ($1, $2, 'appointment', $3, $4, $5)`,
            [capabilityId, provisioned!.id, targetId, hashPushCapability(token), expiresAt],
          );
          return token;
        };

        const firstCapability = await createPushTarget();
        const firstConsent = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: firstCapability, explicit_consent: true, subscription: customerSubscription },
        });
        assert.equal(firstConsent.statusCode, 200, firstConsent.body);
        assert.equal(firstConsent.json().already_enabled, false);

        const activeStatus = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(activeStatus.json().active, true);

        const secondCapability = await createPushTarget();
        const silentLink = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: secondCapability, explicit_consent: false, subscription: customerSubscription },
        });
        assert.equal(silentLink.statusCode, 200, silentLink.body);
        assert.equal(silentLink.json().already_enabled, true, 'same browser and tenant must reuse its active consent');
        const consentCounts = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.push_device_consents WHERE tenant_id = $1 AND revoked_at IS NULL) AS devices, ' +
          '(SELECT count(*)::int FROM public.push_subscription_targets WHERE tenant_id = $1 AND revoked_at IS NULL) AS targets',
          [provisioned.id],
        );
        assert.equal(consentCounts.rows[0].devices, 1, 'one persistent device consent must cover multiple targets');
        assert.equal(consentCounts.rows[0].targets, 2, 'each booking still needs its own target link');

        const revoked = await app.inject({
          method: 'DELETE',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(revoked.statusCode, 200);
        const revokedStatus = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(revokedStatus.json().active, false);

        const reenabled = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: firstCapability, explicit_consent: true, subscription: customerSubscription },
        });
        assert.equal(reenabled.statusCode, 200, reenabled.body);
        assert.equal(reenabled.json().already_enabled, false, 'explicit consent must reactivate a revoked device');
        const activeAgain = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(activeAgain.json().active, true);
        const customerOff = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { customer_enabled: false },
        });
        assert.equal(customerOff.statusCode, 200);
        const disabledCustomerConfig = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/push/config`,
        });
        assert.equal(disabledCustomerConfig.json().enabled, false);
        const blockedCustomerConsent = await app.inject({
          method: 'POST', url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: firstCapability, explicit_consent: false, subscription: customerSubscription },
        });
        assert.equal(blockedCustomerConsent.statusCode, 403);
        const customerOn = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { customer_enabled: true },
        });
        assert.equal(customerOn.statusCode, 200);
        const enabledCustomerConfig = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/push/config`,
        });
        assert.equal(enabledCustomerConfig.json().enabled, true);
        const sellerRemoved = await app.inject({
          method: 'DELETE', url: `/api/manage/${permanentToken}/push/subscriptions`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(sellerRemoved.statusCode, 200);
        const customerStillActive = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(customerStillActive.json().active, true,
          'removing seller Push on this browser must not revoke independent customer consent');

        // Retention must wait for pending Push events, then remove only target
        // links/capabilities while preserving the tenant+device consent record.
        await pool.query(
          `UPDATE public.platform_retention_policies
              SET delete_enabled = true, retention_days = 1
            WHERE plan_code = 'standard' AND
              ((record_type = 'appointment' AND record_status = 'cancelled') OR
               (record_type = 'waitlist' AND record_status = 'closed') OR
               (record_type = 'push' AND record_status = 'completed'))`,
        );
        const subscriptionRow = await tenantDb.query(
          'SELECT id FROM public.push_subscriptions WHERE tenant_id = $1 AND audience = $2 AND endpoint_hash = $3',
          [provisioned.id, 'customer', hashPushCapability(customerSubscription.endpoint)],
        );
        const subscriptionId = subscriptionRow.rows[0].id as string;
        const oldStart = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
        const oldEnd = new Date(oldStart.getTime() + 30 * 60 * 1000);
        const expiredAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, start_at, end_at, source, status, status_changed_at)
           VALUES ($1, 'Expired Push appointment', '+972501234567', $2, $3, 'manual', 'cancelled', now() - interval '3 days')
           RETURNING id`,
          [provisioned.id, oldStart, oldEnd],
        );
        const expiredAppointmentId = expiredAppointment.rows[0].id as string;
        const expiredWaitlist = await tenantDb.query(
          `INSERT INTO public.waitlist_entries
             (tenant_id, customer_phone, service_ids, service_names, preferred_date, status, updated_at)
           VALUES ($1, '+972501234567', ARRAY[$2::uuid], ARRAY['Expired service'], (now() - interval '3 days')::date, 'closed', now() - interval '3 days')
           RETURNING id`,
          [provisioned.id, service60BufferId],
        );
        const expiredWaitlistId = expiredWaitlist.rows[0].id as string;
        for (const [targetType, targetId] of [
          ['appointment', expiredAppointmentId],
          ['waitlist', expiredWaitlistId],
        ] as const) {
          await tenantDb.query(
            'INSERT INTO public.push_subscription_targets (tenant_id, target_type, target_id, subscription_id) VALUES ($1, $2, $3, $4)',
            [provisioned.id, targetType, targetId, subscriptionId],
          );
          await tenantDb.query(
            `INSERT INTO public.push_target_link_capabilities
               (tenant_id, target_type, target_id, token_hash, expires_at)
             VALUES ($1, $2, $3, $4, now() + interval '7 days')`,
            [provisioned.id, targetType, targetId, hashPushCapability(randomUUID())],
          );
          await tenantDb.query(
            `INSERT INTO public.push_outbox
               (tenant_id, audience, event_type, target_type, target_id, payload, status)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending')`,
            [provisioned.id, targetType === 'appointment' ? 'customer' : 'seller',
             targetType === 'appointment' ? 'customer.appointment_cancelled' : 'seller.waitlist_created',
             targetType, targetId, JSON.stringify({ title: 'BTime', body: 'Cleanup integration test', url: '/' })],
          );
        }

        const runRetentionCleanup = () => execFileSync(
          'npx',
          ['tsx', 'scripts/cleanup-expired-crm.ts', '--apply'],
          {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { ...process.env, APP_DATABASE_URL: databaseUrl, DATABASE_SSL: 'false' },
          },
        );
        const deferredCleanup = runRetentionCleanup();
        assert.match(deferredCleanup, /preflight passed/i);
        const retainedTargets = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.appointments WHERE id = $1) AS appointment_count, ' +
          '(SELECT count(*)::int FROM public.waitlist_entries WHERE id = $2) AS waitlist_count',
          [expiredAppointmentId, expiredWaitlistId],
        );
        assert.equal(retainedTargets.rows[0].appointment_count, 1, 'pending appointment Push must defer appointment retention');
        assert.equal(retainedTargets.rows[0].waitlist_count, 1, 'pending waitlist Push must defer waitlist retention');

        await tenantDb.query(
          `UPDATE public.push_outbox SET status = 'done', processed_at = now() - interval '3 days'
            WHERE tenant_id = $1 AND target_id = ANY($2::uuid[])`,
          [provisioned.id, [expiredAppointmentId, expiredWaitlistId]],
        );
        const appointmentEvent = await tenantDb.query(
          "SELECT id FROM public.push_outbox WHERE tenant_id = $1 AND target_type = 'appointment' AND target_id = $2",
          [provisioned.id, expiredAppointmentId],
        );
        const pendingDelivery = await tenantDb.query(
          `INSERT INTO public.push_deliveries (tenant_id, outbox_id, subscription_id, status)
           VALUES ($1, $2, $3, 'pending') RETURNING id`,
          [provisioned.id, appointmentEvent.rows[0].id, subscriptionId],
        );
        runRetentionCleanup();
        const deliveryDeferredTargets = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.appointments WHERE id = $1) AS appointment_count, ' +
          '(SELECT count(*)::int FROM public.waitlist_entries WHERE id = $2) AS waitlist_count',
          [expiredAppointmentId, expiredWaitlistId],
        );
        assert.equal(deliveryDeferredTargets.rows[0].appointment_count, 1,
          'a pending delivery must defer appointment retention even after its outbox event is marked done');
        assert.equal(deliveryDeferredTargets.rows[0].waitlist_count, 0,
          'a completed waitlist event may be cleaned independently');
        const partiallyCleanedPushHistory = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.push_outbox WHERE tenant_id = $1 AND target_id = $2) AS appointment_events, ' +
          '(SELECT count(*)::int FROM public.push_outbox WHERE tenant_id = $1 AND target_id = $3) AS waitlist_events',
          [provisioned.id, expiredAppointmentId, expiredWaitlistId],
        );
        assert.equal(partiallyCleanedPushHistory.rows[0].appointment_events, 1,
          'an expired outbox event with a pending delivery must be retained');
        assert.equal(partiallyCleanedPushHistory.rows[0].waitlist_events, 0,
          'expired completed Push history must be removed with its target');

        await tenantDb.query(
          "UPDATE public.push_deliveries SET status = 'sent', sent_at = now() WHERE id = $1",
          [pendingDelivery.rows[0].id],
        );
        runRetentionCleanup();
        const cleanedTargets = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.appointments WHERE id = $1) AS appointment_count, ' +
          '(SELECT count(*)::int FROM public.waitlist_entries WHERE id = $2) AS waitlist_count, ' +
          '(SELECT count(*)::int FROM public.push_subscription_targets WHERE tenant_id = $3 AND target_id = ANY($4::uuid[])) AS links, ' +
          '(SELECT count(*)::int FROM public.push_target_link_capabilities WHERE tenant_id = $3 AND target_id = ANY($4::uuid[])) AS capabilities, ' +
          '(SELECT count(*)::int FROM public.push_device_consents WHERE tenant_id = $3 AND subscription_id = $5 AND revoked_at IS NULL) AS device_consents, ' +
          '(SELECT count(*)::int FROM public.push_outbox WHERE tenant_id = $3 AND target_id = ANY($4::uuid[])) AS push_events, ' +
          '(SELECT count(*)::int FROM public.push_deliveries d JOIN public.push_outbox o ON o.tenant_id = d.tenant_id AND o.id = d.outbox_id WHERE o.tenant_id = $3 AND o.target_id = ANY($4::uuid[])) AS push_deliveries',
          [expiredAppointmentId, expiredWaitlistId, provisioned.id, [expiredAppointmentId, expiredWaitlistId], subscriptionId],
        );
        assert.equal(cleanedTargets.rows[0].appointment_count, 0);
        assert.equal(cleanedTargets.rows[0].waitlist_count, 0);
        assert.equal(cleanedTargets.rows[0].links, 0, 'completed targets must not leave Push subscription links behind');
        assert.equal(cleanedTargets.rows[0].capabilities, 0, 'completed targets must not leave link capabilities behind');
        assert.equal(cleanedTargets.rows[0].device_consents, 1, 'target cleanup must preserve device-level consent');
        assert.equal(cleanedTargets.rows[0].push_events, 0, 'expired completed Push history must be removed');
        assert.equal(cleanedTargets.rows[0].push_deliveries, 0, 'deleting Push history must cascade to delivery history');

        // Exercise the documented removal path against this disposable tenant only.
        const { readFileSync: readRollbackSql } = await import('node:fs');
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-028-appointment-cancellation-attribution.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-028-appointment-cancellation-attribution.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-027-customer-sms-settings.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-026-communication-outbox.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-025-customer-appointment-access.sql', 'utf8'));
        const removedFeatureTables = await tenantDb.query(
          `SELECT to_regclass('public.customer_sms_settings') AS customer_sms_settings,
                  to_regclass('public.communication_outbox') AS communication_outbox,
                  to_regclass('public.sms_outbox') AS sms_outbox,
                  to_regclass('public.customer_appointment_access') AS customer_appointment_access`,
        );
        assert.equal(removedFeatureTables.rows[0].customer_sms_settings, null);
        assert.equal(removedFeatureTables.rows[0].communication_outbox, null);
        assert.equal(removedFeatureTables.rows[0].sms_outbox, null);
        assert.equal(removedFeatureTables.rows[0].customer_appointment_access, null);
        const removedCancellationAttribution = await tenantDb.query(
          "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'appointments' AND column_name = 'cancelled_by'",
        );
        assert.equal(removedCancellationAttribution.rows[0].n, 0, 'manual rollback must remove the cancellation actor column');
        const removedFeatureColumns = await tenantDb.query(
          `SELECT count(*)::int AS n FROM information_schema.columns
            WHERE table_schema = 'public'
              AND ((table_name = 'appointments' AND column_name = 'customer_language')
                OR (table_name = 'waitlist_entries' AND column_name = 'customer_language'))`,
        );
        assert.equal(removedFeatureColumns.rows[0].n, 0, 'full rollback must remove the temporary language columns');
        const restoredLeadStatuses = await tenantDb.query(
          "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check'",
        );
        assert.doesNotMatch(restoredLeadStatuses.rows[0].definition, /customer_cancelled/,
          'full rollback must restore the original CRM status constraint');
      } finally {
        await tenantDb.end();
      }
      const registryState = await pool.query(
        `SELECT b.status, s.status AS subscription_status, s.trial_ends_at,
                t.database_name, a.storage_mode, t.server_id
           FROM public.businesses b
           JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
           JOIN app.storage_targets t ON t.target_id = a.target_id
           JOIN public.platform_subscriptions s ON s.tenant_id = b.id
          WHERE b.id = $1`,
        [provisioned.id],
      );
      assert.equal(registryState.rowCount, 1);
      assert.equal(registryState.rows[0].status, 'active');
      assert.equal(registryState.rows[0].subscription_status, 'trialing');
      assert.equal(registryState.rows[0].database_name, provisioned.database);
      assert.equal(registryState.rows[0].storage_mode, 'dedicated');
      assert.equal(registryState.rows[0].server_id, 'primary');
      assert.ok(new Date(registryState.rows[0].trial_ends_at).getTime() > Date.now());
      await assert.rejects(
        provisionBusinessForOwner({ id: userId, email, phone: '+972501234567' }, { name: 'Duplicate Business', slug: `duplicate-${businessSlug}`, storefront_language: 'he' }),
        /business_already_exists/,
      );

      const ownerLogin = await app.inject({
        method: 'POST', url: '/api/auth/login', payload: { email, password: 'new-correct-horse-battery' },
      });
      assert.equal(ownerLogin.statusCode, 200);
      const ownerCookie = String(ownerLogin.headers['set-cookie']).split(';')[0];
      ownerSessionCookie = ownerCookie;
      const permanentManagementLink = await app.inject({
        method: 'POST', url: '/api/auth/management-link', headers: { cookie: ownerCookie },
      });
      assert.equal(permanentManagementLink.statusCode, 200);
      assert.equal(permanentManagementLink.json().management_url, provisioned.management_url,
        'account access must return the same permanent management URL');
      const ownerManagement = await app.inject({
        method: 'GET', url: `/api/manage/${permanentToken}/business`, headers: { cookie: ownerCookie },
      });
      assert.equal(ownerManagement.statusCode, 200, 'the matching owner session must open management APIs');
      assert.equal(ownerManagement.json().onboarding_completed_at, null,
        'newly provisioned businesses must start with guided onboarding incomplete');
      const completeOnboarding = await app.inject({
        method: 'POST',
        url: `/api/manage/${permanentToken}/onboarding/complete`,
        headers: { cookie: ownerCookie },
      });
      assert.equal(completeOnboarding.statusCode, 200);
      assert.ok(completeOnboarding.json().completed_at);
      const onboardingState = await pool.query(
        'SELECT app.get_tenant_onboarding_completed_at($1) AS completed_at',
        [provisioned.id],
      );
      assert.ok(onboardingState.rows[0].completed_at,
        'onboarding completion must persist in the central Registry');
      const cancellation = await app.inject({
        method: 'POST', url: '/api/auth/subscription/cancel', headers: { cookie: ownerCookie },
      });
      assert.equal(cancellation.statusCode, 200);
      assert.equal(cancellation.json().canceled, true);
      const canceledState = await pool.query(
        `SELECT s.status, app.is_tenant_subscription_accessible(b.id) AS accessible
           FROM public.businesses b JOIN public.platform_subscriptions s ON s.tenant_id = b.id
          WHERE b.id = $1`,
        [provisioned.id],
      );
      assert.equal(canceledState.rows[0].status, 'canceled');
      assert.equal(canceledState.rows[0].accessible, false);
      const ownerAccountAfterCancel = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: ownerCookie } });
      assert.equal(ownerAccountAfterCancel.statusCode, 200, 'owner account must remain available after subscription cancellation');
      const secondCancellation = await app.inject({
        method: 'POST', url: '/api/auth/subscription/cancel', headers: { cookie: ownerCookie },
      });
      assert.equal(secondCancellation.statusCode, 409);
    } finally {
      if (provisioned) {
        await pool.query(`DROP DATABASE IF EXISTS "${provisioned.database}" WITH (FORCE)`).catch(() => {});
        await pool.query('DELETE FROM app.tenant_storage_assignments WHERE tenant_id = $1', [provisioned.id]).catch(() => {});
        await pool.query('DELETE FROM app.storage_targets WHERE database_name = $1 AND server_id = $2', [provisioned.database, 'primary']).catch(() => {});
        await pool.query('DELETE FROM public.businesses WHERE id = $1', [provisioned.id]).catch(() => {});
      }
    }

    // Admin routes reject anonymous and ordinary-owner sessions.
    const anonymousAdmin = await app.inject({ method: 'GET', url: '/api/admin/businesses' });
    assert.equal(anonymousAdmin.statusCode, 401);
    const ownerSessionAdmin = await app.inject({
      method: 'GET',
      url: '/api/admin/businesses',
      headers: { cookie: ownerSessionCookie },
    });
    assert.equal(ownerSessionAdmin.statusCode, 401);

    // A verified account promoted to super_admin must be able to use its session cookie
    // without sending the emergency API token from the browser.
    const superAdminEmail = `platform-admin-${randomUUID()}@example.test`;
    const superAdminRegistration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: superAdminEmail,
        phone: '+972501234569',
        password: 'correct-horse-admin-password',
        termsAccepted: true,
        privacyAccepted: true,
        consentVersion: '2026-12-02-sms-v1',
        preferredLanguage: 'ru',
      },
    });
    assert.equal(superAdminRegistration.statusCode, 202);
    assert.match(sentEmails[2].subject, /Подтвердите адрес электронной почты/);
    assert.match(sentEmails[2].htmlContent, /lang="ru" dir="ltr"/);
    const superAdminVerifyToken = extractToken(sentEmails[2].htmlContent, 'verify-email');
    const superAdminVerification = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-email',
      payload: { token: superAdminVerifyToken },
    });
    assert.equal(superAdminVerification.statusCode, 200);
    const superAdminCookie = String(superAdminVerification.headers['set-cookie']).split(';')[0];
    await pool.query(
      "UPDATE public.platform_users SET role = 'super_admin' WHERE email = $1",
      [superAdminEmail],
    );
    const superAdminMe = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: superAdminCookie } });
    assert.equal(superAdminMe.statusCode, 200);
    const superAdminAccountAccess = await app.inject({ method: 'GET', url: '/api/auth/account-access', headers: { cookie: superAdminCookie } });
    assert.equal(superAdminAccountAccess.statusCode, 200, 'the account page keeps its existing super-admin redirect behavior');
    assert.equal(superAdminMe.json().user.preferred_language, 'ru', 'registration must persist the selected interface language independently of the consent locale');
    const superAdminAccess = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { cookie: superAdminCookie },
    });
    assert.equal(superAdminAccess.statusCode, 200);

    // Exercise ownerless/manual business visibility and the two-step deletion flow.
    const adminToken = 't'.repeat(48);
    process.env.SUPERADMIN_API_TOKEN = adminToken;
    const adminHeaders = { authorization: `Bearer ${adminToken}` };
    const legalAdminRead = await app.inject({
      method: 'GET', url: '/api/admin/platform-content/legal_documents', headers: adminHeaders,
    });
    assert.equal(legalAdminRead.statusCode, 200);
    const legalAdminContent = legalAdminRead.json().content;
    const sharedLegalVersion = legalAdminContent.version.he;
    const synchronizedLegalContent = {
      ...legalAdminContent,
      version: { he: sharedLegalVersion, en: sharedLegalVersion, ru: sharedLegalVersion },
    };
    const synchronizedLegalSave = await app.inject({
      method: 'PUT',
      url: '/api/admin/platform-content/legal_documents',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      payload: synchronizedLegalContent,
    });
    assert.equal(synchronizedLegalSave.statusCode, 200, 'the legal editor must save a single shared release version across all languages');
    const mismatchedLegalSave = await app.inject({
      method: 'PUT',
      url: '/api/admin/platform-content/legal_documents',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      payload: { ...synchronizedLegalContent, version: { he: sharedLegalVersion, en: 'different-version', ru: sharedLegalVersion } },
    });
    assert.equal(mismatchedLegalSave.statusCode, 400, 'the API must reject mismatched legal-document versions');
    const manualSlug = `manual-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const manualName = 'Manual Integration Business';
    const claimEmail = `claim-${randomUUID()}@example.test`;
    const claimRegistration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: claimEmail,
        phone: '+972501234568',
        password: 'new-correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentVersion: '2026-12-02-sms-v1',
        preferredLanguage: 'ru',
      },
    });
    assert.equal(claimRegistration.statusCode, 202);
    const claimVerificationEmail = sentEmails.filter(message => message.to[0]?.email === claimEmail).at(-1);
    assert.ok(claimVerificationEmail);
    const claimVerificationToken = extractToken(claimVerificationEmail.htmlContent, 'verify-email');
    const claimVerification = await app.inject({
      method: 'POST', url: '/api/auth/verify-email', payload: { token: claimVerificationToken },
    });
    assert.equal(claimVerification.statusCode, 200);
    claimSessionCookie = String(claimVerification.headers['set-cookie']).split(';')[0];
    let manualBusinessId = '';
    let manualDatabase = '';
    try {
      const manualCreated = await pool.query(
        'SELECT app.create_business($1, $2, NULL, $3::jsonb) AS id',
        [manualSlug, manualName, JSON.stringify({})],
      );
      manualBusinessId = manualCreated.rows[0].id as string;
      await pool.query('UPDATE public.businesses SET email = $2 WHERE id = $1', [manualBusinessId, claimEmail]);
      const originalTrialStartedAt = new Date('2026-01-10T12:00:00.000Z');
      const originalTrialEndsAt = new Date('2027-01-10T12:00:00.000Z');
      await pool.query(
        `INSERT INTO public.platform_subscriptions (tenant_id, status, plan_code, trial_started_at, trial_ends_at)
         VALUES ($1, 'trialing', 'standard', $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE SET status = 'trialing', plan_code = 'standard',
           trial_started_at = EXCLUDED.trial_started_at, trial_ends_at = EXCLUDED.trial_ends_at`,
        [manualBusinessId, originalTrialStartedAt, originalTrialEndsAt],
      );
      const adminPlanUpdate = await app.inject({
        method: 'PATCH', url: `/api/admin/businesses/${manualBusinessId}/subscription`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { status: 'trialing', plan_code: 'plus', trial_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() },
      });
      assert.equal(adminPlanUpdate.statusCode, 200, 'Super Admin can assign Plus without changing subscription status');
      const assignedPlan = await pool.query(
        'SELECT status, plan_code, trial_started_at, trial_ends_at FROM public.platform_subscriptions WHERE tenant_id = $1',
        [manualBusinessId],
      );
      assert.equal(assignedPlan.rows[0].status, 'trialing');
      assert.equal(assignedPlan.rows[0].plan_code, 'plus');
      assert.equal(new Date(assignedPlan.rows[0].trial_started_at).toISOString(), originalTrialStartedAt.toISOString(),
        'changing only the plan must not restart the trial');
      assert.equal(new Date(assignedPlan.rows[0].trial_ends_at).toISOString(), originalTrialEndsAt.toISOString(),
        'changing only the plan must preserve the existing trial end date');
      const adminStatusUpdate = await app.inject({
        method: 'PATCH', url: `/api/admin/businesses/${manualBusinessId}/subscription`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { status: 'active' },
      });
      assert.equal(adminStatusUpdate.statusCode, 200);
      const statusAfterPlanAssignment = await pool.query(
        'SELECT status, plan_code FROM public.platform_subscriptions WHERE tenant_id = $1',
        [manualBusinessId],
      );
      assert.equal(statusAfterPlanAssignment.rows[0].status, 'active');
      assert.equal(statusAfterPlanAssignment.rows[0].plan_code, 'plus',
        'changing subscription status without a plan must preserve the assigned Plus plan');
      // Exercise the durable Registry/Tenant business sync lifecycle using a real
      // disposable Dedicated tenant: owner profile, Super Admin status, domains and retry.
      const { provisionBusinessForOwner: provisionSyncBusiness } = await import('../src/provisioning');
      let syncBusiness: Awaited<ReturnType<typeof provisionSyncBusiness>> | undefined;
      let syncTenantDb: import('pg').Client | undefined;
      try {
        syncBusiness = await provisionSyncBusiness(
          { id: userId, email, phone: '+972501234567' },
          { name: 'Sync Lifecycle Integration', slug: 'sync-' + randomUUID().replace(/-/g, '').slice(0, 16), storefront_language: 'he' },
        );
        const syncToken = new URL(syncBusiness.management_url).pathname.split('/').pop()!;
        const syncTenantUrl = new URL(databaseUrl);
        syncTenantUrl.pathname = '/' + syncBusiness.database;
        syncTenantDb = new pgModule.default.Client({ connectionString: syncTenantUrl.toString() });
        await syncTenantDb.connect();

        const sharedFixtureTenantId = randomUUID();
        const ownServiceId = randomUUID();
        const foreignServiceId = randomUUID();
        await syncTenantDb.query(
          'INSERT INTO public.businesses (id, slug, name) VALUES ($1, $2, $3)',
          [sharedFixtureTenantId, 'foreign-' + sharedFixtureTenantId.replace(/-/g, '').slice(0, 12), 'Foreign Tenant'],
        );
        await syncTenantDb.query(
          `INSERT INTO public.products (id, tenant_id, kind, name)
           VALUES ($1, $2, 'service', 'Own tenant service'),
                  ($3, $4, 'service', 'Foreign tenant service')`,
          [ownServiceId, syncBusiness.id, foreignServiceId, sharedFixtureTenantId],
        );
        const ownAppointmentId = randomUUID();
        const foreignAppointmentId = randomUUID();
        await syncTenantDb.query(
          `INSERT INTO public.appointments
             (id, tenant_id, service_name, start_at, end_at, source, status)
           VALUES
             ($1, $2, 'Own appointment', '2030-01-01T08:00:00Z', '2030-01-01T08:30:00Z', 'manual', 'reserved'),
             ($3, $4, 'Foreign appointment', '2030-01-01T08:00:00Z', '2030-01-01T08:30:00Z', 'manual', 'reserved')`,
          [ownAppointmentId, syncBusiness.id, foreignAppointmentId, sharedFixtureTenantId],
        );
        await syncTenantDb.query(
          `INSERT INTO public.appointment_blocks (tenant_id, start_at, end_at, reason)
           VALUES ($1, '2030-01-01T09:00:00Z', '2030-01-01T09:30:00Z', 'Foreign tenant block')`,
          [sharedFixtureTenantId],
        );
        await syncTenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [syncBusiness.id]);
        const ownBusyRanges = await loadBusyMinuteRanges(
          syncTenantDb as unknown as import('pg').PoolClient,
          '2030-01-01', '2030-01-01', 'Asia/Jerusalem',
        );
        assert.equal(ownBusyRanges.get('2030-01-01')?.length, 1,
          'availability must not include another tenant appointment or block');
        await syncTenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [sharedFixtureTenantId]);
        const foreignBusyRanges = await loadBusyMinuteRanges(
          syncTenantDb as unknown as import('pg').PoolClient,
          '2030-01-01', '2030-01-01', 'Asia/Jerusalem',
        );
        assert.equal(foreignBusyRanges.get('2030-01-01')?.length, 2,
          'availability must include only the active tenant appointment and block');
        await syncTenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [syncBusiness.id]);
        const validWaitlistEntry = await syncTenantDb.query(
          `INSERT INTO public.waitlist_entries
             (tenant_id, customer_name, customer_phone, service_ids, service_names, preferred_date)
           VALUES ($1, 'Waitlist Customer', '+972501234567', ARRAY[$2::uuid], ARRAY['Own tenant service'], CURRENT_DATE + 1)
           RETURNING id`,
          [syncBusiness.id, ownServiceId],
        );
        assert.equal(validWaitlistEntry.rowCount, 1, 'same-tenant waitlist service reference must be accepted');
        await syncTenantDb.query('DELETE FROM public.waitlist_entries WHERE id = $1', [validWaitlistEntry.rows[0].id]);
        await assert.rejects(
          syncTenantDb.query(
            `INSERT INTO public.waitlist_entries
               (tenant_id, customer_name, customer_phone, service_ids, service_names, preferred_date)
             VALUES ($1, 'Waitlist Customer', '+972501234567', ARRAY[$2::uuid], ARRAY['Foreign tenant service'], CURRENT_DATE + 1)`,
            [syncBusiness.id, foreignServiceId],
          ),
          (error: { code?: string; message?: string }) =>
            error.code === '23514' && error.message?.includes('waitlist_service_ids_must_belong_to_tenant'),
          'cross-tenant waitlist service reference must be rejected by PostgreSQL',
        );

        const sharedProviderMessageId = 'shared-provider-' + randomUUID();
        await syncTenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, channel, event_type, language, status, provider_name, provider_message_id, message_text,
              encoding, billable_units, fits_single_unit)
           VALUES
             ($1, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', $3, 'Tenant A', 'GSM-7', 1, true),
             ($2, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', $3, 'Tenant B', 'GSM-7', 1, true)`,
          [syncBusiness.id, sharedFixtureTenantId, sharedProviderMessageId],
        );
        await assert.rejects(
          syncTenantDb.query(
            `INSERT INTO public.communication_outbox
               (tenant_id, channel, event_type, language, status, provider_name, provider_message_id, message_text,
                encoding, billable_units, fits_single_unit)
             VALUES ($1, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', $2, 'Duplicate Tenant A',
                     'GSM-7', 1, true)`,
            [syncBusiness.id, sharedProviderMessageId],
          ),
          (error: { code?: string }) => error.code === '23505',
          'duplicate provider message ID within one tenant must be rejected',
        );
        const sharedProviderRows = await syncTenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE provider_name = $1 AND provider_message_id = $2',
          ['vibrate', sharedProviderMessageId],
        );
        assert.equal(sharedProviderRows.rows[0].n, 2,
          'the same provider message ID must be allowed for two different tenants in a Shared database');
        await syncTenantDb.query(
          'DELETE FROM public.communication_outbox WHERE provider_name = $1 AND provider_message_id = $2',
          ['vibrate', sharedProviderMessageId],
        );
        await syncTenantDb.query('DELETE FROM public.appointment_blocks WHERE tenant_id = $1', [sharedFixtureTenantId]);
        await syncTenantDb.query('DELETE FROM public.appointments WHERE id = ANY($1::uuid[])', [[ownAppointmentId, foreignAppointmentId]]);
        await syncTenantDb.query('DELETE FROM public.products WHERE id = ANY($1::uuid[])', [[ownServiceId, foreignServiceId]]);
        await syncTenantDb.query('DELETE FROM public.businesses WHERE id = $1', [sharedFixtureTenantId]);

        const profileUpdate = await app.inject({
          method: 'PATCH',
          url: '/api/manage/' + syncToken + '/business',
          headers: { cookie: ownerSessionCookie, 'content-type': 'application/json' },
          payload: { name: 'Sync Lifecycle Updated' },
        });
        assert.equal(profileUpdate.statusCode, 200, 'owner profile update must synchronize Registry and tenant copies');
        const profileCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(profileCopies[0].rows[0].name, 'Sync Lifecycle Updated');
        assert.equal(profileCopies[1].rows[0].name, 'Sync Lifecycle Updated');
        const completedProfileOperation = await pool.query(
          `SELECT status, attempts, desired_state->>'name' AS desired_name
             FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_profile'
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id],
        );
        assert.equal(completedProfileOperation.rows[0]?.status, 'completed');
        assert.equal(completedProfileOperation.rows[0]?.attempts, 1);
        assert.equal(completedProfileOperation.rows[0]?.desired_name, 'Sync Lifecycle Updated');

        // Inject a real Registry PostgreSQL failure after the Tenant profile write.
        await pool.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_profile_mirror()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF NEW.name = 'Sync Profile Failure Injected' THEN
              RAISE EXCEPTION 'integration_profile_registry_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END $function$`);
        await pool.query('CREATE TRIGGER integration_fail_profile_mirror BEFORE UPDATE ON public.businesses FOR EACH ROW EXECUTE FUNCTION public.integration_fail_profile_mirror()');
        const failedProfileSync = await app.inject({
          method: 'PATCH',
          url: '/api/manage/' + syncToken + '/business',
          headers: { cookie: ownerSessionCookie, 'content-type': 'application/json' },
          payload: { name: 'Sync Profile Failure Injected' },
        });
        assert.equal(failedProfileSync.statusCode, 503);
        const partialProfileCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(partialProfileCopies[0].rows[0].name, 'Sync Lifecycle Updated');
        assert.equal(partialProfileCopies[1].rows[0].name, 'Sync Profile Failure Injected');
        const failedProfileOperation = await pool.query(
          `SELECT id, status, last_error_code FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_profile'
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id],
        );
        assert.equal(failedProfileOperation.rows[0]?.status, 'needs_attention');
        assert.equal(failedProfileOperation.rows[0]?.last_error_code, 'P0001');
        await pool.query('DROP TRIGGER integration_fail_profile_mirror ON public.businesses');
        await pool.query('DROP FUNCTION public.integration_fail_profile_mirror()');
        const profileRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedProfileOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(profileRecovery.statusCode, 200);
        const reconciledProfileCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(reconciledProfileCopies[0].rows[0].name, 'Sync Profile Failure Injected');
        assert.equal(reconciledProfileCopies[1].rows[0].name, 'Sync Profile Failure Injected');

        await syncTenantDb.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_status_mirror()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF NEW.status = 'suspended' THEN
              RAISE EXCEPTION 'integration_status_tenant_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END $function$`);
        await syncTenantDb.query('CREATE TRIGGER integration_fail_status_mirror BEFORE UPDATE ON public.businesses FOR EACH ROW EXECUTE FUNCTION public.integration_fail_status_mirror()');
        const failedStatusSync = await app.inject({
          method: 'PATCH',
          url: '/api/admin/businesses/' + syncBusiness.id + '/status',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { status: 'suspended', reason: 'integration failure injection' },
        });
        assert.equal(failedStatusSync.statusCode, 503);
        const partialStatusCopies = await Promise.all([
          pool.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(partialStatusCopies[0].rows[0].status, 'suspended');
        assert.equal(partialStatusCopies[1].rows[0].status, 'active');
        const failedStatusOperation = await pool.query(
          `SELECT id, status FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_status'
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id],
        );
        assert.equal(failedStatusOperation.rows[0]?.status, 'needs_attention');
        await syncTenantDb.query('DROP TRIGGER integration_fail_status_mirror ON public.businesses');
        await syncTenantDb.query('DROP FUNCTION public.integration_fail_status_mirror()');
        const statusRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedStatusOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(statusRecovery.statusCode, 200);
        const suspendedCopies = await Promise.all([
          pool.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(suspendedCopies[0].rows[0].status, 'suspended');
        assert.equal(suspendedCopies[1].rows[0].status, 'suspended');

        const reactivateSyncBusiness = await app.inject({
          method: 'PATCH',
          url: '/api/admin/businesses/' + syncBusiness.id + '/status',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { status: 'active' },
        });
        assert.equal(reactivateSyncBusiness.statusCode, 200);
        const activeCopies = await Promise.all([
          pool.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(activeCopies[0].rows[0].status, 'active');
        assert.equal(activeCopies[1].rows[0].status, 'active');
        const completedStatusOperations = await pool.query(
          `SELECT count(*)::int AS n FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_status' AND status = 'completed'`,
          [syncBusiness.id],
        );
        assert.equal(completedStatusOperations.rows[0].n, 2);

        const syncDomain = 'sync-' + randomUUID().replace(/-/g, '').slice(0, 12) + '.example.test';
        await syncTenantDb.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_domain_mirror()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF NEW.domain LIKE 'sync-%' THEN
              RAISE EXCEPTION 'integration_domain_tenant_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END $function$`);
        await syncTenantDb.query('CREATE TRIGGER integration_fail_domain_mirror BEFORE INSERT OR UPDATE ON public.business_domains FOR EACH ROW EXECUTE FUNCTION public.integration_fail_domain_mirror()');
        const failedDomainSync = await app.inject({
          method: 'POST',
          url: '/api/admin/businesses/' + syncBusiness.id + '/domains',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { domain: syncDomain },
        });
        assert.equal(failedDomainSync.statusCode, 503);
        const partialDomainCopies = await Promise.all([
          pool.query('SELECT domain FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
          syncTenantDb.query('SELECT domain FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
        ]);
        assert.equal(partialDomainCopies[0].rowCount, 1);
        assert.equal(partialDomainCopies[1].rowCount, 0);
        const failedDomainOperation = await pool.query(
          `SELECT id, status FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_domain'
              AND resource_key = $2
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id, 'business.domain:' + syncDomain],
        );
        assert.equal(failedDomainOperation.rows[0]?.status, 'needs_attention');
        await syncTenantDb.query('DROP TRIGGER integration_fail_domain_mirror ON public.business_domains');
        await syncTenantDb.query('DROP FUNCTION public.integration_fail_domain_mirror()');
        const domainRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedDomainOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(domainRecovery.statusCode, 200);
        const domainCopies = await Promise.all([
          pool.query('SELECT is_verified, is_primary FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
          syncTenantDb.query('SELECT is_verified, is_primary FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
        ]);
        assert.equal(domainCopies[0].rowCount, 1);
        assert.equal(domainCopies[1].rowCount, 1);
        assert.equal(domainCopies[0].rows[0].is_verified, false);
        assert.equal(domainCopies[1].rows[0].is_verified, false);

        await syncTenantDb.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_domain_delete()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF OLD.domain LIKE 'sync-%' THEN
              RAISE EXCEPTION 'integration_domain_delete_tenant_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN OLD;
          END $functionimport assert from 'node:assert/strict';
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { derivePushCapabilityToken, generateVapidKeys, hashPushCapability } from '../src/pushCrypto';
import { loadBusyMinuteRanges } from '../src/appointmentAvailability';

test('platform account lifecycle and independent marketing consents', async () => {
  const databaseUrl = 'postgres://postgres:postgres@localhost:5432/btime_registry_test';
  const runtimeUrl = new URL(databaseUrl);
  runtimeUrl.username = 'app_runtime';
  runtimeUrl.password = 'integration-runtime-password';
  process.env.APP_DATABASE_URL = runtimeUrl.toString();
  process.env.SUPERADMIN_DATABASE_URL = databaseUrl;
  process.env.DATABASE_ADMIN_URL = databaseUrl;
  process.env.MEDIA_BASE_URL = 'http://localhost:3000';
  process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
  process.env.BREVO_API_KEY = 'integration-test-key';
  process.env.EMAIL_FROM = 'BTime Tests <noreply@example.test>';
  process.env.DATABASE_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.SUPERADMIN_API_TOKEN = 't'.repeat(48);
  process.env.MANAGEMENT_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  const vapidKeys = generateVapidKeys();
  process.env.WEB_PUSH_VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.WEB_PUSH_VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.WEB_PUSH_VAPID_SUBJECT = 'mailto:push-tests@example.test';
  process.env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY = 'c'.repeat(64);
  process.env.PUSH_CAPABILITY_HMAC_KEY = 'd'.repeat(64);
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'integration-google-client';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'integration-google-secret';
  process.env.GOOGLE_OAUTH_REDIRECT_URI = 'http://localhost:3000/api/google-calendar/callback';
  process.env.GOOGLE_OAUTH_STATE_SECRET = 'f'.repeat(64);
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'e'.repeat(64);
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = 'b'.repeat(64);
  process.env.CUSTOMER_PII_SEARCH_HMAC_KEY = 'c'.repeat(64);

  const sentEmails: Array<{ to: Array<{ email: string }>; subject: string; htmlContent: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), 'https://api.brevo.com/v3/smtp/email');
    sentEmails.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 201 });
  }) as typeof fetch;

  const pgModule = await import('pg');
  const roleSetup = new pgModule.default.Client({ connectionString: databaseUrl });
  await roleSetup.connect();
  await roleSetup.query(`DO $ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
      CREATE ROLE app_runtime LOGIN;
    END IF;
  END $`);
  await roleSetup.query(`ALTER ROLE app_runtime WITH LOGIN PASSWORD 'integration-runtime-password'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
  await roleSetup.end();
  const { buildServer } = await import('../src/server');
  const { storage } = await import('../src/storage');
  const originalStorageRemove = storage.remove;
  const Pool = pgModule.default.Pool;
  const pool = new Pool({ connectionString: databaseUrl });
  let inventoryAccountId: string | null = null;
  let emptyInventoryAccountId: string | null = null;
  let reminderWorkerAppointmentId = '';
  const inventoryProviderCode = 'integration_test_provider';
  const email = `platform-test-${randomUUID()}@example.test`;
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  let sessionCookie = '';
  let ownerSessionCookie = '';
  let claimSessionCookie = '';
  const pushClientEcdh = createECDH('prime256v1');
  pushClientEcdh.generateKeys();
  const customerSubscription = {
    endpoint: `https://fcm.googleapis.com/fcm/send/integration-${randomUUID()}`,
    keys: {
      p256dh: pushClientEcdh.getPublicKey(undefined, 'uncompressed').toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };

  const extractToken = (html: string, route: 'verify-email' | 'reset-password') => {
    const match = html.match(new RegExp(`/${route}\\?token=([^"&]+)`));
    assert.ok(match, `expected ${route} token in mocked email`);
    return decodeURIComponent(match[1]);
  };

  try {
    app = await buildServer();
    // This long lifecycle integration test exercises many independent API calls.
    // Give each injected request its own synthetic client IP so the production
    // per-IP abuse limiter does not make unrelated assertions order-dependent.
    // Rate-limit behavior is covered separately; this changes test traffic only.
    const originalInject = app.inject.bind(app);
    let integrationRequestIp = 1;
    app.inject = ((options: any) => {
      const n = integrationRequestIp++;
      const remoteAddress = `10.${Math.floor((n - 1) / 65025) % 256}.${Math.floor(((n - 1) % 65025) / 255)}.${((n - 1) % 255) + 1}`;
      return originalInject({ ...options, remoteAddress });
    }) as typeof app.inject;
    await app.ready();

    // The owner provisioning function now follows the persisted administrator
    // default. Configure the disposable Registry's primary server and set an
    // explicit Dedicated policy before exercising the legacy owner lifecycle.
    const storageAdminHeaders = { authorization: `Bearer ${process.env.SUPERADMIN_API_TOKEN}` };
    const primaryStorageServer = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/servers',
      headers: storageAdminHeaders,
      payload: { server_id: 'primary', display_name: 'CI Primary PostgreSQL', provider: 'postgres' },
    });
    assert.equal(primaryStorageServer.statusCode, 200, primaryStorageServer.body);
    const dedicatedStorageDefault = await app.inject({
      method: 'PUT',
      url: '/api/admin/storage/default-policy',
      headers: storageAdminHeaders,
      payload: { default_mode: 'dedicated', default_server_id: 'primary', default_shared_target_id: null },
    });
    assert.equal(dedicatedStorageDefault.statusCode, 200, dedicatedStorageDefault.body);

    const dispatchEventConstraint = await pool.query(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'public.platform_communication_dispatch_queue'::regclass
          AND conname = 'platform_communication_dispatch_queue_event_type_check'`,
    );
    assert.equal(dispatchEventConstraint.rowCount, 1, 'central communication dispatch event constraint must exist');
    assert.match(dispatchEventConstraint.rows[0].definition, /waitlist_rejected/,
      'the registered platform migration must allow waitlist rejection events in the central queue');

    const seededHebrewLegal = await app.inject({ method: 'GET', url: '/api/auth/platform-legal?language=he' });
    assert.equal(seededHebrewLegal.statusCode, 200);
    assert.equal(seededHebrewLegal.json().available, true, 'the registry migration publishes the initial Hebrew legal set');
    assert.equal(seededHebrewLegal.json().version, '2026-12-02-sms-v1');
    assert.match(seededHebrewLegal.json().documents.privacy_policy.body, /Brevo/);

    const englishLegal = await app.inject({ method: 'GET', url: '/api/auth/platform-legal?language=en' });
    assert.equal(englishLegal.statusCode, 200);
    assert.equal(englishLegal.json().available, true, 'English visitors must receive the complete administrator-selected Hebrew fallback');
    assert.equal(englishLegal.json().language, 'he');
    assert.equal(englishLegal.json().requestedLanguage, 'en');

    const staleLegalRegistration = await app.inject({
      remoteAddress: '127.0.0.2',
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `stale-legal-version-${randomUUID()}@example.test`,
        phone: '0501234567',
        password: 'correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentLocale: 'he',
        consentVersion: 'stale-version',
      },
    });
    assert.equal(staleLegalRegistration.statusCode, 409);
    assert.equal(staleLegalRegistration.json().error, 'legal_documents_version_changed');

    const englishFallbackEmail = `english-fallback-${randomUUID()}@example.test`;
    const englishFallbackRegistration = await app.inject({
      remoteAddress: '127.0.0.3',
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: englishFallbackEmail,
        phone: '0501234568',
        password: 'correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentLocale: 'en',
        consentVersion: '2026-12-02-sms-v1',
        preferredLanguage: 'en',
      },
    });
    assert.equal(englishFallbackRegistration.statusCode, 202, 'English visitors can register after being shown the complete Hebrew fallback');
    assert.match(sentEmails[0].subject, /Verify your BTime email address/);
    assert.match(sentEmails[0].htmlContent, /lang="en" dir="ltr"/);
    const englishFallbackUser = await pool.query(
      'SELECT id FROM public.platform_users WHERE email = $1',
      [englishFallbackEmail],
    );
    assert.equal(englishFallbackUser.rowCount, 1);
    const englishFallbackConsents = await pool.query(
      "SELECT consent_locale, consent_version FROM public.platform_user_consents WHERE user_id = $1 AND consent_type IN ('terms_of_use', 'privacy_policy')",
      [englishFallbackUser.rows[0].id],
    );
    assert.equal(englishFallbackConsents.rowCount, 2);
    assert.ok(englishFallbackConsents.rows.every((row) => row.consent_locale === 'he' && row.consent_version === '2026-12-02-sms-v1'),
      'registration stores the actual Hebrew fallback language and version shown to the English visitor');
    const resentVerification = await app.inject({
      method: 'POST',
      url: '/api/auth/resend-verification',
      payload: { email: englishFallbackEmail },
    });
    assert.equal(resentVerification.statusCode, 202);
    assert.equal(sentEmails.length, 2);
    assert.match(sentEmails[1].subject, /Verify your BTime email address/);
    assert.match(sentEmails[1].htmlContent, /lang="en" dir="ltr"/);
    sentEmails.length = 0;

    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email,
        password: 'correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentVersion: '2026-12-02-sms-v1',
      },
    });
    assert.equal(registration.statusCode, 202);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].subject, /אימות/);
    assert.match(sentEmails[0].htmlContent, /lang="he" dir="rtl"/);

    const registrationRow = await pool.query(
      'SELECT id, email_verified_at FROM public.platform_users WHERE email = $1',
      [email],
    );
    assert.equal(registrationRow.rowCount, 1);
    assert.equal(registrationRow.rows[0].email_verified_at, null);
    const registrationPhone = await pool.query('SELECT phone FROM public.platform_users WHERE id = $1', [registrationRow.rows[0].id]);
    assert.equal(registrationPhone.rows[0].phone, null, 'owner registration must work without collecting a phone number');
    const userId = registrationRow.rows[0].id as string;

    const initialConsents = await pool.query(
      'SELECT consent_type, granted, consent_locale, consent_version FROM public.platform_user_consents WHERE user_id = $1',
      [userId],
    );
    assert.equal(initialConsents.rowCount, 4);
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'terms_of_use')?.granted, true);
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'privacy_policy')?.granted, true);
    assert.ok(initialConsents.rows.filter((row) => ['terms_of_use', 'privacy_policy'].includes(row.consent_type)).every((row) => row.consent_locale === 'he'), 'registration records the language of the Hebrew legal documents shown');
    assert.ok(initialConsents.rows.filter((row) => ['terms_of_use', 'privacy_policy'].includes(row.consent_type)).every((row) => row.consent_version === '2026-12-02-sms-v1'), 'registration records the exact legal document version');
    assert.ok(initialConsents.rows.filter((row) => ['marketing_email', 'marketing_sms'].includes(row.consent_type)).every((row) => row.consent_locale === null), 'marketing preferences are not legal document acknowledgements');
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'marketing_email')?.granted, false);
    assert.equal(initialConsents.rows.find((row) => row.consent_type === 'marketing_sms')?.granted, false);

    const verifyToken = extractToken(sentEmails[0].htmlContent, 'verify-email');
    const verification = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-email',
      payload: { token: verifyToken },
    });
    assert.equal(verification.statusCode, 200);
    sessionCookie = String(verification.headers['set-cookie']).split(';')[0];
    assert.match(sessionCookie, /^btime_session=/);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie } });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.email, email);
    const accountAccessBeforeBusiness = await app.inject({ method: 'GET', url: '/api/auth/account-access', headers: { cookie: sessionCookie } });
    assert.equal(accountAccessBeforeBusiness.statusCode, 200, 'a registered account without a business can access account setup');

    assert.equal(me.json().user.preferred_language, 'he', 'new accounts must default to Hebrew');
    const saveLanguage = await app.inject({
      method: 'PUT',
      url: '/api/auth/language',
      headers: { cookie: sessionCookie },
      payload: { language: 'ru' },
    });
    assert.equal(saveLanguage.statusCode, 200);
    assert.deepEqual(saveLanguage.json(), { language: 'ru' });
    const meAfterLanguage = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie } });
    assert.equal(meAfterLanguage.json().user.preferred_language, 'ru', 'account language preference must persist');

    const preferences = await app.inject({ method: 'GET', url: '/api/auth/consents', headers: { cookie: sessionCookie } });
    assert.equal(preferences.statusCode, 200);
    assert.deepEqual(preferences.json(), { marketingEmail: false, marketingSms: false });

    const updatePreferences = await app.inject({
      method: 'PUT',
      url: '/api/auth/consents',
      headers: { cookie: sessionCookie },
      payload: { marketingEmail: true, marketingSms: false },
    });
    assert.equal(updatePreferences.statusCode, 200);
    assert.deepEqual(updatePreferences.json(), { marketingEmail: true, marketingSms: false });

    const consentHistory = await pool.query(
      `SELECT consent_type, granted FROM public.platform_user_consents
        WHERE user_id = $1 AND consent_type IN ('marketing_email', 'marketing_sms')
        ORDER BY recorded_at ASC, id ASC`,
      [userId],
    );
    assert.equal(consentHistory.rowCount, 3);
    assert.equal(consentHistory.rows.filter((row) => row.consent_type === 'marketing_email').length, 2);
    assert.equal(consentHistory.rows.filter((row) => row.consent_type === 'marketing_sms').length, 1);

    const forgot = await app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      payload: { email },
    });
    assert.equal(forgot.statusCode, 202);
    assert.equal(sentEmails.length, 2, 'operational password-reset email must not require marketing consent');
    const resetToken = extractToken(sentEmails[1].htmlContent, 'reset-password');

    const reset = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: resetToken, password: 'new-correct-horse-battery' },
    });
    assert.equal(reset.statusCode, 200);

    const oldSession = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie } });
    assert.equal(oldSession.statusCode, 401, 'password reset must revoke previous sessions');

    const expiredSessionToken = `expired-${randomUUID()}`;
    const expiredSessionHash = createHash('sha256').update(expiredSessionToken).digest();
    const activeSessionToken = `active-${randomUUID()}`;
    const activeSessionHash = createHash('sha256').update(activeSessionToken).digest();
    await pool.query(
      `INSERT INTO public.platform_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() - interval '1 day'), ($1, $3, now() + interval '2 days')`,
      [userId, expiredSessionHash, activeSessionHash],
    );

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'new-correct-horse-battery' },
    });
    assert.equal(login.statusCode, 200);
    const setCookie = String(login.headers['set-cookie']);
    assert.match(setCookie, /Max-Age=259200/);
    const newCookie = setCookie.split(';')[0];
    sessionCookie = newCookie;
    const newSessionToken = decodeURIComponent(newCookie.slice('btime_session='.length));
    const newSessionHash = createHash('sha256').update(newSessionToken).digest();
    const sessionRows = await pool.query(
      `SELECT token_hash, expires_at FROM public.platform_sessions WHERE user_id = $1`,
      [userId],
    );
    assert.equal(sessionRows.rowCount, 2, 'login must remove expired sessions but preserve active sessions');
    assert.ok(sessionRows.rows.some((row) => Buffer.from(row.token_hash).equals(activeSessionHash)));
    assert.ok(!sessionRows.rows.some((row) => Buffer.from(row.token_hash).equals(expiredSessionHash)));
    const createdSession = sessionRows.rows.find((row) => Buffer.from(row.token_hash).equals(newSessionHash));
    assert.ok(createdSession, 'login must create a fresh session');
    const remainingMs = new Date(createdSession.expires_at).getTime() - Date.now();
    assert.ok(remainingMs > 2.99 * 24 * 60 * 60 * 1000 && remainingMs <= 3 * 24 * 60 * 60 * 1000 + 5000,
      'database session expiry must be three days from creation');

    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: newCookie } });
    assert.equal(logout.statusCode, 204);
    const afterLogout = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: newCookie } });
    assert.equal(afterLogout.statusCode, 401);
    const loggedOutRow = await pool.query('SELECT 1 FROM public.platform_sessions WHERE token_hash = $1', [newSessionHash]);
    assert.equal(loggedOutRow.rowCount, 0, 'logout must delete the session row immediately');
    const preservedSession = await pool.query('SELECT 1 FROM public.platform_sessions WHERE token_hash = $1', [activeSessionHash]);
    assert.equal(preservedSession.rowCount, 1, 'logout must not delete another active session');
    await pool.query('DELETE FROM public.platform_sessions WHERE token_hash = $1', [activeSessionHash]);
    const ownerManagementLogin = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { email, password: 'new-correct-horse-battery' },
    });
    assert.equal(ownerManagementLogin.statusCode, 200);
    sessionCookie = String(ownerManagementLogin.headers['set-cookie']).split(';')[0];

    // Exercise the real dedicated-database provisioning path against the disposable CI registry.
    const { provisionBusinessForOwner } = await import('../src/provisioning');
    const businessSlug = `integration-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    let provisioned: Awaited<ReturnType<typeof provisionBusinessForOwner>> | undefined;
    try {
      provisioned = await provisionBusinessForOwner(
        { id: userId, email, phone: '+972501234567' },
        { name: 'Integration Test Business', slug: businessSlug, storefront_language: 'en' },
      );
      assert.match(provisioned.database, /^biz_[a-f0-9]{24}$/);
      const ownerStorageAssignment = await pool.query(
        `SELECT a.storage_mode, t.server_id, t.database_name
           FROM app.tenant_storage_assignments a
           JOIN app.storage_targets t ON t.target_id = a.target_id
          WHERE a.tenant_id = $1`,
        [provisioned.id],
      );
      assert.equal(ownerStorageAssignment.rows[0]?.storage_mode, 'dedicated');
      assert.equal(ownerStorageAssignment.rows[0]?.server_id, 'primary');
      assert.equal(ownerStorageAssignment.rows[0]?.database_name, provisioned.database);
      assert.equal(provisioned.slug, businessSlug);
      const ownerAccountAccess = await app.inject({ method: 'GET', url: '/api/auth/account-access', headers: { cookie: sessionCookie } });
      assert.equal(ownerAccountAccess.statusCode, 200, 'self-registered business owners can access their account');
      assert.match(provisioned.management_url, /^http:\/\/localhost:3000\/manage\/[A-Za-z0-9_-]{43}$/);
      const permanentToken = new URL(provisioned.management_url).pathname.split('/').pop()!;
      const permanentTokenRow = await pool.query(
        'SELECT token_hash, encrypted_token, expires_at, label FROM public.access_tokens WHERE tenant_id = $1',
        [provisioned.id],
      );
      assert.equal(permanentTokenRow.rowCount, 1);
      assert.ok(permanentTokenRow.rows[0].encrypted_token);
      assert.equal(permanentTokenRow.rows[0].expires_at, null);
      assert.equal(permanentTokenRow.rows[0].label, 'permanent seller link');
      assert.ok(!String(permanentTokenRow.rows[0].encrypted_token).includes(permanentToken));

      const anonymousManagement = await app.inject({
        method: 'GET', url: `/api/manage/${permanentToken}/business`,
      });
      assert.equal(anonymousManagement.statusCode, 401, 'claimed businesses must require an owner session');

      const tenantDatabaseUrl = new URL(databaseUrl);
      tenantDatabaseUrl.pathname = `/${provisioned.database}`;
      const tenantDb = new pgModule.default.Client({ connectionString: tenantDatabaseUrl.toString() });
      await tenantDb.connect();
      try {
        const { assertTenantRlsSecurity } = await import('../src/tenantRlsPostflight');
        await assertTenantRlsSecurity(tenantDb, provisioned.database);
        const pushSettings = await tenantDb.query(
          'SELECT seller_enabled, customer_enabled FROM public.push_settings WHERE tenant_id = $1',
          [provisioned.id],
        );
        assert.equal(pushSettings.rowCount, 1, 'self-service provisioning must create Push settings after the tenant business row');
        assert.equal(pushSettings.rows[0].seller_enabled, true);
        assert.equal(pushSettings.rows[0].customer_enabled, true);
        const tenantBusinessConfig = await tenantDb.query(
          'SELECT config FROM public.businesses WHERE id = $1',
          [provisioned.id],
        );
        assert.equal(tenantBusinessConfig.rows[0].config.contact_options.products.crm_enabled, true);
        assert.equal(tenantBusinessConfig.rows[0].config.contact_options.services.calendar_enabled, true);
        assert.equal(tenantBusinessConfig.rows[0].config.storefront_language, 'en', 'new business storefront language must follow the selected owner language');
        const retentionClosedAt = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'retention_closed_at'",
        );
        assert.equal(retentionClosedAt.rowCount, 1, 'newly provisioned businesses must track lead closure timestamps');
        const retentionOpenedAt = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'retention_opened_at'",
        );
        assert.equal(retentionOpenedAt.rowCount, 1, 'newly provisioned businesses must track the current open retention period');
        const oldDeadlineColumn = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'retention_expires_at'",
        );
        assert.equal(oldDeadlineColumn.rowCount, 0, 'legacy hard-coded retention deadline must be removed');

        const appointmentPhoneConstraint = await tenantDb.query(
          "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.appointments'::regclass AND conname = 'appointments_customer_phone_storage_present'",
        );
        assert.ok(appointmentPhoneConstraint.rows[0].definition.includes('customer_phone IS NULL') && appointmentPhoneConstraint.rows[0].definition.includes('customer_phone_encrypted IS NULL') && appointmentPhoneConstraint.rows[0].definition.includes(' OR '));
        const noPhoneStart = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
        const noPhoneAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, start_at, end_at, source, status)
           VALUES ($1, 'Legacy API booking without phone', NULL, NULL, $2, $3, 'manual', 'reserved')
           RETURNING id, customer_phone, customer_phone_encrypted`,
          [provisioned.id, noPhoneStart, new Date(noPhoneStart.getTime() + 30 * 60 * 1000)],
        );
        assert.equal(noPhoneAppointment.rowCount, 1, 'legacy/direct API bookings may be stored without a phone');
        assert.equal(noPhoneAppointment.rows[0].customer_phone, null);
        assert.equal(noPhoneAppointment.rows[0].customer_phone_encrypted, null);
        const communicationLedger = await tenantDb.query(
          "SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c WHERE c.oid = 'public.communication_outbox'::regclass",
        );
        assert.equal(communicationLedger.rowCount, 1, 'freshly provisioned tenants must receive the shared communication ledger');
        assert.equal(communicationLedger.rows[0].relrowsecurity, true);
        assert.equal(communicationLedger.rows[0].relforcerowsecurity, true, 'communication history must retain forced tenant RLS');
        const providerAccountingColumns = await tenantDb.query(
          `SELECT table_name, column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (table_name, column_name) IN (
                ('communication_outbox', 'provider_run_id'),
                ('communication_outbox', 'provider_refunded_units'),
                ('communication_quota_counters', 'provider_units_refunded'),
                ('communication_monthly_summaries', 'provider_units_refunded'),
                ('communication_provider_event_ledger', 'provider_refunded_units'),
                ('communication_outbox', 'appointment_start_at_snapshot'),
                ('communication_outbox', 'appointment_updated_at_snapshot'),
                ('communication_outbox', 'dispatch_not_before'),
                ('customer_communication_preferences', 'reminder_lead_minutes')
              )`,
        );
        assert.equal(providerAccountingColumns.rowCount, 9,
          'newly provisioned tenants must receive provider accounting and appointment version snapshot migrations');
        const tenantMigrationLedger = await tenantDb.query(
          `SELECT version FROM public.tenant_schema_migrations
            WHERE version IN ('tenant-053-provider-run-id.sql', 'tenant-054-provider-refund-accounting.sql', 'tenant-055-disable-whatsapp-business-settings.sql', 'tenant-056-provider-event-monthly-periods.sql', 'tenant-057-communication-appointment-start-snapshot.sql', 'tenant-058-communication-appointment-updated-at-snapshot.sql', 'tenant-059-customer-reviews.sql', 'tenant-060-business-activity-analytics.sql', 'tenant-061-crm-calendar-independent.sql', 'tenant-062-service-whatsapp-crm-mode.sql', 'tenant-063-appointment-customer-name-pii.sql', 'tenant-064-appointment-reminder-lead.sql', 'tenant-065-communication-outbox-scheduled-dispatch.sql', 'tenant-066-appointment-buffer-snapshot.sql', 'tenant-067-appointment-overlap-tenant-scope.sql')`,
        );
        assert.equal(tenantMigrationLedger.rowCount, 15,
          'new tenant provisioning must record communication snapshots, reviews, analytics, CRM/calendar separation, service contact modes, appointment PII, buffer snapshots and tenant-aware overlap');
        const serviceContactDefaults = await tenantDb.query(
          "SELECT config #>> '{contact_options,services,whatsapp_enabled}' AS whatsapp_enabled, config #>> '{contact_options,services,crm_enabled}' AS crm_enabled FROM public.businesses WHERE id = $1",
          [provisioned.id],
        );
        assert.equal(serviceContactDefaults.rows[0]?.whatsapp_enabled, 'false', 'new businesses start with service WhatsApp disabled');
        assert.equal(serviceContactDefaults.rows[0]?.crm_enabled, 'false', 'new businesses must not enable service CRM without WhatsApp');
        // Exercise the real public HTTP routes, not only the visibility helper:
        // enabled reviews can be submitted/reported, and disabling reviews blocks both.
        await tenantDb.query(
          "UPDATE public.businesses SET config = COALESCE(config, '{}'::jsonb) || '{\"reviews\":{\"enabled\":true}}'::jsonb WHERE id = $1",
          [provisioned.id],
        );
        const enabledReview = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews`,
          payload: { rating: 5, display_name: 'Review integration', body: 'Works while enabled' },
        });
        assert.equal(enabledReview.statusCode, 201, enabledReview.body);
        const reviewId = enabledReview.json().review.id as string;
        const enabledReviewReport = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews/${reviewId}/report`,
          payload: { reason: 'other', details: 'Integration test report' },
        });
        assert.equal(enabledReviewReport.statusCode, 201, enabledReviewReport.body);

        await tenantDb.query(
          "UPDATE public.businesses SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{reviews}', '{\"enabled\":false}'::jsonb, true) WHERE id = $1",
          [provisioned.id],
        );
        const disabledReviewSubmission = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews`,
          payload: { rating: 4, body: 'Must be rejected while disabled' },
        });
        assert.equal(disabledReviewSubmission.statusCode, 403, disabledReviewSubmission.body);
        assert.equal(disabledReviewSubmission.json().error, 'reviews_disabled');
        const disabledReviewReport = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/reviews/${reviewId}/report`,
          payload: { reason: 'spam' },
        });
        assert.equal(disabledReviewReport.statusCode, 403, disabledReviewReport.body);
        assert.equal(disabledReviewReport.json().error, 'reviews_disabled');

        // Deleting a CRM inquiry must not delete a future calendar appointment.
        // It only removes the CRM link; the appointment remains reserved and visible in the calendar.
        const crmDeleteLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'approved') RETURNING id",
          [provisioned.id],
        );
        const futureCalendarStart = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
        const crmDeleteAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'CRM deletion must preserve calendar booking', NULL, NULL, $3, $4, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, crmDeleteLead.rows[0].id, futureCalendarStart,
            new Date(futureCalendarStart.getTime() + 30 * 60 * 1000)],
        );
        const crmLeadDeletion = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/leads/${crmDeleteLead.rows[0].id}`,
          headers: { cookie: sessionCookie },
        });
        assert.equal(crmLeadDeletion.statusCode, 204, crmLeadDeletion.body);
        const preservedCalendarAppointment = await tenantDb.query(
          'SELECT status, lead_id, start_at FROM public.appointments WHERE id = $1',
          [crmDeleteAppointment.rows[0].id],
        );
        assert.equal(preservedCalendarAppointment.rowCount, 1,
          'CRM lead deletion must not remove the linked calendar appointment');
        assert.equal(preservedCalendarAppointment.rows[0].status, 'reserved',
          'future calendar appointment must remain reserved after CRM lead deletion');
        assert.equal(preservedCalendarAppointment.rows[0].lead_id, null,
          'the deleted CRM lead must be unlinked without deleting the appointment');
        assert.equal(new Date(preservedCalendarAppointment.rows[0].start_at).getTime(), futureCalendarStart.getTime(),
          'the original future appointment time must remain unchanged');
        const genericPreferences = await tenantDb.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity,
                  count(p.event_type)::int AS preference_count,
                  bool_and(p.channel = 'sms' AND p.enabled) AS default_sms_selected
             FROM pg_class c
             JOIN public.customer_communication_preferences p ON p.tenant_id = $1
            WHERE c.oid = 'public.customer_communication_preferences'::regclass
            GROUP BY c.relrowsecurity, c.relforcerowsecurity`,
          [provisioned.id],
        );
        assert.equal(genericPreferences.rowCount, 1, 'new tenants must receive channel-neutral communication preferences');
        assert.equal(genericPreferences.rows[0].relrowsecurity, true);
        assert.equal(genericPreferences.rows[0].relforcerowsecurity, true,
          'channel-neutral communication preferences must retain forced tenant RLS');
        assert.equal(genericPreferences.rows[0].preference_count, 5,
          'all supported appointment and waitlist events must receive one channel selection');
        assert.equal(genericPreferences.rows[0].default_sms_selected, true,
          'existing seller behavior must migrate to SMS without changing defaults');
        // This lifecycle suite exercises confirmations/updates independently;
        // keep the default-on reminder preference off here to avoid background
        // scheduled messages racing the disposable tenant database teardown.
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisioned.id],
        );
        const legacySmsSettingsTable = await tenantDb.query(
          "SELECT to_regclass('public.customer_sms_settings') AS legacy_table",
        );
        assert.equal(legacySmsSettingsTable.rows[0].legacy_table, null,
          'the old SMS-only settings table must be dropped after preference migration');

        const businessUpdateEvent = await tenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit, status, quota_units)
           VALUES ($1, 'appointment_updated_by_business', 'sms', 'he', 'seller changed appointment', 'GSM-7', 1, true, 'expired', 1)
           RETURNING event_type`,
          [provisioned.id],
        );
        assert.equal(businessUpdateEvent.rows[0].event_type, 'appointment_updated_by_business',
          'the outbox event constraint must allow seller-initiated appointment updates');

        await tenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit,
              status, quota_units, idempotency_key)
           VALUES ($1, 'appointment_confirmation', 'sms', 'he', 'idempotency integration message',
                   'GSM-7', 1, true, 'pending_dispatch', 1, 'ci-communication-event-key')`,
          [provisioned.id],
        );
        await assert.rejects(
          tenantDb.query(
            `INSERT INTO public.communication_outbox
               (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit,
                status, quota_units, idempotency_key)
             VALUES ($1, 'appointment_confirmation', 'sms', 'he', 'duplicate integration message',
                     'GSM-7', 1, true, 'pending_dispatch', 1, 'ci-communication-event-key')`,
            [provisioned.id],
          ),
          (error: { code?: string }) => error.code === '23505',
          'a repeated event idempotency key must be rejected by PostgreSQL',
        );
        await assert.rejects(
          tenantDb.query(
            `INSERT INTO public.communication_outbox
               (tenant_id, event_type, channel, language, message_text, status, quota_units, idempotency_key)
             VALUES ($1, 'appointment_confirmation', 'whatsapp', 'he', 'cross-channel duplicate',
                     'pending_dispatch', 1, 'ci-communication-event-key')`,
            [provisioned.id],
          ),
          (error: { code?: string }) => error.code === '23505',
          'the same business event must not be queued through a second channel',
        );

        const quotaSecurity = await tenantDb.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity
             FROM pg_class c
            WHERE c.oid = 'public.communication_quota_counters'::regclass`,
        );
        assert.equal(quotaSecurity.rowCount, 1);
        assert.equal(quotaSecurity.rows[0].relrowsecurity, true);
        assert.equal(quotaSecurity.rows[0].relforcerowsecurity, true,
          'BTime quota counters must retain forced tenant RLS');

        const provisionedTenantId = provisioned.id;
        const quotaPool = new Pool({ connectionString: tenantDatabaseUrl.toString(), max: 2 });
        try {
          const reserveOneUnit = async () => {
            const client = await quotaPool.connect();
            try {
              await client.query('BEGIN');
              await client.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
              const reserved = await client.query(
                `INSERT INTO public.communication_quota_counters
                   (tenant_id, channel, period_start, provider_quota_units_reserved)
                 VALUES (app.current_tenant_id(), 'sms', date_trunc('month', now() AT TIME ZONE 'UTC')::date, 1)
                 ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
                   SET provider_quota_units_reserved = communication_quota_counters.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved,
                       updated_at = now()
                 WHERE communication_quota_counters.provider_quota_units_reserved
                     + communication_quota_counters.provider_quota_units_used
                     + EXCLUDED.provider_quota_units_reserved <= 1
                 RETURNING provider_quota_units_reserved`,
              );
              await client.query('COMMIT');
              return reserved.rowCount;
            } catch (error) {
              await client.query('ROLLBACK').catch(() => {});
              throw error;
            } finally {
              client.release();
            }
          };
          const reservations = await Promise.all([reserveOneUnit(), reserveOneUnit()]);
          assert.deepEqual(reservations.sort(), [0, 1],
            'two concurrent reservations for the final unit must never exceed the monthly quota');
          const used = await tenantDb.query(
            `SELECT provider_quota_units_reserved FROM public.communication_quota_counters
              WHERE tenant_id = $1 AND channel = 'sms'
                AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
            [provisionedTenantId],
          );
          assert.equal(Number(used.rows[0]?.provider_quota_units_reserved ?? 0), 1);
        } finally {
          await quotaPool.end();
          await tenantDb.query('DELETE FROM public.communication_quota_counters WHERE tenant_id = $1', [provisionedTenantId]);
        }

        // Exercise the full provider-free preparation path: platform entitlement,
        // atomic tenant quota, tenant outbox, central relay and preparation worker.
        await tenantDb.query("DELETE FROM public.communication_outbox WHERE idempotency_key = 'ci-communication-event-key'");
        const plan = await pool.query(
          `SELECT COALESCE(plan_code, 'standard') AS plan_code
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisionedTenantId],
        );
        const planCode = plan.rows[0]?.plan_code ?? 'standard';
        const originalPlanLimit = await pool.query(
          `SELECT enabled, monthly_limit FROM public.platform_communication_plan_limits
            WHERE plan_code = $1 AND channel = 'sms'`,
          [planCode],
        );
        const originalEntitlement = await pool.query(
          `SELECT enabled FROM public.platform_channel_entitlements
            WHERE tenant_id = $1 AND channel = 'sms'`,
          [provisionedTenantId],
        );
        const originalSubscription = await pool.query(
          `SELECT status, trial_ends_at, current_period_ends_at
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisionedTenantId],
        );
        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = true, monthly_limit = 1000, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [planCode],
        );
        await pool.query(
          `UPDATE public.platform_channel_entitlements
              SET enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND channel = 'sms'`,
          [provisionedTenantId],
        );
        await pool.query(
          `UPDATE public.platform_subscriptions
              SET status = 'active', current_period_ends_at = now() + interval '30 days'
            WHERE tenant_id = $1`,
          [provisionedTenantId],
        );

        // Exercise reminder creation, idempotency, rescheduling and cancellation
        // directly, without waking the background Relay in this disposable test.
        const { withTenant } = await import('../src/db');
        const { scheduleAppointmentReminder } = await import('../src/appointmentReminderScheduling');
        const { supersedePendingAppointmentCommunicationsBestEffort } = await import('../src/communicationOutbox');
        const { encryptCustomerPii: encryptReminderCustomerPii } = await import('../src/customerPiiCrypto');
        const reminderStart = new Date(Date.now() + 4 * 60 * 60 * 1000);
        const reminderAppointmentId = await withTenant(provisioned!.id, async (db) => {
          await db.query(
            "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, noPhoneAppointment.rows[0].id), false,
            'appointments without a phone number must not receive reminders');
          const nearStart = new Date(Date.now() + 60 * 60 * 1000);
          const nearAppointment = await db.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Near-window reminder integration', NULL, $2, 'en', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisioned!.id, encryptReminderCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234568'),
             nearStart, new Date(nearStart.getTime() + 30 * 60 * 1000)],
          );
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, nearAppointment.rows[0].id), false,
            'an initial booking inside the lead window must not receive an immediate second message');
          await db.query('DELETE FROM public.appointments WHERE id = $1', [nearAppointment.rows[0].id]);
          const inserted = await db.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Reminder integration', NULL, $2, 'ru', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisioned!.id, encryptReminderCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
             reminderStart, new Date(reminderStart.getTime() + 30 * 60 * 1000)],
          );
          const appointmentId = inserted.rows[0].id as string;
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, appointmentId), true);
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, appointmentId), false,
            'retries for the same appointment start must not create duplicate reminder Outbox rows');
          const firstReminder = await db.query(
            `SELECT event_type, language, idempotency_key, dispatch_not_before, status
               FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'`,
            [appointmentId],
          );
          assert.equal(firstReminder.rowCount, 1);
          assert.equal(firstReminder.rows[0].language, 'ru', 'reminder language must follow the stored customer language');
          assert.equal(firstReminder.rows[0].status, 'pending_dispatch');
          assert.equal(new Date(firstReminder.rows[0].dispatch_not_before).getTime(),
            reminderStart.getTime() - 120 * 60 * 1000, 'NULL lead preference must use the two-hour default');

          await db.query("UPDATE public.appointments SET service_name = 'Reminder integration updated' WHERE id = $1", [appointmentId]);
          const preserved = await supersedePendingAppointmentCommunicationsBestEffort(db, appointmentId, {
            preserveReminderForSameStart: true,
          });
          assert.deepEqual(preserved, [], 'service-only edits must preserve the reminder when start_at is unchanged');
          const unchangedReminder = await db.query(
            "SELECT status FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'",
            [appointmentId],
          );
          assert.equal(unchangedReminder.rows[0].status, 'pending_dispatch');

          await supersedePendingAppointmentCommunicationsBestEffort(db, appointmentId);
          const newStart = new Date(reminderStart.getTime() + 60 * 60 * 1000);
          await db.query('UPDATE public.appointments SET start_at = $1, end_at = $2 WHERE id = $3',
            [newStart, new Date(newStart.getTime() + 30 * 60 * 1000), appointmentId]);
          assert.equal(await scheduleAppointmentReminder(db, provisioned!.id, appointmentId, { allowDueNow: true }), true);
          const remindersAfterReschedule = await db.query(
            `SELECT status, idempotency_key, dispatch_not_before
               FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'
              ORDER BY dispatch_not_before`,
            [appointmentId],
          );
          assert.equal(remindersAfterReschedule.rowCount, 2);
          assert.equal(remindersAfterReschedule.rows[0].status, 'cancelled');
          assert.equal(remindersAfterReschedule.rows[1].status, 'pending_dispatch');
          assert.notEqual(remindersAfterReschedule.rows[0].idempotency_key, remindersAfterReschedule.rows[1].idempotency_key,
            'a changed appointment start must receive a new reminder identity');

          await supersedePendingAppointmentCommunicationsBestEffort(db, appointmentId);
          const cancelledReminder = await db.query(
            "SELECT status FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder' AND status = 'pending_dispatch'",
            [appointmentId],
          );
          assert.equal(cancelledReminder.rowCount, 0, 'cancelling an appointment must cancel its unsent reminder');
          await db.query('DELETE FROM public.communication_outbox WHERE appointment_id = $1', [appointmentId]);
          await db.query('DELETE FROM public.appointments WHERE id = $1', [appointmentId]);
          await db.query(
            "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          return appointmentId;
        });
        assert.ok(reminderAppointmentId);

        const { writeAuthorizedCommunicationBestEffort } = await import('../src/communicationOutbox');
        const { scheduleAppointmentReminder: scheduleWorkerReminder } = await import('../src/appointmentReminderScheduling');
        const { encryptCustomerPii: encryptReminderWorkerPhone } = await import('../src/customerPiiCrypto');
        const { cancelCommunicationDispatchJobsBestEffort, expireStaleProviderReadyMessages, relayTenantCommunicationOutbox, runCommunicationWorker } = await import('../src/communicationQueue');
        const providerReadyEventKey = 'integration-provider-ready-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedCommunication = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: providerReadyEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'תור בדיקת סימולציה',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedCommunication, true, 'authorized communication must persist an Outbox intent without reserving quota');

          await tenantDb.query(
            "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          const reminderWorkerStart = new Date(Date.now() + 119 * 60 * 1000);
          const reminderWorkerAppointment = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Reminder worker integration', NULL, $2, 'ru', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisionedTenantId, encryptReminderWorkerPhone(provisionedTenantId, 'appointments', 'customer_phone', '+972501234569'),
             reminderWorkerStart, new Date(reminderWorkerStart.getTime() + 30 * 60 * 1000)],
          );
          reminderWorkerAppointmentId = reminderWorkerAppointment.rows[0].id as string;
          assert.equal(await scheduleWorkerReminder(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            reminderWorkerAppointmentId,
            { allowDueNow: true },
          ), true, 'a rescheduled reminder inside the grace window must enter the shared Outbox');

          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        const providerReadyOutbox = await tenantDb.query(
          `SELECT id, status, provider_status, provider_quota_units_reserved,
                  provider_quota_units_consumed, provider_billed_units
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerReadyEventKey],
        );
        assert.equal(providerReadyOutbox.rowCount, 1);
        assert.equal(providerReadyOutbox.rows[0].status, 'pending_dispatch');
        assert.equal(providerReadyOutbox.rows[0].provider_status, null);
        assert.equal(Number(providerReadyOutbox.rows[0].provider_quota_units_reserved), 0,
          'Outbox creation must not reserve business quota before the central Worker runs');
        assert.equal(Number(providerReadyOutbox.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(providerReadyOutbox.rows[0].provider_billed_units), 0);

        const { recordCommunicationProviderResponse } = await import('../src/communicationOutbox');
        const prematureProviderResponse = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'accepted',
          responseAt: new Date(),
          source: 'api_response',
          eventId: 'integration-premature-provider-event-' + randomUUID(),
        });
        assert.equal(prematureProviderResponse, false,
          'provider response must not be accepted before internal processing succeeds');

        // The central Worker requires a centrally configured admin inventory route; Relay only creates the reference.
        await pool.query(
          `INSERT INTO public.platform_communication_providers
             (provider_code, display_name, adapter_key, supported_channels, enabled)
           VALUES ($1, 'Integration Test Provider', 'integration_test', ARRAY['sms']::text[], true)
           ON CONFLICT (provider_code) DO UPDATE SET enabled = true`,
          [inventoryProviderCode],
        );
        const inventoryAccount = await pool.query(
          `INSERT INTO public.platform_communication_provider_accounts
             (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
           VALUES ($1, 'sms', 'Integration Test SMS account', $2, true, 'btime_sms_segments')
           RETURNING id`,
          [inventoryProviderCode, 'test-' + randomUUID()],
        );
        inventoryAccountId = inventoryAccount.rows[0].id as string;
        await pool.query(
          `INSERT INTO public.platform_communication_provider_channel_routes (channel, account_id, enabled)
           VALUES ('sms', $1, true)
           ON CONFLICT (channel) DO UPDATE SET account_id = EXCLUDED.account_id, enabled = true`,
          [inventoryAccountId],
        );
        await pool.query(
          `INSERT INTO public.platform_communication_provider_inventory_events
             (account_id, event_type, idempotency_key, units, available_delta, purchased_delta, reason)
           VALUES ($1, 'opening_balance', 'platform-auth-inventory-opening', 100, 100, 100,
                   'Integration test opening stock')`,
          [inventoryAccountId],
        );

        const relayed = await relayTenantCommunicationOutbox(provisionedTenantId);
        assert.equal(relayed, 2, 'confirmation and reminder Outbox events must be relayed to the same central queue');
        const workerResult = await runCommunicationWorker();
        assert.equal(workerResult.readyForProvider, 1, 'the shared Worker must prepare the first tenant-head message without sending');
        const reminderWorkerResult = await runCommunicationWorker();
        assert.equal(reminderWorkerResult.readyForProvider, 1,
          'the same Worker must process the reminder on the next tenant FIFO turn without a provider');
        const providerReadyMessage = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved,
                  provider_quota_units_consumed, provider_billed_units
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerReadyEventKey],
        );
        assert.equal(providerReadyMessage.rows[0].status, 'ready_for_provider');
        
        assert.equal(providerReadyMessage.rows[0].provider_status, null,
          'internal preparation success must not be mistaken for provider acceptance');
        assert.equal(Number(providerReadyMessage.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(providerReadyMessage.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(providerReadyMessage.rows[0].provider_billed_units), 0);
        const reminderWorkerOutbox = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved,
                  provider_quota_units_consumed, provider_billed_units, dispatch_not_before
             FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'`,
          [reminderWorkerAppointmentId],
        );
        assert.equal(reminderWorkerOutbox.rowCount, 1);
        assert.equal(reminderWorkerOutbox.rows[0].status, 'ready_for_provider',
          'appointment reminders must reach the same provider-ready stage as confirmations');
        assert.equal(reminderWorkerOutbox.rows[0].provider_status, null,
          'without an active provider the reminder must not be marked accepted or sent');
        assert.equal(Number(reminderWorkerOutbox.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(reminderWorkerOutbox.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(reminderWorkerOutbox.rows[0].provider_billed_units), 0);

        await tenantDb.query('BEGIN');
        let reminderSupersededIds: string[] = [];
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          reminderSupersededIds = await supersedePendingAppointmentCommunicationsBestEffort(
            tenantDb as unknown as import('pg').PoolClient, reminderWorkerAppointmentId,
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await cancelCommunicationDispatchJobsBestEffort(provisionedTenantId, reminderSupersededIds);
        await pool.query(
          "DELETE FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])",
          [provisionedTenantId, reminderSupersededIds],
        );
        await tenantDb.query(
          "DELETE FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_reminder'",
          [reminderWorkerAppointmentId],
        );
        await tenantDb.query('DELETE FROM public.appointments WHERE id = $1', [reminderWorkerAppointmentId]);
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisionedTenantId],
        );

        // Verify the same reminder stops at the existing no-provider block,
        // without consuming quota or pretending a provider accepted the message.
        await pool.query(
          "UPDATE public.platform_communication_provider_channel_routes SET enabled = false WHERE channel = 'sms'",
        );
        const noProviderStart = new Date(Date.now() + 119 * 60 * 1000);
        let noProviderReminderAppointmentId = '';
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = app.current_tenant_id() AND event_type = 'appointment_reminder'",
          );
          const insertedNoProviderReminder = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
                start_at, end_at, source, status)
             VALUES ($1, 'Reminder no-provider integration', NULL, $2, 'en', $3, $4, 'manual', 'reserved')
             RETURNING id`,
            [provisionedTenantId, encryptReminderWorkerPhone(provisionedTenantId, 'appointments', 'customer_phone', '+972501234570'),
             noProviderStart, new Date(noProviderStart.getTime() + 30 * 60 * 1000)],
          );
          noProviderReminderAppointmentId = insertedNoProviderReminder.rows[0].id as string;
          assert.equal(await scheduleWorkerReminder(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            noProviderReminderAppointmentId,
            { allowDueNow: true },
          ), true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1,
          'the due reminder must enter the existing central queue before provider routing');
        await runCommunicationWorker();
        const noProviderReminder = await tenantDb.query(
          `SELECT id, status, last_error_code, provider_status,
                  provider_quota_units_reserved, provider_quota_units_consumed, provider_billed_units
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_reminder'`,
          [noProviderReminderAppointmentId],
        );
        assert.equal(noProviderReminder.rowCount, 1);
        assert.equal(noProviderReminder.rows[0].status, 'blocked');
        assert.equal(noProviderReminder.rows[0].last_error_code, 'no_active_provider_route');
        assert.equal(noProviderReminder.rows[0].provider_status, null);
        assert.equal(Number(noProviderReminder.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(noProviderReminder.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(noProviderReminder.rows[0].provider_billed_units), 0);
        await pool.query(
          "UPDATE public.platform_communication_provider_channel_routes SET enabled = true WHERE channel = 'sms'",
        );
        await pool.query(
          "DELETE FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2",
          [provisionedTenantId, noProviderReminder.rows[0].id],
        );
        await tenantDb.query('DELETE FROM public.communication_outbox WHERE id = $1', [noProviderReminder.rows[0].id]);
        await tenantDb.query('DELETE FROM public.appointments WHERE id = $1', [noProviderReminderAppointmentId]);
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisionedTenantId],
        );

        // Any appointment edit, even a service-name-only change, invalidates older unsent messages.
        await tenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [provisionedTenantId]);
        const serviceEditStart = new Date(Date.now() + 61 * 24 * 60 * 60 * 1000);
        const serviceEditAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, start_at, end_at, source, status)
           VALUES ($1, 'Original service snapshot test', NULL, NULL, $2, $3, 'manual', 'reserved')
           RETURNING id`,
          [provisionedTenantId, serviceEditStart, new Date(serviceEditStart.getTime() + 30 * 60 * 1000)],
        );
        const serviceEditEventKey = 'integration-service-edit-snapshot-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedServiceEditMessage = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: serviceEditAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: serviceEditEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'הודעה ישנה לפני שינוי שירות',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedServiceEditMessage, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET service_name = 'Updated service after Outbox creation'
              WHERE id = $1`,
            [serviceEditAppointment.rows[0].id],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        await relayTenantCommunicationOutbox(provisionedTenantId);
        await runCommunicationWorker();
        const staleServiceEditMessage = await tenantDb.query(
          `SELECT status, last_error_code, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [serviceEditEventKey],
        );
        assert.equal(staleServiceEditMessage.rows[0].status, 'expired',
          'service-only appointment edits must expire the previous Outbox message');
        assert.equal(staleServiceEditMessage.rows[0].last_error_code, 'appointment_updated_since_message_created');
        assert.equal(Number(staleServiceEditMessage.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(staleServiceEditMessage.rows[0].provider_units_reserved), 0);

        const acceptedAt = new Date();
        const providerRunId = 'integration-run-' + randomUUID();
        const providerAccepted = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerRunId,
          providerStatus: 'accepted',
          responseAt: acceptedAt,
          source: 'api_response',
          eventId: 'integration-provider-accepted-' + randomUUID(),
        });
        assert.equal(providerAccepted, true, 'a provider response must update the same internally successful Outbox row');
        const afterAccepted = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_consumed, provider_run_id
             FROM public.communication_outbox WHERE id = $1`,
          [providerReadyOutbox.rows[0].id],
        );
        assert.equal(Number(afterAccepted.rows[0].provider_quota_units_reserved), 1,
          'accepted is only acknowledgement; the business reservation remains held');
        assert.equal(Number(afterAccepted.rows[0].provider_quota_units_consumed), 0,
          'accepted must not consume business quota');
        assert.equal(afterAccepted.rows[0].provider_run_id, providerRunId,
          'the provider batch/run id is stored separately from the individual provider message id');
        const acceptedQueueRun = await pool.query(
          `SELECT provider_run_id FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, providerReadyOutbox.rows[0].id],
        );
        assert.equal(acceptedQueueRun.rows[0].provider_run_id, providerRunId,
          'the provider run id is mirrored to the central queue for webhook correlation');

        // A later-arriving but earlier lifecycle stage must not move the provider
        // state or its timestamp forward and thereby hide a valid sent event.
        const lateSubmittedAt = new Date(acceptedAt.getTime() + 2_000);
        const lateSubmitted = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'submitted',
          responseAt: lateSubmittedAt,
          source: 'webhook',
          eventId: 'integration-provider-late-submitted-' + randomUUID(),
        });
        assert.equal(lateSubmitted, true, 'late provider events are recorded even when they cannot regress the current state');
        const sentAt = new Date(acceptedAt.getTime() + 1_000);
        const providerSent = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerReadyOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'sent',
          responseAt: sentAt,
          source: 'webhook',
          eventId: 'integration-provider-sent-' + randomUUID(),
        });
        assert.equal(providerSent, true, 'a valid sent progression must still apply after a rejected late submitted event');

        const providerFinal = await tenantDb.query(
          `SELECT status, provider_status, provider_response_at,
                  provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox WHERE id = $1`,
          [providerReadyOutbox.rows[0].id],
        );
        assert.equal(providerFinal.rows[0].status, 'ready_for_provider',
          'provider response must not overwrite the internal processing status');
        assert.equal(providerFinal.rows[0].provider_status, 'sent',
          'a later valid provider progression must apply after a newer but regressive event was ignored');
        assert.equal(new Date(providerFinal.rows[0].provider_response_at).getTime(), sentAt.getTime(),
          'the provider response timestamp must remain tied to the latest valid lifecycle transition');
        assert.equal(Number(providerFinal.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(providerFinal.rows[0].provider_quota_units_consumed), 1);
        const inventoryAfterSent = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryAfterSent.rows[0].reserved_units), 0);
        assert.equal(Number(inventoryAfterSent.rows[0].consumed_units), 1,
          'admin inventory is consumed only after provider sent/delivered confirmation');
        assert.equal(Number(inventoryAfterSent.rows[0].available_units), 99);

        const centralQueueState = await pool.query(
          `SELECT status, attempt_count, provider_status FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, providerReadyOutbox.rows[0].id],
        );
        assert.equal(centralQueueState.rows[0].status, 'completed');
        assert.equal(centralQueueState.rows[0].provider_status, 'sent',
          'provider acceptance must be mirrored without replacing the internal completed status');
        assert.equal(Number(centralQueueState.rows[0].attempt_count), 1);
        const providerUsage = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(providerUsage.rows[0]?.provider_quota_units_reserved ?? 0), 0);
        assert.equal(Number(providerUsage.rows[0]?.provider_quota_units_used ?? 0), 1,
          'BTime quota becomes consumed only after provider sent/delivered confirmation');

        const providerFailureEventKey = 'integration-provider-failure-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedProviderFailure = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: providerFailureEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת כשל ספק',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedProviderFailure, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const providerFailureWorker = await runCommunicationWorker();
        assert.equal(providerFailureWorker.readyForProvider, 1);
        const providerFailureOutbox = await tenantDb.query(
          `SELECT id, status, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerFailureEventKey],
        );
        assert.equal(providerFailureOutbox.rows[0].status, 'ready_for_provider');
        assert.equal(Number(providerFailureOutbox.rows[0].provider_quota_units_reserved), 1);
        const providerRejected = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerFailureOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'rejected',
          responseAt: new Date(),
          source: 'api_response',
          eventId: 'integration-provider-rejected-' + randomUUID(),
        });
        assert.equal(providerRejected, true);
        const rejectedWithoutBillingEvidence = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved, provider_quota_units_consumed,
                  provider_units_reserved, provider_billing_confirmed
             FROM public.communication_outbox WHERE id = $1`,
          [providerFailureOutbox.rows[0].id],
        );
        assert.equal(rejectedWithoutBillingEvidence.rows[0].status, 'ready_for_provider',
          'provider rejection must not overwrite internal internal preparation success');
        assert.equal(rejectedWithoutBillingEvidence.rows[0].provider_status, 'rejected');
        assert.equal(Number(rejectedWithoutBillingEvidence.rows[0].provider_quota_units_reserved), 0,
          'BTime quota is released on a definitive pre-send failure independently from supplier billing');
        assert.equal(Number(rejectedWithoutBillingEvidence.rows[0].provider_units_reserved), 1,
          'admin inventory remains reserved while supplier billing is unknown');
        assert.equal(Number(rejectedWithoutBillingEvidence.rows[0].provider_quota_units_consumed), 0);
        assert.equal(rejectedWithoutBillingEvidence.rows[0].provider_billing_confirmed, false);
        const inventoryWithoutBillingEvidence = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryWithoutBillingEvidence.rows[0].reserved_units), 1,
          'a provider failure without explicit billing evidence must retain admin inventory');
        assert.equal(Number(inventoryWithoutBillingEvidence.rows[0].consumed_units), 1);
        assert.equal(Number(inventoryWithoutBillingEvidence.rows[0].available_units), 98,
          'available inventory excludes both the earlier consumed unit and this unresolved reservation');

        const providerNoChargeConfirmed = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: providerFailureOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'rejected',
          responseAt: new Date(Date.now() + 1000),
          source: 'reconciliation',
          eventId: 'integration-provider-no-charge-' + randomUUID(),
          providerBilledUnits: 0,
        });
        assert.equal(providerNoChargeConfirmed, true);
        const rejectedFinal = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved, provider_quota_units_consumed,
                  provider_units_reserved, provider_billing_confirmed
             FROM public.communication_outbox WHERE id = $1`,
          [providerFailureOutbox.rows[0].id],
        );
        assert.equal(rejectedFinal.rows[0].provider_billing_confirmed, true,
          'explicit zero-billing evidence is persisted separately from missing evidence');
        assert.equal(Number(rejectedFinal.rows[0].provider_units_reserved), 0,
          'the tenant reservation projection is cleared when the supplier confirms no billing');
        const inventoryAfterRejected = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryAfterRejected.rows[0].reserved_units), 0,
          'explicit zero-billing evidence plus definitive rejection releases admin inventory');
        assert.equal(Number(inventoryAfterRejected.rows[0].consumed_units), 1);
        assert.equal(Number(inventoryAfterRejected.rows[0].available_units), 99,
          'releasing the second reservation restores only that unit; the earlier accepted send remains consumed');
        const centralRejected = await pool.query(
          `SELECT status, provider_status FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, providerFailureOutbox.rows[0].id],
        );
        assert.equal(centralRejected.rows[0].status, 'completed',
          'provider rejection must not mark the internal dispatch job failed');
        assert.equal(centralRejected.rows[0].provider_status, 'rejected');

        // A provider-confirmed pre-carrier failure returns supplier credits.
        const providerRefundEventKey = 'integration-provider-refund-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedProviderRefund = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: providerRefundEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת זיכוי ספק',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedProviderRefund, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const providerRefundWorker = await runCommunicationWorker();
        assert.equal(providerRefundWorker.readyForProvider, 1);
        const providerRefundOutbox = await tenantDb.query(
          `SELECT id FROM public.communication_outbox WHERE idempotency_key = $1`,
          [providerRefundEventKey],
        );
        const refundCommunicationId = String(providerRefundOutbox.rows[0].id);
        const refundRunId = 'integration-vibrate-refund-run-' + randomUUID();
        const refundAcceptedAt = new Date();
        assert.equal(await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerName: 'vibrate',
          providerRunId: refundRunId,
          providerStatus: 'accepted',
          responseAt: refundAcceptedAt,
          source: 'api_response',
          eventId: 'integration-vibrate-refund-accepted-' + randomUUID(),
          providerBilledUnits: 1,
        }), true);
        const refundMessageId = 'integration-vibrate-message-' + randomUUID();
        const refundFailedAt = new Date(refundAcceptedAt.getTime() + 1000);
        const refundFailureEventId = 'vibrate:' + createHash('sha256')
          .update(refundMessageId + ':failed').digest('hex');
        assert.equal(await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerName: 'vibrate',
          providerMessageId: refundMessageId,
          providerRunId: refundRunId,
          providerStatus: 'failed',
          responseCode: 'SMPP_NO_RESPONSE',
          responseAt: refundFailedAt,
          source: 'webhook',
          eventId: refundFailureEventId,
        }), true);
        const { recordCommunicationProviderRefund } = await import('../src/communicationOutbox');
        assert.equal(await recordCommunicationProviderRefund({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerMessageId: refundMessageId,
          eventId: refundFailureEventId,
          responseAt: refundFailedAt,
        }), true);
        assert.equal(await recordCommunicationProviderRefund({
          tenantId: provisionedTenantId,
          communicationId: refundCommunicationId,
          providerMessageId: refundMessageId,
          eventId: refundFailureEventId,
          responseAt: refundFailedAt,
        }), true, 'replaying the same refund event must remain idempotent');
        const refundedOutbox = await tenantDb.query(
          `SELECT provider_billed_units, provider_refunded_units,
                  provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox WHERE id = $1`,
          [refundCommunicationId],
        );
        assert.equal(Number(refundedOutbox.rows[0].provider_billed_units), 1);
        assert.equal(Number(refundedOutbox.rows[0].provider_refunded_units), 1);
        assert.equal(Number(refundedOutbox.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(refundedOutbox.rows[0].provider_quota_units_consumed), 0,
          'a pre-carrier failure releases the BTime quota reservation');
        const refundedQuota = await tenantDb.query(
          `SELECT provider_units_billed, provider_units_refunded
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(refundedQuota.rows[0].provider_units_billed), 1);
        assert.equal(Number(refundedQuota.rows[0].provider_units_refunded), 1);
        const tenantRefundSummary = await tenantDb.query(
          `SELECT provider_units_billed, provider_units_refunded
             FROM public.communication_monthly_summaries
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(tenantRefundSummary.rows[0].provider_units_billed), 1);
        assert.equal(Number(tenantRefundSummary.rows[0].provider_units_refunded), 1);
        const inventoryAfterRefund = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [inventoryAccountId],
        );
        assert.equal(Number(inventoryAfterRefund.rows[0].available_units), 99,
          'supplier refund returns one unit to the available provider inventory');
        assert.equal(Number(inventoryAfterRefund.rows[0].reserved_units), 0);
        assert.equal(Number(inventoryAfterRefund.rows[0].consumed_units), 2,
          'gross historical consumption remains auditable after the supplier credit');
        const refundMovementCount = await pool.query(
          `SELECT count(*)::int AS count
             FROM public.platform_communication_provider_inventory_events
            WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3
              AND event_type = 'refund'`,
          [inventoryAccountId, provisionedTenantId, refundCommunicationId],
        );
        assert.equal(Number(refundMovementCount.rows[0].count), 1,
          'the supplier refund is recorded once in the append-only inventory ledger');
        const centralRefundSummary = await pool.query(
          `SELECT provider_units_refunded
             FROM public.platform_communication_monthly_summaries
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(centralRefundSummary.rows[0].provider_units_refunded), 1);

        // Capacity shortage keeps the eligible intent in the central queue.
        // When inventory is later added, the same message is retried and prepared.
        const emptyInventoryAccount = await pool.query(
          `INSERT INTO public.platform_communication_provider_accounts
             (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
           VALUES ($1, 'sms', 'Integration Test Empty SMS account', $2, true, 'btime_sms_segments')
           RETURNING id`,
          [inventoryProviderCode, 'empty-' + randomUUID()],
        );
        emptyInventoryAccountId = emptyInventoryAccount.rows[0].id as string;
        await pool.query(
          `INSERT INTO public.platform_communication_provider_channel_routes (channel, account_id, enabled)
           VALUES ('sms', $1, true)
           ON CONFLICT (channel) DO UPDATE SET account_id = EXCLUDED.account_id, enabled = true`,
          [emptyInventoryAccountId],
        );
        const capacityWaitEventKey = 'integration-capacity-wait-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedCapacityWait = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: capacityWaitEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת המתנה למלאי',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedCapacityWait, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const capacityWaitWorker = await runCommunicationWorker();
        assert.equal(capacityWaitWorker.readyForProvider, 0);
        const capacityWaitOutbox = await tenantDb.query(
          `SELECT id, status, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [capacityWaitEventKey],
        );
        assert.equal(capacityWaitOutbox.rows[0].status, 'waiting_for_capacity');
        assert.equal(Number(capacityWaitOutbox.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(capacityWaitOutbox.rows[0].provider_units_reserved), 0);
        const capacityWaitQueue = await pool.query(
          `SELECT status, attempt_count, capacity_attempt_count
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, capacityWaitOutbox.rows[0].id],
        );
        assert.equal(capacityWaitQueue.rows[0].status, 'waiting_for_capacity');
        assert.equal(Number(capacityWaitQueue.rows[0].capacity_attempt_count), 1);

        await pool.query(
          `INSERT INTO public.platform_communication_provider_inventory_events
             (account_id, event_type, idempotency_key, units, available_delta, purchased_delta, reason)
           VALUES ($1, 'opening_balance', $2, 10, 10, 10, 'Capacity became available during integration test')`,
          [emptyInventoryAccountId, 'capacity-opening-' + randomUUID()],
        );
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET available_at = now()
            WHERE tenant_id = $1 AND communication_id = $2 AND status = 'waiting_for_capacity'`,
          [provisionedTenantId, capacityWaitOutbox.rows[0].id],
        );
        const capacityReadyWorker = await runCommunicationWorker();
        assert.equal(capacityReadyWorker.readyForProvider, 1);
        const capacityReadyOutbox = await tenantDb.query(
          `SELECT status, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE id = $1`,
          [capacityWaitOutbox.rows[0].id],
        );
        assert.equal(capacityReadyOutbox.rows[0].status, 'ready_for_provider');
        assert.equal(Number(capacityReadyOutbox.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(capacityReadyOutbox.rows[0].provider_units_reserved), 1);
        const capacityReadyQueue = await pool.query(
          `SELECT status, attempt_count, capacity_attempt_count, provider_inventory_reserved_units
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, capacityWaitOutbox.rows[0].id],
        );
        assert.equal(capacityReadyQueue.rows[0].status, 'completed');
        assert.equal(Number(capacityReadyQueue.rows[0].attempt_count), Number(capacityWaitQueue.rows[0].attempt_count),
          'capacity retry must not consume a technical retry attempt');
        assert.equal(Number(capacityReadyQueue.rows[0].capacity_attempt_count), 1);
        assert.equal(Number(capacityReadyQueue.rows[0].provider_inventory_reserved_units), 1);
        const capacitySent = await recordCommunicationProviderResponse({
          tenantId: provisionedTenantId,
          communicationId: capacityWaitOutbox.rows[0].id,
          providerName: 'integration-fake-provider',
          providerStatus: 'sent',
          responseAt: new Date(),
          source: 'api_response',
          eventId: 'integration-capacity-sent-' + randomUUID(),
        });
        assert.equal(capacitySent, true);
        const emptyAccountAfterSend = await pool.query(
          `SELECT available_units, reserved_units, consumed_units
             FROM public.platform_communication_provider_accounts WHERE id = $1`,
          [emptyInventoryAccountId],
        );
        assert.equal(Number(emptyAccountAfterSend.rows[0].available_units), 9);
        assert.equal(Number(emptyAccountAfterSend.rows[0].reserved_units), 0);
        assert.equal(Number(emptyAccountAfterSend.rows[0].consumed_units), 1);
        await pool.query(
          `UPDATE public.platform_communication_provider_channel_routes
              SET account_id = $1, enabled = true WHERE channel = 'sms'`,
          [inventoryAccountId],
        );

        // If a seller disables the event after enqueue but before processing,
        // the worker blocks it before reserving either quota.
        const blockedEventKey = 'integration-blocked-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedBlockedEvent = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_updated',
              idempotencyKey: blockedEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'עדכון תור מדומה',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedBlockedEvent, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = false, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'appointment_updated'`,
          [provisionedTenantId],
        );
        const blockedWorkerResult = await runCommunicationWorker();
        assert.equal(blockedWorkerResult.blocked, 1,
          'worker must respect a seller preference changed after the event was queued');
        const blockedOutbox = await tenantDb.query(
          `SELECT status, provider_quota_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [blockedEventKey],
        );
        assert.equal(blockedOutbox.rows[0].status, 'blocked');
        assert.equal(Number(blockedOutbox.rows[0].provider_quota_units_reserved), 0);
        const usageAfterBlock = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(usageAfterBlock.rows[0]?.provider_quota_units_reserved ?? 0), 0,
          'a message blocked before provider dispatch must release its reservation');
        assert.equal(Number(usageAfterBlock.rows[0]?.provider_quota_units_used ?? 0), 2,
          'the previously sent provider messages remain consumed');
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'appointment_updated'`,
          [provisionedTenantId],
        );

        // Historical appointments remain manageable, but must not create a new customer message.
        const pastDateEventKey = 'integration-past-appointment-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET start_at = now() - interval '2 days',
                    end_at = now() - interval '2 days' + interval '30 minutes'
              WHERE id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          const pastDateCommunication = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_cancelled',
              idempotencyKey: pastDateEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'ביטול תור ישן',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(pastDateCommunication, false,
            'a business action on an appointment from a previous local date must not create a customer message');
          const pastDateOutbox = await tenantDb.query(
            'SELECT 1 FROM public.communication_outbox WHERE idempotency_key = $1',
            [pastDateEventKey],
          );
          assert.equal(pastDateOutbox.rowCount, 0);
          await tenantDb.query('ROLLBACK');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        // A confirmation for a same-day appointment whose exact start time has passed
        // must not be written to Outbox, even though the local calendar date is still today.
        const sameDayPastConfirmationKey = 'integration-same-day-past-confirmation-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments a
                SET start_at = ((now() AT TIME ZONE b.timezone)::date + time '00:00:00') AT TIME ZONE b.timezone,
                    end_at = ((now() AT TIME ZONE b.timezone)::date + time '00:30:00') AT TIME ZONE b.timezone
               FROM public.businesses b
              WHERE b.id = app.current_tenant_id() AND a.id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          const sameDayPastConfirmation = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: sameDayPastConfirmationKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'אישור תור שכבר התחיל',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(sameDayPastConfirmation, false,
            'a confirmation must not be created after the exact appointment start time, even on the same local date');
          const sameDayPastOutbox = await tenantDb.query(
            'SELECT 1 FROM public.communication_outbox WHERE idempotency_key = $1',
            [sameDayPastConfirmationKey],
          );
          assert.equal(sameDayPastOutbox.rowCount, 0);
          await tenantDb.query('ROLLBACK');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        // Provider-ready messages with no provider response expire 24 hours after preparation,
        // even if later provider retries refresh updated_at. The Outbox and central queue stay in sync.
        const expiryEventKey = 'integration-provider-ready-expiry-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedExpiryEvent = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: expiryEventKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת תפוגת הודעה',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedExpiryEvent, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const expiryWorkerReady = await runCommunicationWorker();
        assert.equal(expiryWorkerReady.readyForProvider, 1);
        const expiryOutboxBefore = await tenantDb.query(
          `SELECT id, status, provider_status, provider_quota_units_reserved
             FROM public.communication_outbox WHERE idempotency_key = $1`,
          [expiryEventKey],
        );
        assert.equal(expiryOutboxBefore.rows[0].status, 'ready_for_provider');
        assert.equal(expiryOutboxBefore.rows[0].provider_status, null);
        assert.equal(Number(expiryOutboxBefore.rows[0].provider_quota_units_reserved), 1);
        await pool.query(
          `UPDATE public.platform_communication_dispatch_queue
              SET completed_at = now() - interval '25 hours', updated_at = now()
            WHERE tenant_id = $1 AND communication_id = $2 AND status = 'completed'`,
          [provisionedTenantId, expiryOutboxBefore.rows[0].id],
        );
        await runCommunicationWorker();
        const expiryOutboxAfter = await tenantDb.query(
          `SELECT status, provider_status, provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox WHERE id = $1`,
          [expiryOutboxBefore.rows[0].id],
        );
        assert.equal(expiryOutboxAfter.rows[0].status, 'expired');
        assert.equal(expiryOutboxAfter.rows[0].provider_status, null);
        assert.equal(Number(expiryOutboxAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(expiryOutboxAfter.rows[0].provider_quota_units_consumed), 0);
        const expiryQueueAfter = await pool.query(
          `SELECT status, provider_status
             FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2`,
          [provisionedTenantId, expiryOutboxBefore.rows[0].id],
        );
        assert.equal(expiryQueueAfter.rows[0].status, 'cancelled');
        assert.equal(expiryQueueAfter.rows[0].provider_status, null);
        const expiryQuotaAfter = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(expiryQuotaAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(expiryQuotaAfter.rows[0].provider_quota_units_used), 2,
          'expiry releases only the new reservation and preserves the previously sent units');

        // A provider-ready confirmation can become stale while waiting for the supplier.
        // Revalidate the exact appointment time before any send attempt and release both reservations.
        const appointmentTimeExpiryKey = 'integration-provider-ready-appointment-expiry-' + randomUUID();
        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          const savedAppointmentTimeExpiry = await writeAuthorizedCommunicationBestEffort(
            tenantDb as unknown as import('pg').PoolClient,
            provisionedTenantId,
            {
              channel: 'sms',
              appointmentId: noPhoneAppointment.rows[0].id,
              eventType: 'appointment_confirmation',
              idempotencyKey: appointmentTimeExpiryKey,
              language: 'he',
              recipientPhone: '+972501234567',
              messageText: 'בדיקת תפוגת תור לפני ספק',
              smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
            },
          );
          assert.equal(savedAppointmentTimeExpiry, true);
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }
        assert.equal(await relayTenantCommunicationOutbox(provisionedTenantId), 1);
        const appointmentTimeReady = await runCommunicationWorker({ skipProviderDispatch: true });
        assert.equal(appointmentTimeReady.readyForProvider, 1);
        const appointmentTimeOutboxBefore = await tenantDb.query(
          'SELECT id, status, provider_quota_units_reserved FROM public.communication_outbox WHERE idempotency_key = $1',
          [appointmentTimeExpiryKey],
        );
        assert.equal(appointmentTimeOutboxBefore.rows[0].status, 'ready_for_provider');
        assert.equal(Number(appointmentTimeOutboxBefore.rows[0].provider_quota_units_reserved), 1);

        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET start_at = now() - interval '1 hour',
                    end_at = now() - interval '30 minutes'
              WHERE id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        const appointmentTimeQueueBefore = await pool.query(
          `SELECT id FROM public.platform_communication_dispatch_queue
            WHERE tenant_id = $1 AND communication_id = $2 AND status = 'completed'`,
          [provisionedTenantId, appointmentTimeOutboxBefore.rows[0].id],
        );
        const appointmentTimeExpired = await expireStaleProviderReadyMessages(
          1,
          [appointmentTimeQueueBefore.rows[0].id],
          'appointment_date_passed_before_provider_dispatch',
        );
        assert.equal(appointmentTimeExpired, 1);
        const appointmentTimeOutboxAfter = await tenantDb.query(
          `SELECT status, last_error_code, provider_status,
                  provider_quota_units_reserved, provider_quota_units_consumed, provider_units_reserved
             FROM public.communication_outbox WHERE id = $1`,
          [appointmentTimeOutboxBefore.rows[0].id],
        );
        assert.equal(appointmentTimeOutboxAfter.rows[0].status, 'expired');
        assert.equal(appointmentTimeOutboxAfter.rows[0].last_error_code, 'appointment_date_passed_before_provider_dispatch');
        assert.equal(appointmentTimeOutboxAfter.rows[0].provider_status, null);
        assert.equal(Number(appointmentTimeOutboxAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(appointmentTimeOutboxAfter.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(appointmentTimeOutboxAfter.rows[0].provider_units_reserved), 0);
        const appointmentTimeQueueAfter = await pool.query(
          'SELECT status, last_error_code, provider_inventory_reserved_units FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2',
          [provisionedTenantId, appointmentTimeOutboxBefore.rows[0].id],
        );
        assert.equal(appointmentTimeQueueAfter.rows[0].status, 'cancelled');
        assert.equal(appointmentTimeQueueAfter.rows[0].last_error_code, 'appointment_date_passed_before_provider_dispatch');
        assert.equal(Number(appointmentTimeQueueAfter.rows[0].provider_inventory_reserved_units), 0);
        const appointmentTimeQuotaAfter = await tenantDb.query(
          `SELECT provider_quota_units_reserved, provider_quota_units_used
             FROM public.communication_quota_counters
            WHERE tenant_id = $1 AND channel = 'sms'
              AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date`,
          [provisionedTenantId],
        );
        assert.equal(Number(appointmentTimeQuotaAfter.rows[0].provider_quota_units_reserved), 0);
        assert.equal(Number(appointmentTimeQuotaAfter.rows[0].provider_quota_units_used), 2);

        await tenantDb.query('BEGIN');
        try {
          await tenantDb.query("SELECT set_config('app.current_tenant', $1, true)", [provisionedTenantId]);
          await tenantDb.query(
            `UPDATE public.appointments
                SET start_at = now() + interval '2 days',
                    end_at = now() + interval '2 days 30 minutes'
              WHERE id = $1`,
            [noPhoneAppointment.rows[0].id],
          );
          await tenantDb.query('COMMIT');
        } catch (error) {
          await tenantDb.query('ROLLBACK').catch(() => {});
          throw error;
        }

        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = $2, monthly_limit = $3, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [planCode, originalPlanLimit.rows[0]?.enabled ?? false, originalPlanLimit.rows[0]?.monthly_limit ?? null],
        );
        await pool.query(
          `UPDATE public.platform_channel_entitlements SET enabled = $2, updated_at = now()
            WHERE tenant_id = $1 AND channel = 'sms'`,
          [provisionedTenantId, originalEntitlement.rows[0]?.enabled ?? false],
        );
        if (originalSubscription.rows[0]) {
          await pool.query(
            `UPDATE public.platform_subscriptions
                SET status = $2, trial_ends_at = $3, current_period_ends_at = $4
              WHERE tenant_id = $1`,
            [provisionedTenantId, originalSubscription.rows[0].status,
             originalSubscription.rows[0].trial_ends_at, originalSubscription.rows[0].current_period_ends_at],
          );
        }

        const channelColumns = await tenantDb.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'communication_outbox' AND column_name = 'channel'",
        );
        assert.equal(channelColumns.rowCount, 1, 'the common outbox must distinguish SMS and WhatsApp channels');
        const historicalChannelRows = await tenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, event_type, channel, language, message_text, encoding, billable_units, fits_single_unit, status, quota_units)
           VALUES
             ($1, 'appointment_confirmation', 'sms', 'he', 'historical-sms-row', 'UCS-2', 1, true, 'expired', 1),
             ($1, 'appointment_confirmation', 'whatsapp', 'he', 'historical-whatsapp-row', NULL, NULL, NULL, 'expired', 1)
           RETURNING channel`,
          [provisioned.id],
        );
        assert.deepEqual(historicalChannelRows.rows.map((row) => row.channel).sort(), ['sms', 'whatsapp'],
          'SMS and WhatsApp must share one ledger while keeping channel-specific length metadata');
        const customerCancelledLead = await tenantDb.query(
          `INSERT INTO public.leads (tenant_id, submission_channel, status)
           VALUES ($1, 'site', 'customer_cancelled')
           RETURNING id, retention_opened_at, retention_closed_at`,
          [provisioned.id],
        );
        assert.equal(customerCancelledLead.rowCount, 1, 'customer cancellation must be a valid CRM terminal status');
        assert.equal(customerCancelledLead.rows[0].retention_opened_at, null);
        assert.ok(customerCancelledLead.rows[0].retention_closed_at,
          'customer-cancelled CRM inquiries must enter the closed retention bucket');
        const crmConstraint = await tenantDb.query(
          "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check'",
        );
        assert.match(crmConstraint.rows[0].definition, /customer_cancelled/);
        const { readFileSync } = await import('node:fs');
        const retentionCleanup = readFileSync('scripts/cleanup-expired-crm.ts', 'utf8');
        assert.match(retentionCleanup, /status IN \('rejected','cancelled','completed','customer_cancelled'\)/,
          'customer-cancelled CRM inquiries must use the configured closed-record retention period');
        assert.match(retentionCleanup, /provider_units_reserved = 0/,
          'Outbox rows with unsettled provider inventory must not be deleted by retention');
        assert.match(retentionCleanup, /provider_quota_units_reserved = 0/,
          'Outbox rows with outstanding BTime quota reservations must not be deleted by retention');
        assert.match(retentionCleanup, /provider_inventory_reserved_units = 0/,
          'central queue rows with unsettled provider inventory must not be deleted by retention');
        await tenantDb.query(readFileSync('migrations/tenant-026-communication-outbox-and-customer-cancelled-crm.sql', 'utf8'));
        const rerunCommunicationMigration = await tenantDb.query(
          "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'communication_outbox' AND column_name = 'channel'",
        );
        assert.equal(rerunCommunicationMigration.rows[0].n, 1, 'communication migration must be safe to re-run');

        // Customer cancellation changes calendar state only; legacy CRM links remain untouched.
        const { encryptCustomerPii } = await import('../src/customerPiiCrypto');
        const linkedLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'pending_approval') RETURNING id",
          [provisioned.id],
        );
        const unrelatedLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'pending_approval') RETURNING id",
          [provisioned.id],
        );
        await tenantDb.query(
          "INSERT INTO public.lead_notes (tenant_id, lead_id, body) VALUES ($1, $2, 'Seller note must survive customer cancellation')",
          [provisioned.id, linkedLead.rows[0].id],
        );
        const customerToken = randomBytes(12).toString('base64url');
        const customerTokenHash = createHash('sha256').update(customerToken, 'utf8').digest('hex');
        const customerStart = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
        const customerEnd = new Date(customerStart.getTime() + 30 * 60 * 1000);
        const customerAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              customer_language, start_at, end_at, source, status)
           VALUES ($1, $2, 'Customer cancellation integration service', NULL, $3,
                   'he', $4, $5, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, linkedLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            customerStart, customerEnd],
        );
        await tenantDb.query(
          `INSERT INTO public.customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           VALUES ($1, $2, $3, 'he', $4)`,
          [provisioned.id, customerAppointment.rows[0].id, customerTokenHash, customerEnd],
        );
        await tenantDb.query(
          "UPDATE public.appointments SET start_at = start_at + interval '15 minutes', end_at = end_at + interval '15 minutes' WHERE tenant_id = $1 AND id = $2",
          [provisioned.id, customerAppointment.rows[0].id],
        );
        const accessAfterReschedule = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE tenant_id = $1 AND appointment_id = $2',
          [provisioned.id, customerAppointment.rows[0].id],
        );
        assert.equal(accessAfterReschedule.rows[0].revoked_at, null,
          'rescheduling must keep the same customer appointment link active');
        const customerCancellation = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerToken}/cancel`,
        });
        assert.equal(customerCancellation.statusCode, 200, customerCancellation.body);
        const cancellationActor = await tenantDb.query(
          'SELECT cancelled_by FROM public.appointments WHERE id = $1',
          [customerAppointment.rows[0].id],
        );
        assert.equal(cancellationActor.rows[0].cancelled_by, 'customer',
          'the calendar must identify a customer-initiated cancellation');
        const linkedLeadAfterCancel = await tenantDb.query(
          'SELECT status FROM public.leads WHERE id = $1',
          [linkedLead.rows[0].id],
        );
        assert.equal(linkedLeadAfterCancel.rows[0].status, 'pending_approval', 'customer appointment cancellation must not change CRM status');
        const preservedNotes = await tenantDb.query(
          'SELECT body FROM public.lead_notes WHERE lead_id = $1',
          [linkedLead.rows[0].id],
        );
        assert.equal(preservedNotes.rowCount, 1, 'customer cancellation must preserve seller notes');
        const unrelatedLeadAfterCancel = await tenantDb.query(
          'SELECT status FROM public.leads WHERE id = $1',
          [unrelatedLead.rows[0].id],
        );
        assert.equal(unrelatedLeadAfterCancel.rows[0].status, 'pending_approval',
          'customer cancellation must not change unrelated CRM inquiries');
        const cancelledAccess = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE appointment_id = $1',
          [customerAppointment.rows[0].id],
        );
        assert.ok(cancelledAccess.rows[0].revoked_at,
          'customer cancellation must revoke appointment actions immediately');
        const cancelledAppointmentView = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerToken}`,
        });
        assert.equal(cancelledAppointmentView.statusCode, 200, cancelledAppointmentView.body);
        assert.equal(cancelledAppointmentView.json().status, 'cancelled');
        assert.equal(cancelledAppointmentView.json().cancelled_by, 'customer');
        assert.equal(cancelledAppointmentView.json().business_slug, provisioned.slug);
        for (const sensitiveField of ['service_name', 'service_items', 'start_at', 'end_at', 'timezone', 'language']) {
          assert.equal(cancelledAppointmentView.json()[sensitiveField], null,
            'a revoked cancellation link must expose only the cancellation landing state');
        }
        assert.equal(cancelledAppointmentView.json().customer_phone, undefined,
          'the read-only cancellation view must not expose the customer phone');
        const invalidAppointmentView = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/customer-appointments/${randomBytes(12).toString('base64url')}`,
        });
        assert.equal(invalidAppointmentView.statusCode, 404);
        assert.equal(invalidAppointmentView.json().error, 'appointment_link_unavailable');
        const cancelledAppointmentAction = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerToken}/cancel`,
          payload: {},
        });
        assert.equal(cancelledAppointmentAction.statusCode, 404,
          'a cancelled appointment link must remain read-only');

        const sellerCancelToken = randomBytes(12).toString('base64url');
        const sellerCancelTokenHash = createHash('sha256').update(sellerCancelToken, 'utf8').digest('hex');
        const sellerCancelStart = new Date(customerStart.getTime() + 2 * 24 * 60 * 60 * 1000);
        const sellerCancelEnd = new Date(sellerCancelStart.getTime() + 30 * 60 * 1000);
        const sellerCancelledAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
              start_at, end_at, source, status)
           VALUES ($1, 'Seller cancellation integration service', NULL, $2, 'he', $3, $4, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            sellerCancelStart, sellerCancelEnd],
        );
        await tenantDb.query(
          `INSERT INTO public.customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           VALUES ($1, $2, $3, 'he', $4)`,
          [provisioned.id, sellerCancelledAppointment.rows[0].id, sellerCancelTokenHash, sellerCancelEnd],
        );
        await tenantDb.query(
          "UPDATE public.appointments SET status = 'cancelled', cancelled_by = 'seller', status_changed_at = now() WHERE id = $1",
          [sellerCancelledAppointment.rows[0].id],
        );
        const sellerCancelledAccess = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE appointment_id = $1',
          [sellerCancelledAppointment.rows[0].id],
        );
        assert.ok(sellerCancelledAccess.rows[0].revoked_at,
          'seller cancellation must revoke appointment actions immediately');
        const sellerCancelledView = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/customer-appointments/${sellerCancelToken}`,
        });
        assert.equal(sellerCancelledView.statusCode, 200, sellerCancelledView.body);
        assert.equal(sellerCancelledView.json().status, 'cancelled');
        assert.equal(sellerCancelledView.json().cancelled_by, 'seller');
        assert.equal(sellerCancelledView.json().service_name, null);
        assert.equal(sellerCancelledView.json().start_at, null);

        // Seller cancellation must not change the independent CRM inquiry.
        const crmManageHeaders = { cookie: sessionCookie };
        const sellerCancelLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'approved') RETURNING id",
          [provisioned.id],
        );
        const sellerRouteAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Seller cancellation CRM service', NULL, $3, $4, $5, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, sellerCancelLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            sellerCancelStart, sellerCancelEnd],
        );
        const sellerRouteCancel = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerRouteAppointment.rows[0].id}`,
          headers: { ...crmManageHeaders, 'content-type': 'application/json' },
          payload: { status: 'cancelled', notify_customer: false },
        });
        assert.equal(sellerRouteCancel.statusCode, 200, sellerRouteCancel.body);
        const sellerCancelledLeadStatus = await tenantDb.query(
          'SELECT status, retention_closed_at FROM public.leads WHERE id = $1',
          [sellerCancelLead.rows[0].id],
        );
        assert.equal(sellerCancelledLeadStatus.rows[0].status, 'approved');
        assert.equal(sellerCancelledLeadStatus.rows[0].retention_closed_at, null,
          'seller cancellation must not close an independent CRM inquiry');
        
        // Changing a CRM inquiry status must never cancel an independently managed calendar appointment.
        const crmOnlyLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'whatsapp', 'whatsapp_initiated') RETURNING id",
          [provisioned.id],
        );
        const crmIndependentStart = new Date(sellerCancelStart.getTime() + 6 * 24 * 60 * 60 * 1000);
        const crmIndependentEnd = new Date(crmIndependentStart.getTime() + 30 * 60 * 1000);
        const crmIndependentAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Independent calendar appointment', NULL, $3, $4, $5, 'manual', 'reserved')
           RETURNING id`,
          [provisioned.id, crmOnlyLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            crmIndependentStart, crmIndependentEnd],
        );
        const crmStatusChange = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/leads/${crmOnlyLead.rows[0].id}`,
          headers: { ...crmManageHeaders, 'content-type': 'application/json' },
          payload: { status: 'cancelled' },
        });
        assert.equal(crmStatusChange.statusCode, 200, crmStatusChange.body);
        const appointmentAfterCrmStatusChange = await tenantDb.query(
          'SELECT status FROM public.appointments WHERE id = $1',
          [crmIndependentAppointment.rows[0].id],
        );
        assert.equal(appointmentAfterCrmStatusChange.rows[0].status, 'reserved',
          'CRM cancellation must not cancel or otherwise alter a calendar appointment');

        // Hard deletion of an appointment is also a cancellation for CRM purposes.
        const deletedAppointmentLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'approved') RETURNING id",
          [provisioned.id],
        );
        const deletedAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Deleted appointment CRM service', NULL, $3, $4, $5, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, deletedAppointmentLead.rows[0].id,
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            sellerCancelStart, sellerCancelEnd],
        );
        const sellerDeleteAppointment = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${deletedAppointment.rows[0].id}`,
          headers: { ...crmManageHeaders, 'content-type': 'application/json' },
          payload: { notify_customer: false },
        });
        assert.equal(sellerDeleteAppointment.statusCode, 204, sellerDeleteAppointment.body);
        const deletedAppointmentLeadStatus = await tenantDb.query(
          'SELECT status, retention_closed_at FROM public.leads WHERE id = $1',
          [deletedAppointmentLead.rows[0].id],
        );
        assert.equal(deletedAppointmentLeadStatus.rows[0].status, 'approved');
        assert.equal(deletedAppointmentLeadStatus.rows[0].retention_closed_at, null,
          'deleting an appointment must not close an independent CRM inquiry');

        const snapshotLead = await tenantDb.query(
          "INSERT INTO public.leads (tenant_id, submission_channel, status) VALUES ($1, 'site', 'pending_approval') RETURNING id",
          [provisioned.id],
        );
        const snapshotToken = randomBytes(12).toString('base64url');
        const snapshotTokenHash = createHash('sha256').update(snapshotToken, 'utf8').digest('hex');
        const snapshotStart = new Date(Date.now() + 12 * 24 * 60 * 60 * 1000);
        const snapshotEnd = new Date(snapshotStart.getTime() + 45 * 60 * 1000);
        const snapshotItems = [{ product_id: randomUUID(), quantity: 2 }, { product_id: randomUUID(), quantity: 1 }];
        const snapshotAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, lead_id, service_name, service_items_snapshot, customer_phone, customer_phone_encrypted,
              start_at, end_at, source, status)
           VALUES ($1, $2, 'Two services', $3::jsonb, NULL, $4, $5, $6, 'website', 'reserved')
           RETURNING id`,
          [provisioned.id, snapshotLead.rows[0].id, JSON.stringify(snapshotItems),
            encryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', '+972501234567'),
            snapshotStart, snapshotEnd],
        );
        await tenantDb.query(
          `INSERT INTO public.customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           VALUES ($1, $2, $3, 'he', $4)`,
          [provisioned.id, snapshotAppointment.rows[0].id, snapshotTokenHash, snapshotEnd],
        );
        await tenantDb.query('DELETE FROM public.leads WHERE id = $1', [snapshotLead.rows[0].id]);
        const snapshotView = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${snapshotToken}`,
        });
        assert.equal(snapshotView.statusCode, 200, snapshotView.body);
        assert.deepEqual(snapshotView.json().service_items, snapshotItems,
          'multi-service rescheduling data must survive independent CRM lead retention');
        await tenantDb.query(
          "UPDATE public.customer_appointment_access SET expires_at = now() - interval '1 minute' WHERE appointment_id = $1",
          [snapshotAppointment.rows[0].id],
        );
        const expiredAppointmentView = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/customer-appointments/${snapshotToken}`,
        });
        assert.equal(expiredAppointmentView.statusCode, 404);
        assert.equal(expiredAppointmentView.json().error, 'appointment_link_unavailable',
          'expired links must use the same generic unavailable response as cancelled and invalid links');
        const cancellationLedger = await tenantDb.query(
          "SELECT channel, message_text FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_cancelled'",
          [customerAppointment.rows[0].id],
        );
        assert.equal(cancellationLedger.rowCount, 0,
          'a customer cancelling their own appointment must not receive a redundant cancellation SMS');
        // Restore the production default for the settings API assertion; keep it
        // disabled again for the remaining lifecycle tests to avoid background relays.
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisioned!.id],
        );
        const manageHeaders = { cookie: sessionCookie };
        const initialSmsSettings = await app.inject({
          method: 'GET', url: `/api/manage/${permanentToken}/sms/settings`, headers: manageHeaders,
        });
        assert.equal(initialSmsSettings.statusCode, 200, initialSmsSettings.body);
        assert.deepEqual(initialSmsSettings.json().settings, {
          appointment_confirmation: true,
          appointment_reminder: true,
          appointment_updated: true,
          appointment_cancelled: true,
          waitlist_rejected: true,
        });
        const disableConfirmationSms = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/sms/settings`,
          headers: manageHeaders, payload: { appointment_confirmation: false },
        });
        assert.equal(disableConfirmationSms.statusCode, 200, disableConfirmationSms.body);
        assert.equal(disableConfirmationSms.json().settings.appointment_confirmation, false);
        assert.equal(disableConfirmationSms.json().settings.appointment_cancelled, true,
          'changing one SMS event preference must not change the other events');
        await tenantDb.query(
          "UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = 'appointment_reminder'",
          [provisioned!.id],
        );

        // Give the disposable integration business deterministic opening hours so
        // the reschedule endpoint validates real, bookable wall-clock times.
        await tenantDb.query(
          `UPDATE public.businesses
              SET config = COALESCE(config, '{}'::jsonb) || $2::jsonb
            WHERE id = $1`,
          [provisioned!.id, JSON.stringify({
            opening_hours: {
              days: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
                .map((day) => [day, [{ open: '09:00', close: '18:00' }]])),
            },
          })],
        );
        const retiredBookingColumns = await tenantDb.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'products'
              AND column_name IN ('booking_mode', 'requires_appointment')`,
        );
        assert.equal(retiredBookingColumns.rowCount, 0,
          'fresh tenant provisioning must remove obsolete per-item booking fields');

        // SMS is an optional side effect: appointment lifecycle actions must remain
        // available when the platform entitlement is disabled or the monthly quota is zero.
        const smsIndependenceService = await tenantDb.query(
          `INSERT INTO public.products
             (tenant_id, kind, name, appointment_duration_minutes, is_active)
           VALUES ($1, 'service', 'SMS independence integration service', 30, true)
           RETURNING id`,
          [provisioned!.id],
        );

        const createSmsIndependenceAppointment = async (daysAhead: number) => {
          const startAt = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
          const endAt = new Date(startAt.getTime() + 30 * 60 * 1000);
          const token = randomBytes(12).toString('base64url');
          const appointment = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_id, service_name, customer_phone, customer_phone_encrypted,
                customer_language, start_at, end_at, source, status)
             VALUES ($1, $2, 'SMS independence integration service', NULL, $3, 'he', $4, $5, 'website', 'reserved')
             RETURNING id`,
            [provisioned!.id, smsIndependenceService.rows[0].id,
              encryptCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
              startAt, endAt],
          );
          const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
          await tenantDb.query(
            `INSERT INTO public.customer_appointment_access
               (tenant_id, appointment_id, token_hash, language, expires_at)
             VALUES ($1, $2, $3, 'he', $4)`,
            [provisioned!.id, appointment.rows[0].id, tokenHash, endAt],
          );
          return { id: appointment.rows[0].id as string, token, startAt };
        };
        const setSmsEntitlement = async (enabled: boolean) => {
          await pool.query(
            `INSERT INTO public.platform_channel_entitlements (tenant_id, channel, enabled)
             VALUES ($1, 'sms', $2)
             ON CONFLICT (tenant_id, channel) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
            [provisioned!.id, enabled],
          );
        };
        const smsOutboxCount = async (appointmentId: string) => Number((await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE appointment_id = $1 AND channel = 'sms'",
          [appointmentId],
        )).rows[0].n);

        // Public booking must reject a missing or malformed Israeli phone before creating an appointment.
        for (const invalidPhone of [undefined, '12345']) {
          const invalidBookingKey = randomUUID();
          const invalidBookingResponse: Awaited<ReturnType<typeof app.inject>> = await app.inject({
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: invalidPhone,
              items: [{ product_id: smsIndependenceService.rows[0].id, quantity: 1 }],
              appointment_at: new Date(Date.now() + 59 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00',
              idempotency_key: invalidBookingKey,
            },
          });
          assert.equal(invalidBookingResponse.statusCode, 400, invalidBookingResponse.body);
          const rejectedAppointment = await tenantDb.query(
            'SELECT 1 FROM public.appointments WHERE idempotency_key = $1', [invalidBookingKey],
          );
          assert.equal(rejectedAppointment.rowCount, 0,
            'a public appointment with a missing or malformed Israeli phone must not be created');
        }

        // Availability must exclude an already-reserved slot, and rescheduling into
        // that slot must return the specific slot_taken conflict.
        const occupiedDate = new Date(Date.now() + 62 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const occupiedSlot = occupiedDate + 'T12:00';
        const businessTimezone = 'Asia/Jerusalem';
        await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_id, service_name, customer_phone, customer_phone_encrypted,
              customer_language, start_at, end_at, source, status)
           VALUES ($1, $2, 'Occupied slot integration service', NULL, $3, 'he',
                   ($4::timestamp AT TIME ZONE $5),
                   (($4::timestamp AT TIME ZONE $5) + interval '30 minutes'), 'website', 'reserved')`,
          [provisioned!.id, smsIndependenceService.rows[0].id,
            encryptCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
            occupiedSlot, businessTimezone],
        );
        const availabilityItems = `${smsIndependenceService.rows[0].id}:1`;
        const dailyAvailability = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${occupiedDate}&items=${availabilityItems}`,
        });
        assert.equal(dailyAvailability.statusCode, 200, dailyAvailability.body);
        assert.ok(!dailyAvailability.json().slots.includes('12:00'),
          'daily availability must not offer a slot occupied by another reserved appointment');
        const rescheduleIntoOccupiedSlot = await createSmsIndependenceAppointment(63);
        const occupiedSlotUpdate = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${rescheduleIntoOccupiedSlot.token}/update`,
          payload: { start_at: occupiedSlot },
        });
        assert.equal(occupiedSlotUpdate.statusCode, 409, occupiedSlotUpdate.body);
        assert.equal(occupiedSlotUpdate.json().error, 'slot_taken');


        // Duration-grid integration: different service lengths must receive independent
        // availability, and a committed booking must remove only overlapping options.
        const durationServices = await tenantDb.query(
          `INSERT INTO public.products
             (tenant_id, kind, name, appointment_duration_minutes, appointment_buffer_minutes, is_active)
           VALUES
             ($1, 'service', '45-minute integration service', 45, 0, true),
             ($1, 'service', '60-minute plus buffer integration service', 60, 5, true)
           RETURNING id, name, appointment_duration_minutes, appointment_buffer_minutes`,
          [provisioned!.id],
        );
        const service45Id = durationServices.rows.find((row) => row.appointment_duration_minutes === 45)!.id as string;
        const service60BufferId = durationServices.rows.find((row) => row.appointment_duration_minutes === 60)!.id as string;
        const durationTestDate = new Date(Date.now() + 80 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const insertBusyAppointment = async (start: string, duration: number, buffer: number, serviceId: string) => {
          const end = new Date(new Date(start + ':00Z').getTime() + duration * 60_000);
          return tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_id, service_name, customer_phone, customer_phone_encrypted,
                customer_language, start_at, end_at, appointment_buffer_minutes_snapshot, source, status)
             VALUES ($1, $2, 'Duration-grid blocker', NULL, $3, 'he',
                     ($4::timestamp AT TIME ZONE $5), ($6::timestamp AT TIME ZONE $5),
                     $7, 'manual', 'reserved')
             RETURNING id`,
            [provisioned!.id, serviceId,
              encryptCustomerPii(provisioned!.id, 'appointments', 'customer_phone', '+972501234567'),
              start, businessTimezone, end.toISOString().slice(0, 16).replace('T', 'T'), buffer],
          );
        };

        // An earlier one-hour appointment leaves a free window beginning at 14:50.
        await insertBusyAppointment(durationTestDate + 'T13:50', 60, 0, service45Id);
        const beforeMixedBooking = await app.inject({
            remoteAddress: '127.0.1.1',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service45Id}:1`,
        });
        assert.equal(beforeMixedBooking.statusCode, 200, beforeMixedBooking.body);
        assert.ok(beforeMixedBooking.json().slots.includes('14:50'));
        assert.ok(beforeMixedBooking.json().slots.includes('15:35'));

        const mixedDurationBookingKey = randomUUID();
        const mixedDurationBooking = await app.inject({
          remoteAddress: '127.0.0.10',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: service45Id, quantity: 1 }],
            appointment_at: durationTestDate + 'T15:35',
            idempotency_key: mixedDurationBookingKey,
          },
        });
        assert.equal(mixedDurationBooking.statusCode, 201, mixedDurationBooking.body);

        const shortServiceAvailability = await app.inject({
            remoteAddress: '127.0.1.2',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service45Id}:1`,
        });
        const longServiceAvailability = await app.inject({
            remoteAddress: '127.0.1.3',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service60BufferId}:1`,
        });
        assert.equal(shortServiceAvailability.statusCode, 200, shortServiceAvailability.body);
        assert.equal(longServiceAvailability.statusCode, 200, longServiceAvailability.body);
        assert.ok(shortServiceAvailability.json().slots.includes('14:50'),
          'the 45-minute service can still use the 45-minute gap before the next appointment');
        assert.ok(!longServiceAvailability.json().slots.includes('14:50'),
          'the 60-minute service plus its 5-minute buffer must not be offered in a 45-minute gap');
        assert.ok(!longServiceAvailability.json().slots.includes('15:55'),
          'the 60-minute service plus buffer must not overlap the 15:35–16:20 appointment');
        const mixedBookingRow = await tenantDb.query(
          'SELECT id FROM public.appointments WHERE idempotency_key = $1',
          [mixedDurationBookingKey],
        );
        assert.equal(mixedBookingRow.rowCount, 1);

        // Cancellation releases the occupied interval, so the longer service can use
        // the previously unavailable 14:50 start again.
        const cancelMixedBooking = await app.inject({
            remoteAddress: '127.0.1.4',
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${mixedBookingRow.rows[0].id}`,
          headers: manageHeaders,
          payload: { status: 'cancelled', notify_customer: false },
        });
        assert.equal(cancelMixedBooking.statusCode, 200, cancelMixedBooking.body);
        const longServiceAfterCancel = await app.inject({
            remoteAddress: '127.0.1.5',
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/availability?date=${durationTestDate}&items=${service60BufferId}:1`,
        });
        assert.ok(longServiceAfterCancel.json().slots.includes('14:50'),
          'cancelling the 45-minute appointment must release the 14:50 window for a 65-minute reservation');

        // Two clients can see the same initially-free start for different service
        // lengths. The shared tenant advisory lock must allow only one reservation.
        const concurrentDate = new Date(Date.now() + 81 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const concurrentRequests = await Promise.all([
          app.inject({
            remoteAddress: '127.0.0.11',
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: '0501234567',
              items: [{ product_id: service45Id, quantity: 1 }],
              appointment_at: concurrentDate + 'T09:00', idempotency_key: randomUUID(),
            },
          }),
          app.inject({
            remoteAddress: '127.0.0.12',
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: '0501234568',
              items: [{ product_id: service60BufferId, quantity: 1 }],
              appointment_at: concurrentDate + 'T09:00', idempotency_key: randomUUID(),
            },
          }),
        ]);
        assert.equal(concurrentRequests.filter((response) => response.statusCode === 201).length, 1,
          'exactly one concurrent reservation may commit');
        assert.equal(concurrentRequests.filter((response) => response.statusCode === 409 && response.json().error === 'slot_taken').length, 1,
          'the losing overlapping reservation must receive slot_taken');

        // Seller rescheduling may change service duration and buffer, and must snapshot
        // the new service buffer while validating the new generated start.
        const sellerDurationDate = new Date(Date.now() + 83 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const sellerDurationBooking = await app.inject({
          remoteAddress: '127.0.0.13',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: service45Id, quantity: 1 }],
            appointment_at: sellerDurationDate + 'T10:30', idempotency_key: randomUUID(),
          },
        });
        assert.equal(sellerDurationBooking.statusCode, 201, sellerDurationBooking.body);
        const sellerDurationToken = new URL(sellerDurationBooking.json().customer_management_url).pathname.split('/').pop();
        const sellerDurationAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE token_hash = $1',
          [createHash('sha256').update(sellerDurationToken!, 'utf8').digest('hex')],
        );
        const sellerDurationUpdate = await app.inject({
            remoteAddress: '127.0.1.6',
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerDurationAccess.rows[0].appointment_id}`,
          headers: manageHeaders,
          payload: { service_id: service60BufferId, start_at: sellerDurationDate + 'T11:10', notify_customer: false },
        });
        assert.equal(sellerDurationUpdate.statusCode, 200, sellerDurationUpdate.body);
        const sellerDurationSnapshot = await tenantDb.query(
          `SELECT appointment_buffer_minutes_snapshot,
                  to_char(end_at AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS local_end_at
             FROM public.appointments WHERE id = $1`,
          [sellerDurationAccess.rows[0].appointment_id, businessTimezone],
        );
        assert.equal(sellerDurationSnapshot.rows[0].appointment_buffer_minutes_snapshot, 5,
          'changing the service must update the appointment buffer snapshot');
        assert.equal(sellerDurationSnapshot.rows[0].local_end_at, sellerDurationDate + 'T12:10',
          'end_at must remain treatment duration only; the five-minute buffer is stored separately');

        // Customer rescheduling into an occupied range must return the conflict,
        // even when the customer's original appointment is otherwise valid.
        const customerMoveDate = new Date(Date.now() + 82 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const customerMoveBooking = await app.inject({
          remoteAddress: '127.0.0.14',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: service45Id, quantity: 1 }],
            appointment_at: customerMoveDate + 'T09:00', idempotency_key: randomUUID(),
          },
        });
        assert.equal(customerMoveBooking.statusCode, 201, customerMoveBooking.body);
        const customerMoveToken = new URL(customerMoveBooking.json().customer_management_url).pathname.split('/').pop();
        await insertBusyAppointment(customerMoveDate + 'T11:10', 60, 5, service60BufferId);
        const customerMove = await app.inject({
            remoteAddress: '127.0.1.7',
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerMoveToken}/update`,
          payload: { start_at: customerMoveDate + 'T11:15' },
        });
        assert.equal(customerMove.statusCode, 409, customerMove.body);
        assert.equal(customerMove.json().error, 'slot_taken',
          'customer rescheduling must not overlap another appointment including its buffer');


        // Waitlist conversion uses the combined service duration and the maximum
        // service buffer, and competes safely with an ordinary public booking.
        const waitlistConversionDate = new Date(Date.now() + 84 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const { customerPhoneLookupHash } = await import('../src/customerPiiCrypto');
        const createDurationWaitlistEntry = async (preferredDate: string, customerPhone: string) => {
          const entry = await tenantDb.query(
            `INSERT INTO public.waitlist_entries
               (tenant_id, customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted,
                customer_phone_lookup_hash, service_ids, service_names, preferred_date, preferred_time,
                note, customer_language, status)
             VALUES ($1, NULL, NULL, $2, $3, $4, ARRAY[$5::uuid], ARRAY['60-minute plus buffer integration service'],
                     $6::date, NULL, NULL, 'he', 'waiting')
             RETURNING id`,
            [provisioned!.id,
              encryptCustomerPii(provisioned!.id, 'waitlist_entries', 'customer_name', null),
              encryptCustomerPii(provisioned!.id, 'waitlist_entries', 'customer_phone', customerPhone),
              customerPhoneLookupHash(provisioned!.id, customerPhone), service60BufferId, preferredDate],
          );
          return entry.rows[0].id as string;
        };
        const waitlistRequestId = await createDurationWaitlistEntry(waitlistConversionDate, '+972501234567');
        const waitlistSchedule = await app.inject({
            remoteAddress: '127.0.1.8',
          method: 'POST',
          url: `/api/manage/${permanentToken}/waitlist/${waitlistRequestId}/schedule`,
          headers: manageHeaders,
          payload: { start_at: waitlistConversionDate + 'T12:15', notify_customer: false },
        });
        assert.equal(waitlistSchedule.statusCode, 201, waitlistSchedule.body);
        const convertedWaitlistAppointment = await tenantDb.query(
          `SELECT a.appointment_buffer_minutes_snapshot,
                  to_char(a.end_at AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS local_end_at,
                  w.status AS waitlist_status
             FROM public.appointments a
             JOIN public.waitlist_entries w ON w.appointment_id = a.id
            WHERE w.id = $1`,
          [waitlistRequestId, businessTimezone],
        );
        assert.equal(convertedWaitlistAppointment.rowCount, 1);
        assert.equal(convertedWaitlistAppointment.rows[0].appointment_buffer_minutes_snapshot, 5);
        assert.equal(convertedWaitlistAppointment.rows[0].local_end_at, waitlistConversionDate + 'T13:15');
        assert.equal(convertedWaitlistAppointment.rows[0].waitlist_status, 'closed');

        const concurrentWaitlistDate = new Date(Date.now() + 85 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const concurrentWaitlistId = await createDurationWaitlistEntry(concurrentWaitlistDate, '+972501234569');
        const waitlistVsPublic = await Promise.all([
          app.inject({
            remoteAddress: '127.0.1.9',
            method: 'POST',
            url: `/api/manage/${permanentToken}/waitlist/${concurrentWaitlistId}/schedule`,
            headers: manageHeaders,
            payload: { start_at: concurrentWaitlistDate + 'T09:00', notify_customer: false },
          }),
          app.inject({
            remoteAddress: '127.0.0.15',
            method: 'POST',
            url: `/api/biz/${provisioned.slug}/leads`,
            payload: {
              route: 'reserve', language: 'he', customer_phone: '0501234570',
              items: [{ product_id: service45Id, quantity: 1 }],
              appointment_at: concurrentWaitlistDate + 'T09:00', idempotency_key: randomUUID(),
            },
          }),
        ]);
        assert.equal(waitlistVsPublic.filter((response) => response.statusCode === 201).length, 1,
          'only one of waitlist conversion and public booking may reserve the same overlapping time');
        assert.equal(waitlistVsPublic.filter((response) => response.statusCode === 409 && response.json().error === 'slot_taken').length, 1,
          'the losing waitlist/public reservation must receive slot_taken');

        // Public booking must persist a personal management link even when SMS is not authorized.
        await setSmsEntitlement(false);
        const publicBookingDate = new Date(Date.now() + 70 * 24 * 60 * 60 * 1000);
        const publicBookingAt = publicBookingDate.toISOString().slice(0, 10) + 'T12:00';
        const publicBooking = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: smsIndependenceService.rows[0].id, quantity: 1 }],
            appointment_at: publicBookingAt, idempotency_key: randomUUID(),
          },
        });
        assert.equal(publicBooking.statusCode, 201, publicBooking.body);
        const publicBookingBody = publicBooking.json() as { customer_management_url?: string; crm_record_created?: boolean };
        assert.ok(publicBookingBody.customer_management_url, 'personal management link must be returned even without SMS entitlement');
        assert.equal(publicBookingBody.crm_record_created, false, 'calendar booking must never create a CRM inquiry');
        assert.equal('sms_preview' in publicBookingBody, false, 'public booking must never return a legacy SMS preview to the customer');
        const publicManagementToken = new URL(publicBookingBody.customer_management_url!).pathname.split('/').pop();
        assert.ok(publicManagementToken);
        const publicManagementPage = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}`,
        });
        assert.equal(publicManagementPage.statusCode, 200, publicManagementPage.body);
        const publicRescheduleAt = new Date(Date.now() + 71 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const publicReschedule = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}/update`,
          payload: { start_at: publicRescheduleAt },
        });
        assert.equal(publicReschedule.statusCode, 200, publicReschedule.body);
        const publicManagementAfterUpdate = await app.inject({
          method: 'GET',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}`,
        });
        assert.equal(publicManagementAfterUpdate.statusCode, 200,
          'the same personal link must remain active after rescheduling without SMS: ' + publicManagementAfterUpdate.body);
        const publicAccessLifecycle = await tenantDb.query(
          `SELECT c.revoked_at, c.expires_at, a.end_at
             FROM public.customer_appointment_access c
             JOIN public.appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
            WHERE c.tenant_id = $1 AND c.token_hash = $2`,
          [provisioned.id, createHash('sha256').update(publicManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(publicAccessLifecycle.rowCount, 1);
        assert.equal(publicAccessLifecycle.rows[0].revoked_at, null,
          'customer self-rescheduling must not revoke the active management token');
        assert.equal(
          new Date(publicAccessLifecycle.rows[0].expires_at).getTime(),
          new Date(publicAccessLifecycle.rows[0].end_at).getTime() + 90 * 24 * 60 * 60 * 1000,
          'customer self-rescheduling must extend the active token to 90 days after the new appointment end',
        );
        const publicAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE tenant_id = $1 AND token_hash = $2',
          [provisioned.id, createHash('sha256').update(publicManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(publicAccess.rowCount, 1, 'personal link token must be stored independently of SMS');
        const publicBookingLeadLink = await tenantDb.query('SELECT lead_id FROM public.appointments WHERE id = $1', [publicAccess.rows[0].appointment_id]);
        assert.equal(publicBookingLeadLink.rows[0].lead_id, null, 'new website calendar bookings must have no CRM link');
        const publicBookingOutbox = await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE appointment_id = $1 AND event_type = 'appointment_confirmation' AND channel = 'sms'",
          [publicAccess.rows[0].appointment_id],
        );
        assert.equal(Number(publicBookingOutbox.rows[0].n), 0,
          'public booking without entitlement must not create an SMS Outbox row');

        // Seller-created appointments also get a personal link even when SMS is disabled.
        const manualBookingAt = new Date(Date.now() + 65 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const manualBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: {
            service_id: smsIndependenceService.rows[0].id,
            customer_phone: '0501234567',
            start_at: manualBookingAt,
          },
        });
        assert.equal(manualBooking.statusCode, 201, manualBooking.body);
        const manualBookingBody = manualBooking.json() as { id: string; customer_management_url?: string };
        assert.ok(manualBookingBody.customer_management_url,
          'seller-created appointment must return a management link independently of SMS');
        const manualBookingLeadLink = await tenantDb.query('SELECT lead_id FROM public.appointments WHERE id = $1', [manualBookingBody.id]);
        assert.equal(manualBookingLeadLink.rows[0].lead_id, null, 'manual calendar appointments must not be linked to CRM');
        const manualManagementToken = new URL(manualBookingBody.customer_management_url!).pathname.split('/').pop();
        const manualAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE token_hash = $1',
          [createHash('sha256').update(manualManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(manualAccess.rowCount, 1);
        assert.equal(await smsOutboxCount(manualBookingBody.id), 0,
          'seller-created appointment without SMS entitlement must not create an SMS Outbox row');

        // Route-level positive path: an authorized seller booking must enqueue,
        // relay and complete internal preparation without a real provider call.
        const routePlanCheck = await pool.query(
          `SELECT COALESCE(plan_code, 'standard') AS plan_code
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisioned.id],
        );
        const routePlanCode = routePlanCheck.rows[0]?.plan_code ?? 'standard';
        const routeOriginalPlan = await pool.query(
          `SELECT enabled, monthly_limit FROM public.platform_communication_plan_limits
            WHERE plan_code = $1 AND channel = 'sms'`,
          [routePlanCode],
        );
        const routeOriginalSubscription = await pool.query(
          `SELECT status, trial_ends_at, current_period_ends_at
             FROM public.platform_subscriptions WHERE tenant_id = $1`,
          [provisioned.id],
        );
        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = true, monthly_limit = 1000, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [routePlanCode],
        );
        await pool.query(
          `UPDATE public.platform_subscriptions
              SET status = 'active', current_period_ends_at = now() + interval '30 days'
            WHERE tenant_id = $1`,
          [provisioned.id],
        );
        await setSmsEntitlement(true);
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET channel = 'sms', enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND event_type IN ('appointment_confirmation', 'appointment_updated')`,
          [provisioned.id],
        );

        // Authorized public booking must use the same outbox -> central queue
        // -> preparation worker path as seller-created appointments.
        const publicSmsBookingAt = new Date(Date.now() + 74 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const publicSmsBooking = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/leads`,
          payload: {
            route: 'reserve', language: 'he', customer_phone: '0501234567',
            items: [{ product_id: smsIndependenceService.rows[0].id, quantity: 1 }],
            appointment_at: publicSmsBookingAt, idempotency_key: randomUUID(),
          },
        });
        assert.equal(publicSmsBooking.statusCode, 201, publicSmsBooking.body);
        const publicSmsBookingBody = publicSmsBooking.json() as { customer_management_url?: string; crm_record_created?: boolean };
        assert.equal('sms_preview' in publicSmsBookingBody, false,
          'authorized public booking must also keep internal SMS content out of the customer response');
        assert.ok(publicSmsBookingBody.customer_management_url);
        assert.equal(publicSmsBookingBody.crm_record_created, false, 'calendar bookings remain outside CRM even when service CRM is enabled');
        const publicSmsManagementToken = new URL(publicSmsBookingBody.customer_management_url!).pathname.split('/').pop();
        const publicSmsAccess = await tenantDb.query(
          'SELECT appointment_id FROM public.customer_appointment_access WHERE token_hash = $1',
          [createHash('sha256').update(publicSmsManagementToken!, 'utf8').digest('hex')],
        );
        assert.equal(publicSmsAccess.rowCount, 1);
        const publicSmsLeadLink = await tenantDb.query('SELECT lead_id FROM public.appointments WHERE id = $1', [publicSmsAccess.rows[0].appointment_id]);
        assert.equal(publicSmsLeadLink.rows[0].lead_id, null, 'SMS-enabled calendar booking must still have no CRM link');
        const publicSmsOutbox = await tenantDb.query(
          `SELECT id, status FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_confirmation' AND channel = 'sms'`,
          [publicSmsAccess.rows[0].appointment_id],
        );
        assert.equal(publicSmsOutbox.rowCount, 1, 'authorized public booking must create one confirmation event');
        const { dispatchCommunicationOutboxAfterCommit: dispatchPublicBooking } = await import('../src/communicationQueue');
        await dispatchPublicBooking(provisioned.id);
        let publicSmsStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query('SELECT status FROM public.communication_outbox WHERE id = $1', [publicSmsOutbox.rows[0].id]);
          publicSmsStatus = state.rows[0]?.status ?? '';
          if (publicSmsStatus === 'ready_for_provider' || publicSmsStatus === 'blocked' || publicSmsStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(publicSmsStatus, 'ready_for_provider',
          'authorized public booking must relay and simulate its confirmation without a provider');

        // Customer-initiated rescheduling must not enqueue a paid SMS, even
        // when the business has SMS entitlement and the event preference is enabled.
        const customerRescheduleWithSmsEnabled = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}/update`,
          payload: { start_at: new Date(Date.now() + 72 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00' },
        });
        assert.equal(customerRescheduleWithSmsEnabled.statusCode, 200, customerRescheduleWithSmsEnabled.body);
        const customerUpdateSms = await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type IN ('appointment_updated', 'appointment_updated_by_business') AND channel = 'sms'`,
          [publicAccess.rows[0].appointment_id],
        );
        assert.equal(Number(customerUpdateSms.rows[0].n), 0,
          'customer self-rescheduling must not consume SMS quota or create an SMS outbox event');

        // Customer cancellation is silent and never updates CRM, even for legacy linked rows.
        const customerAppointmentBeforeCancel = await tenantDb.query(
          'SELECT lead_id FROM public.appointments WHERE id = $1',
          [publicAccess.rows[0].appointment_id],
        );
        if (customerAppointmentBeforeCancel.rows[0]?.lead_id) {
          await tenantDb.query(
            'INSERT INTO public.lead_notes (tenant_id, lead_id, body) VALUES ($1, $2, $3)',
            [provisioned.id, customerAppointmentBeforeCancel.rows[0].lead_id, 'preserve customer cancellation notes'],
          );
        }
        const customerCancelWithSmsEnabled = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${publicManagementToken}/cancel`,
        });
        assert.equal(customerCancelWithSmsEnabled.statusCode, 200, customerCancelWithSmsEnabled.body);
        const customerCancelSms = await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_cancelled' AND channel = 'sms'`,
          [publicAccess.rows[0].appointment_id],
        );
        assert.equal(Number(customerCancelSms.rows[0].n), 0,
          'customer self-cancellation must not enqueue an SMS');
        if (customerAppointmentBeforeCancel.rows[0]?.lead_id) {
          const cancelledLead = await tenantDb.query(
            'SELECT status FROM public.leads WHERE id = $1',
            [customerAppointmentBeforeCancel.rows[0].lead_id],
          );
          const preservedLeadNotes = await tenantDb.query(
            'SELECT body FROM public.lead_notes WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 1',
            [customerAppointmentBeforeCancel.rows[0].lead_id],
          );
          assert.equal(cancelledLead.rows[0]?.status, 'customer_cancelled');
          assert.equal(preservedLeadNotes.rows[0]?.body, 'preserve customer cancellation notes');
        }

        const routeBookingAt = new Date(Date.now() + 68 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const routeBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: {
            service_id: smsIndependenceService.rows[0].id,
            customer_phone: '0501234567',
            start_at: routeBookingAt,
            notify_customer: true,
          },
        });
        assert.equal(routeBooking.statusCode, 201, routeBooking.body);
        const routeAppointment = routeBooking.json() as { id: string };
        const routeReadyOutboxCreated = await tenantDb.query(
          `SELECT status, quota_units, provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
            ORDER BY created_at DESC LIMIT 1`,
          [routeAppointment.id],
        );
        assert.equal(routeReadyOutboxCreated.rowCount, 1,
          'authorized seller booking must persist a communication event before relay');
        const { dispatchCommunicationOutboxAfterCommit } = await import('../src/communicationQueue');
        await dispatchCommunicationOutboxAfterCommit(provisioned.id);
        let routeReadyStatus = '';
        let routeCommunicationError = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status, last_error_code FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
              ORDER BY created_at DESC LIMIT 1`,
            [routeAppointment.id],
          );
          routeReadyStatus = state.rows[0]?.status ?? '';
          routeCommunicationError = state.rows[0]?.last_error_code ?? '';
          if (routeReadyStatus === 'ready_for_provider' || routeReadyStatus === 'blocked' || routeReadyStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(routeReadyStatus, 'ready_for_provider',
          'seller booking route must relay and prepare the authorized confirmation; last error: ' + routeCommunicationError);
        const routeReadyOutbox = await tenantDb.query(
          `SELECT billable_units, provider_quota_units_reserved, provider_quota_units_consumed,
                  provider_status, provider_billed_units
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
            ORDER BY created_at DESC LIMIT 1`,
          [routeAppointment.id],
        );
        assert.ok(Number(routeReadyOutbox.rows[0].billable_units) > 1,
          'Hebrew confirmation with a management link must be allowed to span multiple SMS segments');
        assert.equal(routeReadyOutbox.rows[0].provider_status, null);
        assert.equal(
          Number(routeReadyOutbox.rows[0].provider_quota_units_reserved),
          Number(routeReadyOutbox.rows[0].billable_units),
          'BTime quota must reserve the exact measured number of SMS segments until provider sent/delivered confirmation',
        );
        assert.equal(Number(routeReadyOutbox.rows[0].provider_quota_units_consumed), 0);
        assert.equal(Number(routeReadyOutbox.rows[0].provider_billed_units), 0);

        // Per-action opt-out: manual creation still creates the appointment and
        // personal link, but must not create an Outbox row when notify_customer=false.
        const manualSilentAt = new Date(Date.now() + 72 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const manualSilent = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: { service_id: smsIndependenceService.rows[0].id, customer_phone: '0501234567', start_at: manualSilentAt },
        });
        assert.equal(manualSilent.statusCode, 201, manualSilent.body);
        const manualSilentId = manualSilent.json().id as string;
        assert.ok(manualSilent.json().customer_management_url, 'notification opt-out must not suppress the personal management link');
        assert.equal(await smsOutboxCount(manualSilentId), 0, 'manual appointment creation with notify_customer=false must not create Outbox');

        // The same one-action override must suppress a seller cancellation only,
        // without changing the appointment state or the global SMS preference.
        const silentCancel = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${manualSilentId}`,
          headers: manageHeaders,
          payload: { status: 'cancelled', notify_customer: false },
        });
        assert.equal(silentCancel.statusCode, 200, silentCancel.body);
        const silentCancelState = await tenantDb.query('SELECT status FROM public.appointments WHERE id = $1', [manualSilentId]);
        assert.equal(silentCancelState.rows[0]?.status, 'cancelled');
        assert.equal(await smsOutboxCount(manualSilentId), 0, 'seller cancellation with notify_customer=false must not create Outbox');

        // DELETE is also a seller cancellation path and must honor the same override.
        const silentDeleteAt = new Date(Date.now() + 73 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const silentDeleteBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: { service_id: smsIndependenceService.rows[0].id, customer_phone: '0501234567', start_at: silentDeleteAt, notify_customer: false },
        });
        assert.equal(silentDeleteBooking.statusCode, 201, silentDeleteBooking.body);
        const silentDeleteId = silentDeleteBooking.json().id as string;
        const silentDelete = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${silentDeleteId}`,
          headers: manageHeaders,
          payload: { notify_customer: false },
        });
        assert.equal(silentDelete.statusCode, 204, silentDelete.body);
        assert.equal(await smsOutboxCount(silentDeleteId), 0, 'appointment DELETE with notify_customer=false must not create cancellation Outbox');
        const silentDeleteEvent = await tenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE idempotency_key = $1',
          ['appointment:' + silentDeleteId + ':appointment_cancelled:deleted'],
        );
        assert.equal(Number(silentDeleteEvent.rows[0].n), 0,
          'deleted appointment must not leave a cancellation Outbox row with its foreign key nulled');

        // Waitlist conversion must use the same central queue and provider-ready path.
        const waitlistDate = new Date(Date.now() + 67 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const waitlistCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Waitlist Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: waitlistDate,
            language: 'he',
          },
        });
        assert.equal(waitlistCreated.statusCode, 201, waitlistCreated.body);
        const waitlistEntryId = waitlistCreated.json().id as string;
        const waitlistScheduled = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/waitlist/${waitlistEntryId}/schedule`,
          headers: manageHeaders,
          payload: { start_at: waitlistDate + 'T14:00' },
        });
        assert.equal(waitlistScheduled.statusCode, 201, waitlistScheduled.body);
        const waitlistAppointmentId = waitlistScheduled.json().id as string;
        let waitlistReadyStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_confirmation'
              ORDER BY created_at DESC LIMIT 1`,
            [waitlistAppointmentId],
          );
          waitlistReadyStatus = state.rows[0]?.status ?? '';
          if (waitlistReadyStatus === 'ready_for_provider' || waitlistReadyStatus === 'blocked' || waitlistReadyStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(waitlistReadyStatus, 'ready_for_provider',
          'waitlist conversion must enqueue and simulate its appointment confirmation');
        const waitlistAppointmentLeadLink = await tenantDb.query(
          'SELECT lead_id FROM public.appointments WHERE id = $1',
          [waitlistAppointmentId],
        );
        assert.equal(waitlistAppointmentLeadLink.rows[0].lead_id, null,
          'appointments converted from waitlist must not be linked to CRM');

        // Waitlist scheduling with a per-action opt-out must still create and
        // reserve the appointment and its management link, without an SMS row.
        const silentScheduleDate = new Date(Date.now() + 74 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const silentScheduleRequest = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Silent Schedule Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: silentScheduleDate,
            language: 'he',
          },
        });
        assert.equal(silentScheduleRequest.statusCode, 201, silentScheduleRequest.body);
        const silentScheduleEntryId = silentScheduleRequest.json().id as string;
        const silentSchedule = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/waitlist/${silentScheduleEntryId}/schedule`,
          headers: manageHeaders,
          payload: { start_at: silentScheduleDate + 'T14:00', notify_customer: false },
        });
        assert.equal(silentSchedule.statusCode, 201, silentSchedule.body);
        const silentScheduleAppointmentId = silentSchedule.json().id as string;
        const silentScheduleLeadLink = await tenantDb.query(
          'SELECT lead_id FROM public.waitlist_entries WHERE id = $1',
          [silentScheduleEntryId],
        );
        assert.equal(silentScheduleLeadLink.rows[0].lead_id, null,
          'new waitlist requests must remain independent from CRM');
        assert.ok(silentSchedule.json().customer_management_url,
          'waitlist scheduling opt-out must not suppress the appointment management link');
        assert.equal(await smsOutboxCount(silentScheduleAppointmentId), 0,
          'waitlist scheduling with notify_customer=false must not create a confirmation Outbox row');

        // Seller rejection of a request that was not scheduled sends one
        // dedicated event, without inventing an appointment or management link.
        const rejectedWaitlistDate = new Date(Date.now() + 66 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const rejectedWaitlistCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Rejected Waitlist Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: rejectedWaitlistDate,
            language: 'he',
          },
        });
        assert.equal(rejectedWaitlistCreated.statusCode, 201, rejectedWaitlistCreated.body);
        const rejectedWaitlistId = rejectedWaitlistCreated.json().id as string;
        const rejectedWaitlistResponse = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/waitlist/${rejectedWaitlistId}`,
          headers: manageHeaders,
          payload: { status: 'rejected' },
        });
        assert.equal(rejectedWaitlistResponse.statusCode, 200, rejectedWaitlistResponse.body);
        const rejectionEventKey = 'waitlist:' + rejectedWaitlistId + ':waitlist_rejected';
        const rejectionEvent = await tenantDb.query(
          `SELECT id, appointment_id, status, management_url
             FROM public.communication_outbox
            WHERE idempotency_key = $1 AND event_type = 'waitlist_rejected'`,
          [rejectionEventKey],
        );
        assert.equal(rejectionEvent.rowCount, 1, 'seller rejection must create one idempotent waitlist notification');
        assert.equal(rejectionEvent.rows[0].appointment_id, null, 'waitlist rejection must not create or reference an appointment');
        assert.equal(rejectionEvent.rows[0].management_url, null, 'waitlist rejection must not include an appointment management link');
        await dispatchCommunicationOutboxAfterCommit(provisioned.id);
        let waitlistRejectionReadyStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox WHERE id = $1`,
            [rejectionEvent.rows[0].id],
          );
          waitlistRejectionReadyStatus = state.rows[0]?.status ?? '';
          if (waitlistRejectionReadyStatus === 'ready_for_provider' || waitlistRejectionReadyStatus === 'blocked' || waitlistRejectionReadyStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(waitlistRejectionReadyStatus, 'ready_for_provider',
          'authorized waitlist rejection must use the central communication preparation worker');

        // Disabling only the rejection preference must never prevent the
        // seller from rejecting a pending waitlist request.
        const silentWaitlistDate = new Date(Date.now() + 65 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const silentWaitlistCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Silent Waitlist Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: silentWaitlistDate,
            language: 'he',
          },
        });
        assert.equal(silentWaitlistCreated.statusCode, 201, silentWaitlistCreated.body);
        const silentWaitlistId = silentWaitlistCreated.json().id as string;
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = false, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'waitlist_rejected'`,
          [provisioned.id],
        );
        const silentWaitlistRejected = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/waitlist/${silentWaitlistId}`,
          headers: manageHeaders,
          payload: { status: 'rejected' },
        });
        assert.equal(silentWaitlistRejected.statusCode, 200,
          'waitlist rejection must succeed even when its SMS preference is disabled: ' + silentWaitlistRejected.body);
        const silentRejectionEvent = await tenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE idempotency_key = $1',
          ['waitlist:' + silentWaitlistId + ':waitlist_rejected'],
        );
        assert.equal(Number(silentRejectionEvent.rows[0].n), 0,
          'disabled waitlist rejection SMS must not create an outbox event');
        await tenantDb.query(
          `UPDATE public.customer_communication_preferences
              SET enabled = true, updated_at = now()
            WHERE tenant_id = $1 AND event_type = 'waitlist_rejected'`,
          [provisioned.id],
        );

        // Even with global preference, entitlement and quota enabled, the
        // one-action opt-out on a rejection must leave the status update intact.
        const silentRejectedDate = new Date(Date.now() + 75 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const silentRejectedCreated = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/waitlist`,
          payload: {
            customer_name: 'Silent Rejection Integration Customer',
            customer_phone: '0501234567',
            service_ids: [smsIndependenceService.rows[0].id],
            preferred_date: silentRejectedDate,
            language: 'he',
          },
        });
        assert.equal(silentRejectedCreated.statusCode, 201, silentRejectedCreated.body);
        const silentRejectedId = silentRejectedCreated.json().id as string;
        const silentRejectedResponse = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/waitlist/${silentRejectedId}`,
          headers: manageHeaders,
          payload: { status: 'rejected', notify_customer: false },
        });
        assert.equal(silentRejectedResponse.statusCode, 200, silentRejectedResponse.body);
        assert.equal(silentRejectedResponse.json().status, 'rejected');
        const silentRejectedOutbox = await tenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE idempotency_key = $1',
          ['waitlist:' + silentRejectedId + ':waitlist_rejected'],
        );
        assert.equal(Number(silentRejectedOutbox.rows[0].n), 0,
          'waitlist rejection with notify_customer=false must not create an Outbox row');

        // Seller-initiated changes still notify the customer, using a compact
        // business-attributed template; seller cancellation also stays queued.
        const sellerUpdateAt = new Date(Date.now() + 69 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T13:00';
        const sellerUpdate = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${routeAppointment.id}`,
          headers: manageHeaders,
          payload: { start_at: sellerUpdateAt, notify_customer: true },
        });
        assert.equal(sellerUpdate.statusCode, 200, sellerUpdate.body);
        let sellerUpdateStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'
              ORDER BY created_at DESC LIMIT 1`,
            [routeAppointment.id],
          );
          sellerUpdateStatus = state.rows[0]?.status ?? '';
          if (sellerUpdateStatus === 'ready_for_provider' || sellerUpdateStatus === 'blocked' || sellerUpdateStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(sellerUpdateStatus, 'ready_for_provider',
          'seller-initiated appointment update must enqueue and prepare a compact notification');
        const sellerUpdateOutbox = await tenantDb.query(
          `SELECT billable_units, provider_quota_units_reserved, provider_quota_units_consumed
             FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'
            ORDER BY created_at DESC LIMIT 1`,
          [routeAppointment.id],
        );
        assert.equal(Number(sellerUpdateOutbox.rows[0].billable_units), 1,
          'compact seller update should fit one Hebrew SMS segment for this fixture');
        assert.equal(Number(sellerUpdateOutbox.rows[0].provider_quota_units_reserved), 1);
        assert.equal(Number(sellerUpdateOutbox.rows[0].provider_quota_units_consumed), 0);

        // A seller can suppress exactly one update even after the global preference
        // and platform entitlement have allowed earlier messages for this appointment.
        const updateCountBeforeOptOut = Number((await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'`,
          [routeAppointment.id],
        )).rows[0].n);
        const silentSellerUpdateAt = new Date(Date.now() + 69 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T14:00';
        const silentSellerUpdate = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${routeAppointment.id}`,
          headers: manageHeaders,
          payload: { start_at: silentSellerUpdateAt, notify_customer: false },
        });
        assert.equal(silentSellerUpdate.statusCode, 200, silentSellerUpdate.body);
        const updateCountAfterOptOut = Number((await tenantDb.query(
          `SELECT count(*)::int AS n FROM public.communication_outbox
            WHERE appointment_id = $1 AND event_type = 'appointment_updated_by_business'`,
          [routeAppointment.id],
        )).rows[0].n);
        assert.equal(updateCountAfterOptOut, updateCountBeforeOptOut,
          'seller update with notify_customer=false must preserve the update and not create a second Outbox row');

        const sellerCancelNotificationResponse = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${routeAppointment.id}`,
          headers: manageHeaders,
          payload: { status: 'cancelled', notify_customer: true },
        });
        assert.equal(sellerCancelNotificationResponse.statusCode, 200, sellerCancelNotificationResponse.body);
        let sellerCancelStatus = '';
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status FROM public.communication_outbox
              WHERE appointment_id = $1 AND event_type = 'appointment_cancelled'
              ORDER BY created_at DESC LIMIT 1`,
            [routeAppointment.id],
          );
          sellerCancelStatus = state.rows[0]?.status ?? '';
          if (sellerCancelStatus === 'ready_for_provider' || sellerCancelStatus === 'blocked' || sellerCancelStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(sellerCancelStatus, 'ready_for_provider',
          'seller cancellation must enqueue and simulate a cancellation notification');

        const deleteBookingAt = new Date(Date.now() + 70 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const deleteBooking = await app.inject({
          method: 'POST',
          url: `/api/manage/${permanentToken}/appointments`,
          headers: manageHeaders,
          payload: {
            service_id: smsIndependenceService.rows[0].id,
            customer_phone: '0501234567',
            start_at: deleteBookingAt,
          },
        });
        assert.equal(deleteBooking.statusCode, 201, deleteBooking.body);
        const deleteAppointmentId = deleteBooking.json().id as string;
        const deleteAppointmentBefore = await tenantDb.query(
          'SELECT status, customer_phone_encrypted FROM public.appointments WHERE id = $1',
          [deleteAppointmentId],
        );
        assert.equal(deleteAppointmentBefore.rows[0]?.status, 'reserved');
        assert.ok(deleteAppointmentBefore.rows[0]?.customer_phone_encrypted,
          'seller-created appointment must retain its encrypted customer phone before deletion');
        const { decryptCustomerPii } = await import('../src/customerPiiCrypto');
        assert.equal(
          decryptCustomerPii(provisioned.id, 'appointments', 'customer_phone', deleteAppointmentBefore.rows[0].customer_phone_encrypted),
          '+972501234567',
          'seller delete path must be able to decrypt the stored callback phone',
        );
        const cancellationPreference = await tenantDb.query(
          `SELECT channel, enabled FROM public.customer_communication_preferences
            WHERE tenant_id = $1 AND event_type = 'appointment_cancelled'`,
          [provisioned.id],
        );
        assert.equal(cancellationPreference.rows[0]?.channel, 'sms');
        assert.equal(cancellationPreference.rows[0]?.enabled, true);
        const deleteAppointment = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${deleteAppointmentId}`,
          headers: manageHeaders,
          payload: { notify_customer: true },
        });
        assert.equal(deleteAppointment.statusCode, 204, deleteAppointment.body);
        let deleteCancellationStatus = '';
        let deleteCancellationIdempotencyKey = '';
        let deleteCancellationAppointmentId: string | null | undefined;
        for (let attempt = 0; attempt < 40; attempt++) {
          await runCommunicationWorker();
          const state = await tenantDb.query(
            `SELECT status, idempotency_key, appointment_id FROM public.communication_outbox
              WHERE event_type = 'appointment_cancelled'
                AND idempotency_key = $1
              ORDER BY created_at DESC LIMIT 1`,
            [`appointment:${deleteAppointmentId}:appointment_cancelled:deleted`],
          );
          deleteCancellationStatus = state.rows[0]?.status ?? '';
          deleteCancellationIdempotencyKey = state.rows[0]?.idempotency_key ?? '';
          deleteCancellationAppointmentId = state.rows[0]?.appointment_id;
          if (deleteCancellationStatus === 'ready_for_provider' || deleteCancellationStatus === 'blocked' || deleteCancellationStatus === 'failed') break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (!deleteCancellationStatus) {
          const recentOutbox = await tenantDb.query(
            `SELECT appointment_id, event_type, status, idempotency_key, billable_units
               FROM public.communication_outbox ORDER BY created_at DESC LIMIT 10`,
          );
          assert.fail('delete cancellation outbox row missing; recent rows: ' + JSON.stringify(recentOutbox.rows));
        }
        assert.equal(deleteCancellationStatus, 'ready_for_provider',
          'deleting a reserved seller appointment must queue a cancellation notification');
        assert.equal(deleteCancellationIdempotencyKey,
          `appointment:${deleteAppointmentId}:appointment_cancelled:deleted`,
          'delete cancellation must retain its deterministic event key after the appointment row is removed');
        assert.equal(deleteCancellationAppointmentId, null,
          'the outbox must retain the message while releasing its foreign key to the deleted appointment');

        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = $2, monthly_limit = $3, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [routePlanCode, routeOriginalPlan.rows[0]?.enabled ?? false, routeOriginalPlan.rows[0]?.monthly_limit ?? null],
        );
        if (routeOriginalSubscription.rows[0]) {
          await pool.query(
            `UPDATE public.platform_subscriptions
                SET status = $2, trial_ends_at = $3, current_period_ends_at = $4
              WHERE tenant_id = $1`,
            [provisioned.id, routeOriginalSubscription.rows[0].status,
             routeOriginalSubscription.rows[0].trial_ends_at, routeOriginalSubscription.rows[0].current_period_ends_at],
          );
        }
        await setSmsEntitlement(false);

        // No entitlement: customer rescheduling and cancellation both succeed, with no SMS row.
        await setSmsEntitlement(false);
        const customerLifecycle = await createSmsIndependenceAppointment(35);
        const customerRescheduleAt = new Date(Date.now() + 36 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T12:00';
        const customerReschedule = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerLifecycle.token}/update`,
          payload: { start_at: customerRescheduleAt },
        });
        assert.equal(customerReschedule.statusCode, 200, customerReschedule.body);
        assert.equal(await smsOutboxCount(customerLifecycle.id), 0,
          'customer rescheduling must not require an SMS entitlement or create an SMS preview');
        const customerCancel = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${customerLifecycle.token}/cancel`,
        });
        assert.equal(customerCancel.statusCode, 200, customerCancel.body);
        const customerLifecycleStatus = await tenantDb.query(
          'SELECT status FROM public.appointments WHERE id = $1', [customerLifecycle.id],
        );
        assert.equal(customerLifecycleStatus.rows[0].status, 'cancelled');
        assert.equal(await smsOutboxCount(customerLifecycle.id), 0,
          'customer cancellation must not require an SMS entitlement or create an SMS preview');

        // Entitlement on but no plan quota/add-on: rescheduling must still succeed silently.
        await setSmsEntitlement(true);
        const zeroQuotaLifecycle = await createSmsIndependenceAppointment(40);
        const zeroQuotaRescheduleAt = new Date(Date.now() + 41 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T13:00';
        const zeroQuotaReschedule = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${zeroQuotaLifecycle.token}/update`,
          payload: { start_at: zeroQuotaRescheduleAt },
        });
        assert.equal(zeroQuotaReschedule.statusCode, 200, zeroQuotaReschedule.body);
        assert.equal(await smsOutboxCount(zeroQuotaLifecycle.id), 0,
          'zero monthly SMS quota must not prevent customer rescheduling or create an SMS preview');

        // A seller may disable only the update event even when platform entitlement and quota exist.
        const smsPlan = await pool.query(
          'SELECT plan_code FROM public.platform_subscriptions WHERE tenant_id = $1',
          [provisioned!.id],
        );
        await pool.query(
          `UPDATE public.platform_communication_plan_limits
              SET enabled = true, monthly_limit = 100, updated_at = now()
            WHERE plan_code = $1 AND channel = 'sms'`,
          [smsPlan.rows[0].plan_code],
        );
        await setSmsEntitlement(true);
        await tenantDb.query(
          'UPDATE public.customer_communication_preferences SET enabled = false WHERE tenant_id = $1 AND event_type = \'appointment_updated\' AND channel = \'sms\'',
          [provisioned.id],
        );
        const sellerPreferenceLifecycle = await createSmsIndependenceAppointment(43);
        const sellerPreferenceRescheduleAt = new Date(Date.now() + 44 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T13:30';
        const sellerPreferenceReschedule = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerPreferenceLifecycle.id}`,
          headers: manageHeaders,
          payload: { start_at: sellerPreferenceRescheduleAt },
        });
        assert.equal(sellerPreferenceReschedule.statusCode, 200, sellerPreferenceReschedule.body);
        assert.equal(await smsOutboxCount(sellerPreferenceLifecycle.id), 0,
          'a disabled seller SMS event preference must not create an Outbox row even with platform quota available');
        await tenantDb.query(
          'UPDATE public.customer_communication_preferences SET enabled = true WHERE tenant_id = $1 AND event_type = \'appointment_updated\' AND channel = \'sms\'',
          [provisioned.id],
        );

        // Seller update and cancellation also remain available without SMS entitlement.
        await setSmsEntitlement(false);
        const sellerLifecycle = await createSmsIndependenceAppointment(45);
        const sellerRescheduleAt = new Date(Date.now() + 46 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T14:00';
        const sellerReschedule = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerLifecycle.id}`,
          headers: manageHeaders,
          payload: { start_at: sellerRescheduleAt },
        });
        assert.equal(sellerReschedule.statusCode, 200, sellerReschedule.body);
        const sellerAccessAfterReschedule = await tenantDb.query(
          `SELECT c.revoked_at, c.expires_at, a.end_at
             FROM public.customer_appointment_access c
             JOIN public.appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
            WHERE c.tenant_id = $1 AND c.appointment_id = $2`,
          [provisioned.id, sellerLifecycle.id],
        );
        assert.equal(sellerAccessAfterReschedule.rowCount, 1);
        assert.equal(sellerAccessAfterReschedule.rows[0].revoked_at, null,
          'seller rescheduling must keep the existing customer management token active');
        assert.equal(
          new Date(sellerAccessAfterReschedule.rows[0].expires_at).getTime(),
          new Date(sellerAccessAfterReschedule.rows[0].end_at).getTime() + 90 * 24 * 60 * 60 * 1000,
          'seller rescheduling must extend the active token to 90 days after the new appointment end',
        );
        const sellerCancel = await app.inject({
          method: 'PATCH',
          url: `/api/manage/${permanentToken}/appointments/${sellerLifecycle.id}`,
          headers: manageHeaders,
          payload: { status: 'cancelled' },
        });
        assert.equal(sellerCancel.statusCode, 200, sellerCancel.body);
        const sellerAccessAfterCancel = await tenantDb.query(
          'SELECT revoked_at FROM public.customer_appointment_access WHERE tenant_id = $1 AND appointment_id = $2',
          [provisioned.id, sellerLifecycle.id],
        );
        assert.ok(sellerAccessAfterCancel.rows[0]?.revoked_at,
          'seller cancellation must revoke the customer management token');
        const revokedSellerLinkUpdate = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/customer-appointments/${sellerLifecycle.token}/update`,
          payload: { start_at: new Date(Date.now() + 47 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T14:30' },
        });
        assert.equal(revokedSellerLinkUpdate.statusCode, 404,
          'a revoked appointment token must not be revived by a self-reschedule attempt');
        assert.equal(await smsOutboxCount(sellerLifecycle.id), 0,
          'seller update and cancellation must not require an SMS entitlement or create SMS previews');

        // Deleting from the seller calendar must obey the same optional-channel rule.
        const sellerDeleteLifecycle = await createSmsIndependenceAppointment(50);
        const cancellationSmsBeforeDelete = Number((await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE channel = 'sms' AND event_type = 'appointment_cancelled'",
        )).rows[0].n);
        const sellerDelete = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/appointments/${sellerDeleteLifecycle.id}`,
          headers: manageHeaders,
        });
        assert.equal(sellerDelete.statusCode, 204, sellerDelete.body);
        const cancellationSmsAfterDelete = Number((await tenantDb.query(
          "SELECT count(*)::int AS n FROM public.communication_outbox WHERE channel = 'sms' AND event_type = 'appointment_cancelled'",
        )).rows[0].n);
        assert.equal(cancellationSmsAfterDelete, cancellationSmsBeforeDelete,
          'seller deletion must not create an SMS preview when the platform entitlement is disabled');

        const appointmentBeforeLeadDeletion = await tenantDb.query(
          'SELECT lead_id FROM public.appointments WHERE id = $1', [customerAppointment.rows[0].id],
        );
        assert.equal(appointmentBeforeLeadDeletion.rows[0].lead_id, linkedLead.rows[0].id,
          'the appointment must be linked to the intended CRM inquiry before seller deletion');
        const sellerDeletedCancelledLead = await app.inject({
          method: 'DELETE',
          url: `/api/manage/${permanentToken}/leads/${linkedLead.rows[0].id}`,
          headers: manageHeaders,
        });
        assert.equal(sellerDeletedCancelledLead.statusCode, 204, 'seller must be able to permanently delete the customer-cancelled CRM inquiry');
        const appointmentAfterLeadDeletion = await tenantDb.query(
          'SELECT id, lead_id, status FROM public.appointments WHERE id = $1',
          [customerAppointment.rows[0].id],
        );
        assert.equal(appointmentAfterLeadDeletion.rowCount, 1, 'deleting the CRM inquiry must not delete the calendar appointment');
        assert.equal(appointmentAfterLeadDeletion.rows[0].lead_id, null, 'the optional CRM link must be cleared on lead deletion');
        assert.equal(appointmentAfterLeadDeletion.rows[0].status, 'cancelled');

        const pushConfig = await app.inject({ method: 'GET', url: `/api/biz/${provisioned.slug}/push/config` });
        assert.equal(pushConfig.statusCode, 200);
        assert.equal(pushConfig.json().enabled, true, 'fresh tenant Push must be available immediately after provisioning');

        const initialPushSettings = await app.inject({ method: 'GET', url: `/api/manage/${permanentToken}/push/settings`, headers: manageHeaders });
        assert.equal(initialPushSettings.statusCode, 200);
        assert.equal(initialPushSettings.json().seller_effective, true);
        assert.equal(initialPushSettings.json().customer_effective, true);
        const sellerOff = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { seller_enabled: false },
        });
        assert.equal(sellerOff.statusCode, 200);
        const sellerDisabledAttempt = await app.inject({
          method: 'POST', url: `/api/manage/${permanentToken}/push/subscriptions`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { subscription: customerSubscription },
        });
        assert.equal(sellerDisabledAttempt.statusCode, 403);
        const sellerOn = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { seller_enabled: true },
        });
        assert.equal(sellerOn.statusCode, 200);
        const sellerRegistered = await app.inject({
          method: 'POST', url: `/api/manage/${permanentToken}/push/subscriptions`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { subscription: customerSubscription },
        });
        assert.equal(sellerRegistered.statusCode, 200, sellerRegistered.body);

        let pushTargetCounter = 0;
        const createPushTarget = async () => {
          pushTargetCounter += 1;
          const startAt = new Date(Date.now() + (60 + pushTargetCounter * 60) * 60 * 1000);
          const endAt = new Date(startAt.getTime() + 30 * 60 * 1000);
          const appointment = await tenantDb.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, start_at, end_at, source, status)
             VALUES ($1, 'Push integration service', '+972501234567', $2, $3, 'website', 'reserved')
             RETURNING id`,
            [provisioned!.id, startAt, endAt],
          );
          const targetId = appointment.rows[0].id as string;
          const capabilityId = randomUUID();
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          const token = derivePushCapabilityToken(
            provisioned!.id, 'appointment', targetId, capabilityId, expiresAt, process.env.PUSH_CAPABILITY_HMAC_KEY!,
          );
          await tenantDb.query(
            `INSERT INTO public.push_target_link_capabilities
               (id, tenant_id, target_type, target_id, token_hash, expires_at)
             VALUES ($1, $2, 'appointment', $3, $4, $5)`,
            [capabilityId, provisioned!.id, targetId, hashPushCapability(token), expiresAt],
          );
          return token;
        };

        const firstCapability = await createPushTarget();
        const firstConsent = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: firstCapability, explicit_consent: true, subscription: customerSubscription },
        });
        assert.equal(firstConsent.statusCode, 200, firstConsent.body);
        assert.equal(firstConsent.json().already_enabled, false);

        const activeStatus = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(activeStatus.json().active, true);

        const secondCapability = await createPushTarget();
        const silentLink = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: secondCapability, explicit_consent: false, subscription: customerSubscription },
        });
        assert.equal(silentLink.statusCode, 200, silentLink.body);
        assert.equal(silentLink.json().already_enabled, true, 'same browser and tenant must reuse its active consent');
        const consentCounts = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.push_device_consents WHERE tenant_id = $1 AND revoked_at IS NULL) AS devices, ' +
          '(SELECT count(*)::int FROM public.push_subscription_targets WHERE tenant_id = $1 AND revoked_at IS NULL) AS targets',
          [provisioned.id],
        );
        assert.equal(consentCounts.rows[0].devices, 1, 'one persistent device consent must cover multiple targets');
        assert.equal(consentCounts.rows[0].targets, 2, 'each booking still needs its own target link');

        const revoked = await app.inject({
          method: 'DELETE',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(revoked.statusCode, 200);
        const revokedStatus = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(revokedStatus.json().active, false);

        const reenabled = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: firstCapability, explicit_consent: true, subscription: customerSubscription },
        });
        assert.equal(reenabled.statusCode, 200, reenabled.body);
        assert.equal(reenabled.json().already_enabled, false, 'explicit consent must reactivate a revoked device');
        const activeAgain = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(activeAgain.json().active, true);
        const customerOff = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { customer_enabled: false },
        });
        assert.equal(customerOff.statusCode, 200);
        const disabledCustomerConfig = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/push/config`,
        });
        assert.equal(disabledCustomerConfig.json().enabled, false);
        const blockedCustomerConsent = await app.inject({
          method: 'POST', url: `/api/biz/${provisioned.slug}/push/consent`,
          payload: { token: firstCapability, explicit_consent: false, subscription: customerSubscription },
        });
        assert.equal(blockedCustomerConsent.statusCode, 403);
        const customerOn = await app.inject({
          method: 'PATCH', url: `/api/manage/${permanentToken}/push/settings`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { customer_enabled: true },
        });
        assert.equal(customerOn.statusCode, 200);
        const enabledCustomerConfig = await app.inject({
          method: 'GET', url: `/api/biz/${provisioned.slug}/push/config`,
        });
        assert.equal(enabledCustomerConfig.json().enabled, true);
        const sellerRemoved = await app.inject({
          method: 'DELETE', url: `/api/manage/${permanentToken}/push/subscriptions`,
          headers: { ...manageHeaders, 'content-type': 'application/json' }, payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(sellerRemoved.statusCode, 200);
        const customerStillActive = await app.inject({
          method: 'POST',
          url: `/api/biz/${provisioned.slug}/push/subscriptions/customer/status`,
          payload: { endpoint: customerSubscription.endpoint },
        });
        assert.equal(customerStillActive.json().active, true,
          'removing seller Push on this browser must not revoke independent customer consent');

        // Retention must wait for pending Push events, then remove only target
        // links/capabilities while preserving the tenant+device consent record.
        await pool.query(
          `UPDATE public.platform_retention_policies
              SET delete_enabled = true, retention_days = 1
            WHERE plan_code = 'standard' AND
              ((record_type = 'appointment' AND record_status = 'cancelled') OR
               (record_type = 'waitlist' AND record_status = 'closed') OR
               (record_type = 'push' AND record_status = 'completed'))`,
        );
        const subscriptionRow = await tenantDb.query(
          'SELECT id FROM public.push_subscriptions WHERE tenant_id = $1 AND audience = $2 AND endpoint_hash = $3',
          [provisioned.id, 'customer', hashPushCapability(customerSubscription.endpoint)],
        );
        const subscriptionId = subscriptionRow.rows[0].id as string;
        const oldStart = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
        const oldEnd = new Date(oldStart.getTime() + 30 * 60 * 1000);
        const expiredAppointment = await tenantDb.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, start_at, end_at, source, status, status_changed_at)
           VALUES ($1, 'Expired Push appointment', '+972501234567', $2, $3, 'manual', 'cancelled', now() - interval '3 days')
           RETURNING id`,
          [provisioned.id, oldStart, oldEnd],
        );
        const expiredAppointmentId = expiredAppointment.rows[0].id as string;
        const expiredWaitlist = await tenantDb.query(
          `INSERT INTO public.waitlist_entries
             (tenant_id, customer_phone, service_ids, service_names, preferred_date, status, updated_at)
           VALUES ($1, '+972501234567', ARRAY[$2::uuid], ARRAY['Expired service'], (now() - interval '3 days')::date, 'closed', now() - interval '3 days')
           RETURNING id`,
          [provisioned.id, service60BufferId],
        );
        const expiredWaitlistId = expiredWaitlist.rows[0].id as string;
        for (const [targetType, targetId] of [
          ['appointment', expiredAppointmentId],
          ['waitlist', expiredWaitlistId],
        ] as const) {
          await tenantDb.query(
            'INSERT INTO public.push_subscription_targets (tenant_id, target_type, target_id, subscription_id) VALUES ($1, $2, $3, $4)',
            [provisioned.id, targetType, targetId, subscriptionId],
          );
          await tenantDb.query(
            `INSERT INTO public.push_target_link_capabilities
               (tenant_id, target_type, target_id, token_hash, expires_at)
             VALUES ($1, $2, $3, $4, now() + interval '7 days')`,
            [provisioned.id, targetType, targetId, hashPushCapability(randomUUID())],
          );
          await tenantDb.query(
            `INSERT INTO public.push_outbox
               (tenant_id, audience, event_type, target_type, target_id, payload, status)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending')`,
            [provisioned.id, targetType === 'appointment' ? 'customer' : 'seller',
             targetType === 'appointment' ? 'customer.appointment_cancelled' : 'seller.waitlist_created',
             targetType, targetId, JSON.stringify({ title: 'BTime', body: 'Cleanup integration test', url: '/' })],
          );
        }

        const runRetentionCleanup = () => execFileSync(
          'npx',
          ['tsx', 'scripts/cleanup-expired-crm.ts', '--apply'],
          {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { ...process.env, APP_DATABASE_URL: databaseUrl, DATABASE_SSL: 'false' },
          },
        );
        const deferredCleanup = runRetentionCleanup();
        assert.match(deferredCleanup, /preflight passed/i);
        const retainedTargets = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.appointments WHERE id = $1) AS appointment_count, ' +
          '(SELECT count(*)::int FROM public.waitlist_entries WHERE id = $2) AS waitlist_count',
          [expiredAppointmentId, expiredWaitlistId],
        );
        assert.equal(retainedTargets.rows[0].appointment_count, 1, 'pending appointment Push must defer appointment retention');
        assert.equal(retainedTargets.rows[0].waitlist_count, 1, 'pending waitlist Push must defer waitlist retention');

        await tenantDb.query(
          `UPDATE public.push_outbox SET status = 'done', processed_at = now() - interval '3 days'
            WHERE tenant_id = $1 AND target_id = ANY($2::uuid[])`,
          [provisioned.id, [expiredAppointmentId, expiredWaitlistId]],
        );
        const appointmentEvent = await tenantDb.query(
          "SELECT id FROM public.push_outbox WHERE tenant_id = $1 AND target_type = 'appointment' AND target_id = $2",
          [provisioned.id, expiredAppointmentId],
        );
        const pendingDelivery = await tenantDb.query(
          `INSERT INTO public.push_deliveries (tenant_id, outbox_id, subscription_id, status)
           VALUES ($1, $2, $3, 'pending') RETURNING id`,
          [provisioned.id, appointmentEvent.rows[0].id, subscriptionId],
        );
        runRetentionCleanup();
        const deliveryDeferredTargets = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.appointments WHERE id = $1) AS appointment_count, ' +
          '(SELECT count(*)::int FROM public.waitlist_entries WHERE id = $2) AS waitlist_count',
          [expiredAppointmentId, expiredWaitlistId],
        );
        assert.equal(deliveryDeferredTargets.rows[0].appointment_count, 1,
          'a pending delivery must defer appointment retention even after its outbox event is marked done');
        assert.equal(deliveryDeferredTargets.rows[0].waitlist_count, 0,
          'a completed waitlist event may be cleaned independently');
        const partiallyCleanedPushHistory = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.push_outbox WHERE tenant_id = $1 AND target_id = $2) AS appointment_events, ' +
          '(SELECT count(*)::int FROM public.push_outbox WHERE tenant_id = $1 AND target_id = $3) AS waitlist_events',
          [provisioned.id, expiredAppointmentId, expiredWaitlistId],
        );
        assert.equal(partiallyCleanedPushHistory.rows[0].appointment_events, 1,
          'an expired outbox event with a pending delivery must be retained');
        assert.equal(partiallyCleanedPushHistory.rows[0].waitlist_events, 0,
          'expired completed Push history must be removed with its target');

        await tenantDb.query(
          "UPDATE public.push_deliveries SET status = 'sent', sent_at = now() WHERE id = $1",
          [pendingDelivery.rows[0].id],
        );
        runRetentionCleanup();
        const cleanedTargets = await tenantDb.query(
          'SELECT (SELECT count(*)::int FROM public.appointments WHERE id = $1) AS appointment_count, ' +
          '(SELECT count(*)::int FROM public.waitlist_entries WHERE id = $2) AS waitlist_count, ' +
          '(SELECT count(*)::int FROM public.push_subscription_targets WHERE tenant_id = $3 AND target_id = ANY($4::uuid[])) AS links, ' +
          '(SELECT count(*)::int FROM public.push_target_link_capabilities WHERE tenant_id = $3 AND target_id = ANY($4::uuid[])) AS capabilities, ' +
          '(SELECT count(*)::int FROM public.push_device_consents WHERE tenant_id = $3 AND subscription_id = $5 AND revoked_at IS NULL) AS device_consents, ' +
          '(SELECT count(*)::int FROM public.push_outbox WHERE tenant_id = $3 AND target_id = ANY($4::uuid[])) AS push_events, ' +
          '(SELECT count(*)::int FROM public.push_deliveries d JOIN public.push_outbox o ON o.tenant_id = d.tenant_id AND o.id = d.outbox_id WHERE o.tenant_id = $3 AND o.target_id = ANY($4::uuid[])) AS push_deliveries',
          [expiredAppointmentId, expiredWaitlistId, provisioned.id, [expiredAppointmentId, expiredWaitlistId], subscriptionId],
        );
        assert.equal(cleanedTargets.rows[0].appointment_count, 0);
        assert.equal(cleanedTargets.rows[0].waitlist_count, 0);
        assert.equal(cleanedTargets.rows[0].links, 0, 'completed targets must not leave Push subscription links behind');
        assert.equal(cleanedTargets.rows[0].capabilities, 0, 'completed targets must not leave link capabilities behind');
        assert.equal(cleanedTargets.rows[0].device_consents, 1, 'target cleanup must preserve device-level consent');
        assert.equal(cleanedTargets.rows[0].push_events, 0, 'expired completed Push history must be removed');
        assert.equal(cleanedTargets.rows[0].push_deliveries, 0, 'deleting Push history must cascade to delivery history');

        // Exercise the documented removal path against this disposable tenant only.
        const { readFileSync: readRollbackSql } = await import('node:fs');
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-028-appointment-cancellation-attribution.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-028-appointment-cancellation-attribution.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-027-customer-sms-settings.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-026-communication-outbox.sql', 'utf8'));
        await tenantDb.query(readRollbackSql('../database-migrations/rollback/tenant-025-customer-appointment-access.sql', 'utf8'));
        const removedFeatureTables = await tenantDb.query(
          `SELECT to_regclass('public.customer_sms_settings') AS customer_sms_settings,
                  to_regclass('public.communication_outbox') AS communication_outbox,
                  to_regclass('public.sms_outbox') AS sms_outbox,
                  to_regclass('public.customer_appointment_access') AS customer_appointment_access`,
        );
        assert.equal(removedFeatureTables.rows[0].customer_sms_settings, null);
        assert.equal(removedFeatureTables.rows[0].communication_outbox, null);
        assert.equal(removedFeatureTables.rows[0].sms_outbox, null);
        assert.equal(removedFeatureTables.rows[0].customer_appointment_access, null);
        const removedCancellationAttribution = await tenantDb.query(
          "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'appointments' AND column_name = 'cancelled_by'",
        );
        assert.equal(removedCancellationAttribution.rows[0].n, 0, 'manual rollback must remove the cancellation actor column');
        const removedFeatureColumns = await tenantDb.query(
          `SELECT count(*)::int AS n FROM information_schema.columns
            WHERE table_schema = 'public'
              AND ((table_name = 'appointments' AND column_name = 'customer_language')
                OR (table_name = 'waitlist_entries' AND column_name = 'customer_language'))`,
        );
        assert.equal(removedFeatureColumns.rows[0].n, 0, 'full rollback must remove the temporary language columns');
        const restoredLeadStatuses = await tenantDb.query(
          "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check'",
        );
        assert.doesNotMatch(restoredLeadStatuses.rows[0].definition, /customer_cancelled/,
          'full rollback must restore the original CRM status constraint');
      } finally {
        await tenantDb.end();
      }
      const registryState = await pool.query(
        `SELECT b.status, s.status AS subscription_status, s.trial_ends_at,
                t.database_name, a.storage_mode, t.server_id
           FROM public.businesses b
           JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
           JOIN app.storage_targets t ON t.target_id = a.target_id
           JOIN public.platform_subscriptions s ON s.tenant_id = b.id
          WHERE b.id = $1`,
        [provisioned.id],
      );
      assert.equal(registryState.rowCount, 1);
      assert.equal(registryState.rows[0].status, 'active');
      assert.equal(registryState.rows[0].subscription_status, 'trialing');
      assert.equal(registryState.rows[0].database_name, provisioned.database);
      assert.equal(registryState.rows[0].storage_mode, 'dedicated');
      assert.equal(registryState.rows[0].server_id, 'primary');
      assert.ok(new Date(registryState.rows[0].trial_ends_at).getTime() > Date.now());
      await assert.rejects(
        provisionBusinessForOwner({ id: userId, email, phone: '+972501234567' }, { name: 'Duplicate Business', slug: `duplicate-${businessSlug}`, storefront_language: 'he' }),
        /business_already_exists/,
      );

      const ownerLogin = await app.inject({
        method: 'POST', url: '/api/auth/login', payload: { email, password: 'new-correct-horse-battery' },
      });
      assert.equal(ownerLogin.statusCode, 200);
      const ownerCookie = String(ownerLogin.headers['set-cookie']).split(';')[0];
      ownerSessionCookie = ownerCookie;
      const permanentManagementLink = await app.inject({
        method: 'POST', url: '/api/auth/management-link', headers: { cookie: ownerCookie },
      });
      assert.equal(permanentManagementLink.statusCode, 200);
      assert.equal(permanentManagementLink.json().management_url, provisioned.management_url,
        'account access must return the same permanent management URL');
      const ownerManagement = await app.inject({
        method: 'GET', url: `/api/manage/${permanentToken}/business`, headers: { cookie: ownerCookie },
      });
      assert.equal(ownerManagement.statusCode, 200, 'the matching owner session must open management APIs');
      assert.equal(ownerManagement.json().onboarding_completed_at, null,
        'newly provisioned businesses must start with guided onboarding incomplete');
      const completeOnboarding = await app.inject({
        method: 'POST',
        url: `/api/manage/${permanentToken}/onboarding/complete`,
        headers: { cookie: ownerCookie },
      });
      assert.equal(completeOnboarding.statusCode, 200);
      assert.ok(completeOnboarding.json().completed_at);
      const onboardingState = await pool.query(
        'SELECT app.get_tenant_onboarding_completed_at($1) AS completed_at',
        [provisioned.id],
      );
      assert.ok(onboardingState.rows[0].completed_at,
        'onboarding completion must persist in the central Registry');
      const cancellation = await app.inject({
        method: 'POST', url: '/api/auth/subscription/cancel', headers: { cookie: ownerCookie },
      });
      assert.equal(cancellation.statusCode, 200);
      assert.equal(cancellation.json().canceled, true);
      const canceledState = await pool.query(
        `SELECT s.status, app.is_tenant_subscription_accessible(b.id) AS accessible
           FROM public.businesses b JOIN public.platform_subscriptions s ON s.tenant_id = b.id
          WHERE b.id = $1`,
        [provisioned.id],
      );
      assert.equal(canceledState.rows[0].status, 'canceled');
      assert.equal(canceledState.rows[0].accessible, false);
      const ownerAccountAfterCancel = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: ownerCookie } });
      assert.equal(ownerAccountAfterCancel.statusCode, 200, 'owner account must remain available after subscription cancellation');
      const secondCancellation = await app.inject({
        method: 'POST', url: '/api/auth/subscription/cancel', headers: { cookie: ownerCookie },
      });
      assert.equal(secondCancellation.statusCode, 409);
    } finally {
      if (provisioned) {
        await pool.query(`DROP DATABASE IF EXISTS "${provisioned.database}" WITH (FORCE)`).catch(() => {});
        await pool.query('DELETE FROM app.tenant_storage_assignments WHERE tenant_id = $1', [provisioned.id]).catch(() => {});
        await pool.query('DELETE FROM app.storage_targets WHERE database_name = $1 AND server_id = $2', [provisioned.database, 'primary']).catch(() => {});
        await pool.query('DELETE FROM public.businesses WHERE id = $1', [provisioned.id]).catch(() => {});
      }
    }

    // Admin routes reject anonymous and ordinary-owner sessions.
    const anonymousAdmin = await app.inject({ method: 'GET', url: '/api/admin/businesses' });
    assert.equal(anonymousAdmin.statusCode, 401);
    const ownerSessionAdmin = await app.inject({
      method: 'GET',
      url: '/api/admin/businesses',
      headers: { cookie: ownerSessionCookie },
    });
    assert.equal(ownerSessionAdmin.statusCode, 401);

    // A verified account promoted to super_admin must be able to use its session cookie
    // without sending the emergency API token from the browser.
    const superAdminEmail = `platform-admin-${randomUUID()}@example.test`;
    const superAdminRegistration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: superAdminEmail,
        phone: '+972501234569',
        password: 'correct-horse-admin-password',
        termsAccepted: true,
        privacyAccepted: true,
        consentVersion: '2026-12-02-sms-v1',
        preferredLanguage: 'ru',
      },
    });
    assert.equal(superAdminRegistration.statusCode, 202);
    assert.match(sentEmails[2].subject, /Подтвердите адрес электронной почты/);
    assert.match(sentEmails[2].htmlContent, /lang="ru" dir="ltr"/);
    const superAdminVerifyToken = extractToken(sentEmails[2].htmlContent, 'verify-email');
    const superAdminVerification = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-email',
      payload: { token: superAdminVerifyToken },
    });
    assert.equal(superAdminVerification.statusCode, 200);
    const superAdminCookie = String(superAdminVerification.headers['set-cookie']).split(';')[0];
    await pool.query(
      "UPDATE public.platform_users SET role = 'super_admin' WHERE email = $1",
      [superAdminEmail],
    );
    const superAdminMe = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: superAdminCookie } });
    assert.equal(superAdminMe.statusCode, 200);
    const superAdminAccountAccess = await app.inject({ method: 'GET', url: '/api/auth/account-access', headers: { cookie: superAdminCookie } });
    assert.equal(superAdminAccountAccess.statusCode, 200, 'the account page keeps its existing super-admin redirect behavior');
    assert.equal(superAdminMe.json().user.preferred_language, 'ru', 'registration must persist the selected interface language independently of the consent locale');
    const superAdminAccess = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { cookie: superAdminCookie },
    });
    assert.equal(superAdminAccess.statusCode, 200);

    // Exercise ownerless/manual business visibility and the two-step deletion flow.
    const adminToken = 't'.repeat(48);
    process.env.SUPERADMIN_API_TOKEN = adminToken;
    const adminHeaders = { authorization: `Bearer ${adminToken}` };
    const legalAdminRead = await app.inject({
      method: 'GET', url: '/api/admin/platform-content/legal_documents', headers: adminHeaders,
    });
    assert.equal(legalAdminRead.statusCode, 200);
    const legalAdminContent = legalAdminRead.json().content;
    const sharedLegalVersion = legalAdminContent.version.he;
    const synchronizedLegalContent = {
      ...legalAdminContent,
      version: { he: sharedLegalVersion, en: sharedLegalVersion, ru: sharedLegalVersion },
    };
    const synchronizedLegalSave = await app.inject({
      method: 'PUT',
      url: '/api/admin/platform-content/legal_documents',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      payload: synchronizedLegalContent,
    });
    assert.equal(synchronizedLegalSave.statusCode, 200, 'the legal editor must save a single shared release version across all languages');
    const mismatchedLegalSave = await app.inject({
      method: 'PUT',
      url: '/api/admin/platform-content/legal_documents',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      payload: { ...synchronizedLegalContent, version: { he: sharedLegalVersion, en: 'different-version', ru: sharedLegalVersion } },
    });
    assert.equal(mismatchedLegalSave.statusCode, 400, 'the API must reject mismatched legal-document versions');
    const manualSlug = `manual-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const manualName = 'Manual Integration Business';
    const claimEmail = `claim-${randomUUID()}@example.test`;
    const claimRegistration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: claimEmail,
        phone: '+972501234568',
        password: 'new-correct-horse-battery',
        termsAccepted: true,
        privacyAccepted: true,
        consentVersion: '2026-12-02-sms-v1',
        preferredLanguage: 'ru',
      },
    });
    assert.equal(claimRegistration.statusCode, 202);
    const claimVerificationEmail = sentEmails.filter(message => message.to[0]?.email === claimEmail).at(-1);
    assert.ok(claimVerificationEmail);
    const claimVerificationToken = extractToken(claimVerificationEmail.htmlContent, 'verify-email');
    const claimVerification = await app.inject({
      method: 'POST', url: '/api/auth/verify-email', payload: { token: claimVerificationToken },
    });
    assert.equal(claimVerification.statusCode, 200);
    claimSessionCookie = String(claimVerification.headers['set-cookie']).split(';')[0];
    let manualBusinessId = '';
    let manualDatabase = '';
    try {
      const manualCreated = await pool.query(
        'SELECT app.create_business($1, $2, NULL, $3::jsonb) AS id',
        [manualSlug, manualName, JSON.stringify({})],
      );
      manualBusinessId = manualCreated.rows[0].id as string;
      await pool.query('UPDATE public.businesses SET email = $2 WHERE id = $1', [manualBusinessId, claimEmail]);
      const originalTrialStartedAt = new Date('2026-01-10T12:00:00.000Z');
      const originalTrialEndsAt = new Date('2027-01-10T12:00:00.000Z');
      await pool.query(
        `INSERT INTO public.platform_subscriptions (tenant_id, status, plan_code, trial_started_at, trial_ends_at)
         VALUES ($1, 'trialing', 'standard', $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE SET status = 'trialing', plan_code = 'standard',
           trial_started_at = EXCLUDED.trial_started_at, trial_ends_at = EXCLUDED.trial_ends_at`,
        [manualBusinessId, originalTrialStartedAt, originalTrialEndsAt],
      );
      const adminPlanUpdate = await app.inject({
        method: 'PATCH', url: `/api/admin/businesses/${manualBusinessId}/subscription`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { status: 'trialing', plan_code: 'plus', trial_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() },
      });
      assert.equal(adminPlanUpdate.statusCode, 200, 'Super Admin can assign Plus without changing subscription status');
      const assignedPlan = await pool.query(
        'SELECT status, plan_code, trial_started_at, trial_ends_at FROM public.platform_subscriptions WHERE tenant_id = $1',
        [manualBusinessId],
      );
      assert.equal(assignedPlan.rows[0].status, 'trialing');
      assert.equal(assignedPlan.rows[0].plan_code, 'plus');
      assert.equal(new Date(assignedPlan.rows[0].trial_started_at).toISOString(), originalTrialStartedAt.toISOString(),
        'changing only the plan must not restart the trial');
      assert.equal(new Date(assignedPlan.rows[0].trial_ends_at).toISOString(), originalTrialEndsAt.toISOString(),
        'changing only the plan must preserve the existing trial end date');
      const adminStatusUpdate = await app.inject({
        method: 'PATCH', url: `/api/admin/businesses/${manualBusinessId}/subscription`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { status: 'active' },
      });
      assert.equal(adminStatusUpdate.statusCode, 200);
      const statusAfterPlanAssignment = await pool.query(
        'SELECT status, plan_code FROM public.platform_subscriptions WHERE tenant_id = $1',
        [manualBusinessId],
      );
      assert.equal(statusAfterPlanAssignment.rows[0].status, 'active');
      assert.equal(statusAfterPlanAssignment.rows[0].plan_code, 'plus',
        'changing subscription status without a plan must preserve the assigned Plus plan');
      // Exercise the durable Registry/Tenant business sync lifecycle using a real
      // disposable Dedicated tenant: owner profile, Super Admin status, domains and retry.
      const { provisionBusinessForOwner: provisionSyncBusiness } = await import('../src/provisioning');
      let syncBusiness: Awaited<ReturnType<typeof provisionSyncBusiness>> | undefined;
      let syncTenantDb: import('pg').Client | undefined;
      try {
        syncBusiness = await provisionSyncBusiness(
          { id: userId, email, phone: '+972501234567' },
          { name: 'Sync Lifecycle Integration', slug: 'sync-' + randomUUID().replace(/-/g, '').slice(0, 16), storefront_language: 'he' },
        );
        const syncToken = new URL(syncBusiness.management_url).pathname.split('/').pop()!;
        const syncTenantUrl = new URL(databaseUrl);
        syncTenantUrl.pathname = '/' + syncBusiness.database;
        syncTenantDb = new pgModule.default.Client({ connectionString: syncTenantUrl.toString() });
        await syncTenantDb.connect();

        const sharedFixtureTenantId = randomUUID();
        const ownServiceId = randomUUID();
        const foreignServiceId = randomUUID();
        await syncTenantDb.query(
          'INSERT INTO public.businesses (id, slug, name) VALUES ($1, $2, $3)',
          [sharedFixtureTenantId, 'foreign-' + sharedFixtureTenantId.replace(/-/g, '').slice(0, 12), 'Foreign Tenant'],
        );
        await syncTenantDb.query(
          `INSERT INTO public.products (id, tenant_id, kind, name)
           VALUES ($1, $2, 'service', 'Own tenant service'),
                  ($3, $4, 'service', 'Foreign tenant service')`,
          [ownServiceId, syncBusiness.id, foreignServiceId, sharedFixtureTenantId],
        );
        const ownAppointmentId = randomUUID();
        const foreignAppointmentId = randomUUID();
        await syncTenantDb.query(
          `INSERT INTO public.appointments
             (id, tenant_id, service_name, start_at, end_at, source, status)
           VALUES
             ($1, $2, 'Own appointment', '2030-01-01T08:00:00Z', '2030-01-01T08:30:00Z', 'manual', 'reserved'),
             ($3, $4, 'Foreign appointment', '2030-01-01T08:00:00Z', '2030-01-01T08:30:00Z', 'manual', 'reserved')`,
          [ownAppointmentId, syncBusiness.id, foreignAppointmentId, sharedFixtureTenantId],
        );
        await syncTenantDb.query(
          `INSERT INTO public.appointment_blocks (tenant_id, start_at, end_at, reason)
           VALUES ($1, '2030-01-01T09:00:00Z', '2030-01-01T09:30:00Z', 'Foreign tenant block')`,
          [sharedFixtureTenantId],
        );
        await syncTenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [syncBusiness.id]);
        const ownBusyRanges = await loadBusyMinuteRanges(
          syncTenantDb as unknown as import('pg').PoolClient,
          '2030-01-01', '2030-01-01', 'Asia/Jerusalem',
        );
        assert.equal(ownBusyRanges.get('2030-01-01')?.length, 1,
          'availability must not include another tenant appointment or block');
        await syncTenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [sharedFixtureTenantId]);
        const foreignBusyRanges = await loadBusyMinuteRanges(
          syncTenantDb as unknown as import('pg').PoolClient,
          '2030-01-01', '2030-01-01', 'Asia/Jerusalem',
        );
        assert.equal(foreignBusyRanges.get('2030-01-01')?.length, 2,
          'availability must include only the active tenant appointment and block');
        await syncTenantDb.query("SELECT set_config('app.current_tenant', $1, false)", [syncBusiness.id]);
        const validWaitlistEntry = await syncTenantDb.query(
          `INSERT INTO public.waitlist_entries
             (tenant_id, customer_name, customer_phone, service_ids, service_names, preferred_date)
           VALUES ($1, 'Waitlist Customer', '+972501234567', ARRAY[$2::uuid], ARRAY['Own tenant service'], CURRENT_DATE + 1)
           RETURNING id`,
          [syncBusiness.id, ownServiceId],
        );
        assert.equal(validWaitlistEntry.rowCount, 1, 'same-tenant waitlist service reference must be accepted');
        await syncTenantDb.query('DELETE FROM public.waitlist_entries WHERE id = $1', [validWaitlistEntry.rows[0].id]);
        await assert.rejects(
          syncTenantDb.query(
            `INSERT INTO public.waitlist_entries
               (tenant_id, customer_name, customer_phone, service_ids, service_names, preferred_date)
             VALUES ($1, 'Waitlist Customer', '+972501234567', ARRAY[$2::uuid], ARRAY['Foreign tenant service'], CURRENT_DATE + 1)`,
            [syncBusiness.id, foreignServiceId],
          ),
          (error: { code?: string; message?: string }) =>
            error.code === '23514' && error.message?.includes('waitlist_service_ids_must_belong_to_tenant'),
          'cross-tenant waitlist service reference must be rejected by PostgreSQL',
        );

        const sharedProviderMessageId = 'shared-provider-' + randomUUID();
        await syncTenantDb.query(
          `INSERT INTO public.communication_outbox
             (tenant_id, channel, event_type, language, status, provider_name, provider_message_id, message_text,
              encoding, billable_units, fits_single_unit)
           VALUES
             ($1, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', $3, 'Tenant A', 'GSM-7', 1, true),
             ($2, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', $3, 'Tenant B', 'GSM-7', 1, true)`,
          [syncBusiness.id, sharedFixtureTenantId, sharedProviderMessageId],
        );
        await assert.rejects(
          syncTenantDb.query(
            `INSERT INTO public.communication_outbox
               (tenant_id, channel, event_type, language, status, provider_name, provider_message_id, message_text,
                encoding, billable_units, fits_single_unit)
             VALUES ($1, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', $2, 'Duplicate Tenant A',
                     'GSM-7', 1, true)`,
            [syncBusiness.id, sharedProviderMessageId],
          ),
          (error: { code?: string }) => error.code === '23505',
          'duplicate provider message ID within one tenant must be rejected',
        );
        const sharedProviderRows = await syncTenantDb.query(
          'SELECT count(*)::int AS n FROM public.communication_outbox WHERE provider_name = $1 AND provider_message_id = $2',
          ['vibrate', sharedProviderMessageId],
        );
        assert.equal(sharedProviderRows.rows[0].n, 2,
          'the same provider message ID must be allowed for two different tenants in a Shared database');
        await syncTenantDb.query(
          'DELETE FROM public.communication_outbox WHERE provider_name = $1 AND provider_message_id = $2',
          ['vibrate', sharedProviderMessageId],
        );
        await syncTenantDb.query('DELETE FROM public.appointment_blocks WHERE tenant_id = $1', [sharedFixtureTenantId]);
        await syncTenantDb.query('DELETE FROM public.appointments WHERE id = ANY($1::uuid[])', [[ownAppointmentId, foreignAppointmentId]]);
        await syncTenantDb.query('DELETE FROM public.products WHERE id = ANY($1::uuid[])', [[ownServiceId, foreignServiceId]]);
        await syncTenantDb.query('DELETE FROM public.businesses WHERE id = $1', [sharedFixtureTenantId]);

        const profileUpdate = await app.inject({
          method: 'PATCH',
          url: '/api/manage/' + syncToken + '/business',
          headers: { cookie: ownerSessionCookie, 'content-type': 'application/json' },
          payload: { name: 'Sync Lifecycle Updated' },
        });
        assert.equal(profileUpdate.statusCode, 200, 'owner profile update must synchronize Registry and tenant copies');
        const profileCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(profileCopies[0].rows[0].name, 'Sync Lifecycle Updated');
        assert.equal(profileCopies[1].rows[0].name, 'Sync Lifecycle Updated');
        const completedProfileOperation = await pool.query(
          `SELECT status, attempts, desired_state->>'name' AS desired_name
             FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_profile'
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id],
        );
        assert.equal(completedProfileOperation.rows[0]?.status, 'completed');
        assert.equal(completedProfileOperation.rows[0]?.attempts, 1);
        assert.equal(completedProfileOperation.rows[0]?.desired_name, 'Sync Lifecycle Updated');

        // Inject a real Registry PostgreSQL failure after the Tenant profile write.
        await pool.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_profile_mirror()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF NEW.name = 'Sync Profile Failure Injected' THEN
              RAISE EXCEPTION 'integration_profile_registry_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END $function$`);
        await pool.query('CREATE TRIGGER integration_fail_profile_mirror BEFORE UPDATE ON public.businesses FOR EACH ROW EXECUTE FUNCTION public.integration_fail_profile_mirror()');
        const failedProfileSync = await app.inject({
          method: 'PATCH',
          url: '/api/manage/' + syncToken + '/business',
          headers: { cookie: ownerSessionCookie, 'content-type': 'application/json' },
          payload: { name: 'Sync Profile Failure Injected' },
        });
        assert.equal(failedProfileSync.statusCode, 503);
        const partialProfileCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(partialProfileCopies[0].rows[0].name, 'Sync Lifecycle Updated');
        assert.equal(partialProfileCopies[1].rows[0].name, 'Sync Profile Failure Injected');
        const failedProfileOperation = await pool.query(
          `SELECT id, status, last_error_code FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_profile'
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id],
        );
        assert.equal(failedProfileOperation.rows[0]?.status, 'needs_attention');
        assert.equal(failedProfileOperation.rows[0]?.last_error_code, 'P0001');
        await pool.query('DROP TRIGGER integration_fail_profile_mirror ON public.businesses');
        await pool.query('DROP FUNCTION public.integration_fail_profile_mirror()');
        const profileRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedProfileOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(profileRecovery.statusCode, 200);
        const reconciledProfileCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(reconciledProfileCopies[0].rows[0].name, 'Sync Profile Failure Injected');
        assert.equal(reconciledProfileCopies[1].rows[0].name, 'Sync Profile Failure Injected');

        await syncTenantDb.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_status_mirror()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF NEW.status = 'suspended' THEN
              RAISE EXCEPTION 'integration_status_tenant_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END $function$`);
        await syncTenantDb.query('CREATE TRIGGER integration_fail_status_mirror BEFORE UPDATE ON public.businesses FOR EACH ROW EXECUTE FUNCTION public.integration_fail_status_mirror()');
        const failedStatusSync = await app.inject({
          method: 'PATCH',
          url: '/api/admin/businesses/' + syncBusiness.id + '/status',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { status: 'suspended', reason: 'integration failure injection' },
        });
        assert.equal(failedStatusSync.statusCode, 503);
        const partialStatusCopies = await Promise.all([
          pool.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(partialStatusCopies[0].rows[0].status, 'suspended');
        assert.equal(partialStatusCopies[1].rows[0].status, 'active');
        const failedStatusOperation = await pool.query(
          `SELECT id, status FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_status'
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id],
        );
        assert.equal(failedStatusOperation.rows[0]?.status, 'needs_attention');
        await syncTenantDb.query('DROP TRIGGER integration_fail_status_mirror ON public.businesses');
        await syncTenantDb.query('DROP FUNCTION public.integration_fail_status_mirror()');
        const statusRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedStatusOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(statusRecovery.statusCode, 200);
        const suspendedCopies = await Promise.all([
          pool.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(suspendedCopies[0].rows[0].status, 'suspended');
        assert.equal(suspendedCopies[1].rows[0].status, 'suspended');

        const reactivateSyncBusiness = await app.inject({
          method: 'PATCH',
          url: '/api/admin/businesses/' + syncBusiness.id + '/status',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { status: 'active' },
        });
        assert.equal(reactivateSyncBusiness.statusCode, 200);
        const activeCopies = await Promise.all([
          pool.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT status FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(activeCopies[0].rows[0].status, 'active');
        assert.equal(activeCopies[1].rows[0].status, 'active');
        const completedStatusOperations = await pool.query(
          `SELECT count(*)::int AS n FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_status' AND status = 'completed'`,
          [syncBusiness.id],
        );
        assert.equal(completedStatusOperations.rows[0].n, 2);

        const syncDomain = 'sync-' + randomUUID().replace(/-/g, '').slice(0, 12) + '.example.test';
        await syncTenantDb.query(`
          CREATE OR REPLACE FUNCTION public.integration_fail_domain_mirror()
          RETURNS trigger LANGUAGE plpgsql AS $function$
          BEGIN
            IF NEW.domain LIKE 'sync-%' THEN
              RAISE EXCEPTION 'integration_domain_tenant_failure' USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END $function$`);
        await syncTenantDb.query('CREATE TRIGGER integration_fail_domain_mirror BEFORE INSERT OR UPDATE ON public.business_domains FOR EACH ROW EXECUTE FUNCTION public.integration_fail_domain_mirror()');
        const failedDomainSync = await app.inject({
          method: 'POST',
          url: '/api/admin/businesses/' + syncBusiness.id + '/domains',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { domain: syncDomain },
        });
        assert.equal(failedDomainSync.statusCode, 503);
        const partialDomainCopies = await Promise.all([
          pool.query('SELECT domain FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
          syncTenantDb.query('SELECT domain FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
        ]);
        assert.equal(partialDomainCopies[0].rowCount, 1);
        assert.equal(partialDomainCopies[1].rowCount, 0);
        const failedDomainOperation = await pool.query(
          `SELECT id, status FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_domain'
              AND resource_key = $2
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id, 'business.domain:' + syncDomain],
        );
        assert.equal(failedDomainOperation.rows[0]?.status, 'needs_attention');
        await syncTenantDb.query('DROP TRIGGER integration_fail_domain_mirror ON public.business_domains');
        await syncTenantDb.query('DROP FUNCTION public.integration_fail_domain_mirror()');
        const domainRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedDomainOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(domainRecovery.statusCode, 200);
        const domainCopies = await Promise.all([
          pool.query('SELECT is_verified, is_primary FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
          syncTenantDb.query('SELECT is_verified, is_primary FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
        ]);
        assert.equal(domainCopies[0].rowCount, 1);
        assert.equal(domainCopies[1].rowCount, 1);
        assert.equal(domainCopies[0].rows[0].is_verified, false);
        assert.equal(domainCopies[1].rows[0].is_verified, false);

);
        await syncTenantDb.query('CREATE TRIGGER integration_fail_domain_delete BEFORE DELETE ON public.business_domains FOR EACH ROW EXECUTE FUNCTION public.integration_fail_domain_delete()');
        const failedDomainDelete = await app.inject({
          method: 'DELETE',
          url: '/api/admin/businesses/' + syncBusiness.id + '/domains/' + encodeURIComponent(syncDomain),
          headers: adminHeaders,
        });
        assert.equal(failedDomainDelete.statusCode, 503);
        const partialDomainDeleteCopies = await Promise.all([
          pool.query('SELECT 1 FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
          syncTenantDb.query('SELECT 1 FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
        ]);
        assert.equal(partialDomainDeleteCopies[0].rowCount, 0,
          'Registry routing must be removed before the failed Tenant mirror deletion');
        assert.equal(partialDomainDeleteCopies[1].rowCount, 1);
        const failedDomainDeleteOperation = await pool.query(
          `SELECT id, status FROM app.business_sync_operations
            WHERE tenant_id = $1 AND operation_type = 'business_domain'
              AND resource_key = $2
            ORDER BY created_at DESC LIMIT 1`,
          [syncBusiness.id, 'business.domain:' + syncDomain],
        );
        assert.equal(failedDomainDeleteOperation.rows[0]?.status, 'needs_attention');
        await syncTenantDb.query('DROP TRIGGER integration_fail_domain_delete ON public.business_domains');
        await syncTenantDb.query('DROP FUNCTION public.integration_fail_domain_delete()');
        const domainDeleteRecovery = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + failedDomainDeleteOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(domainDeleteRecovery.statusCode, 200);
        const deletedDomainCopies = await Promise.all([
          pool.query('SELECT 1 FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
          syncTenantDb.query('SELECT 1 FROM public.business_domains WHERE tenant_id = $1 AND domain = $2', [syncBusiness.id, syncDomain]),
        ]);
        assert.equal(deletedDomainCopies[0].rowCount, 0);
        assert.equal(deletedDomainCopies[1].rowCount, 0);

        const currentProfile = await syncTenantDb.query(
          'SELECT name, phone, whatsapp_number, email, about_text, config FROM public.businesses WHERE id = $1',
          [syncBusiness.id],
        );
        const recoveryDesiredState = {
          name: 'Sync Lifecycle Recovered',
          phone: currentProfile.rows[0].phone,
          whatsapp_number: currentProfile.rows[0].whatsapp_number,
          email: currentProfile.rows[0].email,
          about_text: currentProfile.rows[0].about_text,
          config: currentProfile.rows[0].config,
        };
        const recoveryOperation = await pool.query(
          `INSERT INTO app.business_sync_operations
             (tenant_id, operation_type, resource_key, desired_state, status, attempts, requested_by)
           VALUES ($1, 'business_profile', 'business.profile', $2::jsonb, 'needs_attention', 1, 'integration-test')
           RETURNING id`,
          [syncBusiness.id, JSON.stringify(recoveryDesiredState)],
        );
        await pool.query(
          `UPDATE app.business_sync_operations
              SET status = 'running', lease_owner = $2,
                  lease_expires_at = now() + interval '5 minutes'
            WHERE id = $1`,
          [recoveryOperation.rows[0].id, randomUUID()],
        );
        const contendedRecoveryRetry = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + recoveryOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(contendedRecoveryRetry.statusCode, 409,
          'a live recovery lease must prevent a concurrent Super Admin retry');
        await pool.query(
          `UPDATE app.business_sync_operations
              SET lease_expires_at = now() - interval '1 second'
            WHERE id = $1`,
          [recoveryOperation.rows[0].id],
        );
        const recoveryRetry = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + recoveryOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(recoveryRetry.statusCode, 200,
          'an expired recovery lease must be reclaimable by Super Admin');
        const recoveredCopies = await Promise.all([
          pool.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
          syncTenantDb.query('SELECT name FROM public.businesses WHERE id = $1', [syncBusiness.id]),
        ]);
        assert.equal(recoveredCopies[0].rows[0].name, 'Sync Lifecycle Recovered');
        assert.equal(recoveredCopies[1].rows[0].name, 'Sync Lifecycle Recovered');
        const recoveryStatus = await pool.query(
          'SELECT status, attempts FROM app.business_sync_operations WHERE id = $1',
          [recoveryOperation.rows[0].id],
        );
        assert.equal(recoveryStatus.rows[0].status, 'completed');
        assert.equal(recoveryStatus.rows[0].attempts, 2);

        const recoveryOverview = await app.inject({
          method: 'GET', url: '/api/admin/business-sync-recovery', headers: adminHeaders,
        });
        assert.equal(recoveryOverview.statusCode, 200);
        assert.ok(Array.isArray(recoveryOverview.json().operations));
        assert.ok(Array.isArray(recoveryOverview.json().storage_mappings));
        const syncBusinessMapping = recoveryOverview.json().storage_mappings.find(
          (mapping: { tenant_id: string }) => mapping.tenant_id === syncBusiness!.id,
        );
        assert.equal(syncBusinessMapping?.mapping_status, 'mapped');
        assert.equal(syncBusinessMapping?.storage_mode, 'dedicated');
        assert.equal(syncBusinessMapping?.server_id, 'primary');
        assert.ok(syncBusinessMapping?.target_id);
        assert.equal(syncBusinessMapping?.mapping_source, 'normalized');

        const strandedOperation = await pool.query(
          `INSERT INTO app.business_sync_operations
             (tenant_id, operation_type, resource_key, desired_state, status, requested_by)
           VALUES ($1, 'business_profile', 'business.profile',
             '{"name":"Manual Business Recovery","phone":null,"whatsapp_number":null,"email":null,"about_text":null,"config":{}}'::jsonb,
             'needs_attention', 'integration-test')
           RETURNING id`,
          [manualBusinessId],
        );
        const failedRecoveryRetry = await app.inject({
          method: 'POST',
          url: '/api/admin/business-sync-recovery/' + strandedOperation.rows[0].id + '/retry',
          headers: adminHeaders,
        });
        assert.equal(failedRecoveryRetry.statusCode, 503,
          'recovery must retain an operation when its tenant mapping is missing');
        const visibleRecovery = await app.inject({
          method: 'GET', url: '/api/admin/business-sync-recovery', headers: adminHeaders,
        });
        assert.equal(visibleRecovery.statusCode, 200);
        const strandedVisible = visibleRecovery.json().operations.find(
          (operation: { id: string }) => operation.id === strandedOperation.rows[0].id,
        );
        assert.equal(strandedVisible?.status, 'needs_attention');
        assert.ok(visibleRecovery.json().storage_mappings.some(
          (mapping: { tenant_id: string; mapping_status: string }) =>
            mapping.tenant_id === manualBusinessId && mapping.mapping_status === 'missing_mapping',
        ), 'Super Admin recovery view must expose businesses without a tenant database mapping');
        await pool.query('DELETE FROM app.business_sync_operations WHERE id = $1', [strandedOperation.rows[0].id]);
      } finally {
        await pool.query('DROP TRIGGER IF EXISTS integration_fail_profile_mirror ON public.businesses').catch(() => {});
        await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_profile_mirror()').catch(() => {});
        if (syncTenantDb) {
          await syncTenantDb.query('DROP TRIGGER IF EXISTS integration_fail_status_mirror ON public.businesses').catch(() => {});
          await syncTenantDb.query('DROP FUNCTION IF EXISTS public.integration_fail_status_mirror()').catch(() => {});
          await syncTenantDb.query('DROP TRIGGER IF EXISTS integration_fail_domain_mirror ON public.business_domains').catch(() => {});
          await syncTenantDb.query('DROP FUNCTION IF EXISTS public.integration_fail_domain_mirror()').catch(() => {});
          await syncTenantDb.query('DROP TRIGGER IF EXISTS integration_fail_domain_delete ON public.business_domains').catch(() => {});
          await syncTenantDb.query('DROP FUNCTION IF EXISTS public.integration_fail_domain_delete()').catch(() => {});
          await syncTenantDb.end().catch(() => {});
        }
        if (syncBusiness) {
          await pool.query('DELETE FROM app.business_sync_operations WHERE tenant_id = $1', [syncBusiness.id]).catch(() => {});
          await pool.query('DROP DATABASE IF EXISTS "' + syncBusiness.database.replace(/"/g, '""') + '" WITH (FORCE)').catch(() => {});
          await pool.query('DELETE FROM public.businesses WHERE id = $1', [syncBusiness.id]).catch(() => {});
        }
      }

      const legacyManagementToken = randomBytes(32).toString('base64url');
      const legacyManagementHash = createHash('sha256').update(legacyManagementToken, 'utf8').digest();
      await pool.query(
        "INSERT INTO public.access_tokens (tenant_id, token_hash, label) VALUES ($1, $2, 'initial seller link')",
        [manualBusinessId, legacyManagementHash],
      );
      manualDatabase = `biz_${manualBusinessId.replace(/-/g, '').slice(0, 24)}`;
      await pool.query(`CREATE DATABASE "${manualDatabase}"`);
      await pool.query(`GRANT CONNECT ON DATABASE "${manualDatabase}" TO app_runtime, app_superadmin`);

      const tenantAdmin = new pgModule.default.Client({ connectionString: databaseUrl.replace(/\/[^/]*$/, `/${manualDatabase}`) });
      try {
        await tenantAdmin.connect();
        const { readFileSync } = await import('node:fs');
        await tenantAdmin.query(readFileSync('migrations/tenant-schema.sql', 'utf8'));
        const { applyTenantMigrations } = await import('../src/tenantMigrations');
        await applyTenantMigrations(tenantAdmin);
        const manualBusinessRow = (await pool.query(
          'SELECT id, slug, name, status, whatsapp_number, phone, email, about_text, locale, timezone, config FROM public.businesses WHERE id = $1',
          [manualBusinessId],
        )).rows[0];
        await tenantAdmin.query(
          `INSERT INTO public.businesses
             (id, slug, name, status, whatsapp_number, phone, email, about_text, locale, timezone, config)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
          [manualBusinessRow.id, manualBusinessRow.slug, manualBusinessRow.name, manualBusinessRow.status,
           manualBusinessRow.whatsapp_number, manualBusinessRow.phone, manualBusinessRow.email,
           manualBusinessRow.about_text, manualBusinessRow.locale, manualBusinessRow.timezone,
           JSON.stringify(manualBusinessRow.config)],
        );
        await tenantAdmin.query(
          'INSERT INTO public.push_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING',
          [manualBusinessId],
        );
      } finally {
        await tenantAdmin.end().catch(() => {});
      }
      await pool.query(
        'INSERT INTO app.tenant_databases (tenant_id, database_name) VALUES ($1, $2)',
        [manualBusinessId, manualDatabase],
      );

      // Exercise the Super Admin provisioning path as well: it must produce the
      // same contact defaults and initialize Push settings in the fresh tenant.
      const adminProvisionSlug = `admin-integration-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      let adminProvisioned: { id: string; database: string; slug: string } | undefined;
      try {
        const adminCreate = await app.inject({
          method: 'POST',
          url: '/api/admin/businesses',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { name: 'Admin Provisioning Integration Business', slug: adminProvisionSlug },
        });
        assert.equal(adminCreate.statusCode, 201, adminCreate.body);
        adminProvisioned = adminCreate.json() as { id: string; database: string; slug: string };
        const adminTenantUrl = new URL(databaseUrl);
        adminTenantUrl.pathname = `/${adminProvisioned.database}`;
        const adminTenant = new pgModule.default.Client({ connectionString: adminTenantUrl.toString() });
        await adminTenant.connect();
        try {
          const settings = await adminTenant.query(
            'SELECT seller_enabled, customer_enabled FROM public.push_settings WHERE tenant_id = $1',
            [adminProvisioned.id],
          );
          assert.equal(settings.rowCount, 1, 'Super Admin provisioning must initialize Push settings');
          assert.equal(settings.rows[0].seller_enabled, true);
          assert.equal(settings.rows[0].customer_enabled, true);
          const tenantBusiness = await adminTenant.query(
            'SELECT config FROM public.businesses WHERE id = $1',
            [adminProvisioned.id],
          );
          assert.equal(tenantBusiness.rows[0].config.contact_options.products.crm_enabled, true);
          assert.equal(tenantBusiness.rows[0].config.contact_options.services.calendar_enabled, true);

          const startAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
          const endAt = new Date(startAt.getTime() + 30 * 60 * 1000);
          const appointment = await adminTenant.query(
            `INSERT INTO public.appointments
               (tenant_id, service_name, customer_phone, start_at, end_at, source, status)
             VALUES ($1, 'Cross-tenant Push service', '+972501234567', $2, $3, 'website', 'reserved')
             RETURNING id`,
            [adminProvisioned.id, startAt, endAt],
          );
          const targetId = appointment.rows[0].id as string;
          const capabilityId = randomUUID();
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          const token = derivePushCapabilityToken(
            adminProvisioned.id, 'appointment', targetId, capabilityId, expiresAt, process.env.PUSH_CAPABILITY_HMAC_KEY!,
          );
          await adminTenant.query(
            `INSERT INTO public.push_target_link_capabilities
               (id, tenant_id, target_type, target_id, token_hash, expires_at)
             VALUES ($1, $2, 'appointment', $3, $4, $5)`,
            [capabilityId, adminProvisioned.id, targetId, hashPushCapability(token), expiresAt],
          );
          const crossTenantConsent = await app.inject({
            method: 'POST',
            url: `/api/biz/${adminProvisioned.slug}/push/consent`,
            payload: { token, explicit_consent: false, subscription: customerSubscription },
          });
          assert.equal(crossTenantConsent.statusCode, 403,
            'a browser consent granted in another tenant must not be reused automatically');
          const isolatedConsent = await adminTenant.query(
            'SELECT count(*)::int AS n FROM public.push_device_consents WHERE tenant_id = $1',
            [adminProvisioned.id],
          );
          assert.equal(isolatedConsent.rows[0].n, 0, 'device consent must remain tenant-scoped');
        } finally {
          await adminTenant.end();
        }
      } finally {
        if (adminProvisioned) {
          await pool.query(`DROP DATABASE IF EXISTS "${adminProvisioned.database}" WITH (FORCE)`).catch(() => {});
          await pool.query('DELETE FROM public.businesses WHERE id = $1', [adminProvisioned.id]).catch(() => {});
        }
      }

      const legacyLinkBeforeAssociation = await app.inject({
        method: 'GET', url: `/api/admin/businesses/${manualBusinessId}/management-link`, headers: adminHeaders,
      });
      assert.equal(legacyLinkBeforeAssociation.statusCode, 200);
      assert.equal(legacyLinkBeforeAssociation.json().available, false);
      assert.equal(legacyLinkBeforeAssociation.json().requires_association, true);
      const legacyManagementUrl = `http://localhost:3000/manage/${legacyManagementToken}`;
      const associateLegacyLink = await app.inject({
        method: 'POST',
        url: `/api/admin/businesses/${manualBusinessId}/management-link/associate`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { management_url: legacyManagementUrl },
      });
      assert.equal(associateLegacyLink.statusCode, 200);
      const legacyLinkAfterAssociation = await app.inject({
        method: 'GET', url: `/api/admin/businesses/${manualBusinessId}/management-link`, headers: adminHeaders,
      });
      assert.equal(legacyLinkAfterAssociation.statusCode, 200);
      assert.equal(legacyLinkAfterAssociation.json().available, true);
      assert.equal(legacyLinkAfterAssociation.json().management_url, legacyManagementUrl,
        'associating a legacy link must preserve its exact URL');

      const ownerlessAuthorization = await pool.query(
        'SELECT app.authorize_tenant_management($1, NULL) AS tenant_id',
        [legacyManagementHash],
      );
      assert.equal(ownerlessAuthorization.rows[0].tenant_id, manualBusinessId,
        'ownerless businesses must continue to accept their fixed bearer link');
      const visibleBusinesses = await app.inject({ method: 'GET', url: '/api/admin/businesses', headers: adminHeaders });
      assert.equal(visibleBusinesses.statusCode, 200);
      const visibleManual = visibleBusinesses.json().businesses.find((business: { id: string }) => business.id === manualBusinessId);
      assert.ok(visibleManual, 'ownerless manually created businesses must appear in Super Admin');
      assert.equal(visibleManual.owner_email, claimEmail);
      const unclaimedOwnerMapping = await pool.query(
        'SELECT 1 FROM public.platform_business_owners WHERE tenant_id = $1',
        [manualBusinessId],
      );
      assert.equal(unclaimedOwnerMapping.rowCount, 0, 'business contact email must not imply an account owner');
      const claimResponse = await app.inject({
        method: 'POST',
        url: '/api/auth/claim-business',
        headers: { cookie: claimSessionCookie },
        payload: { token: legacyManagementToken },
      });
      assert.equal(claimResponse.statusCode, 200);
      assert.equal(claimResponse.json().claimed, true);
      const claimedAdminBusinessAccountAccess = await app.inject({
        method: 'GET', url: '/api/auth/account-access', headers: { cookie: claimSessionCookie },
      });
      assert.equal(claimedAdminBusinessAccountAccess.statusCode, 403,
        'claiming an admin-created business must not grant access to the personal account area');
      const claimedOwner = await pool.query(
        'SELECT user_id FROM public.platform_business_owners WHERE tenant_id = $1',
        [manualBusinessId],
      );
      assert.equal(claimedOwner.rowCount, 1);

      // Admin messages use one resolved recipient language for both in-app and email.
      const ownerRecipientCheck = await pool.query(
        `SELECT u.id, u.role, u.disabled_at, u.preferred_language, u.email, bo.tenant_id
           FROM public.platform_users u
           JOIN public.platform_business_owners bo ON bo.user_id = u.id
          WHERE bo.tenant_id = $1`,
        [manualBusinessId],
      );
      assert.equal(ownerRecipientCheck.rowCount, 1, JSON.stringify(ownerRecipientCheck.rows));
      assert.equal(ownerRecipientCheck.rows[0].role, 'owner');
      assert.equal(ownerRecipientCheck.rows[0].disabled_at, null);
      assert.equal(ownerRecipientCheck.rows[0].preferred_language, 'ru');
      const localizedAdminMessage = await app.inject({
        method: 'POST',
        url: '/api/admin/messages',
        headers: { cookie: superAdminCookie },
        payload: {
          requestKey: randomUUID(),
          title: 'הודעת מקור',
          body: 'תוכן מקור',
          sourceLanguage: 'he',
          translations: {
            he: { title: 'כותרת בעברית', body: 'תוכן בעברית' },
            en: { title: 'English title', body: 'English body' },
            ru: { title: 'Заголовок на русском', body: 'Текст на русском' },
          },
          channel: 'both',
          category: 'service',
          audience: { type: 'selected', businessIds: [manualBusinessId] },
        },
      });
      assert.equal(localizedAdminMessage.statusCode, 201, JSON.stringify(localizedAdminMessage.json()));
      const localizedRecipient = await pool.query(
        'SELECT language, localized_title, localized_body, email_status FROM public.platform_message_recipients WHERE message_id = $1',
        [localizedAdminMessage.json().id],
      );
      assert.equal(localizedRecipient.rowCount, 1);
      assert.equal(localizedRecipient.rows[0].language, 'ru');
      assert.equal(localizedRecipient.rows[0].localized_title, 'Заголовок на русском');
      assert.equal(localizedRecipient.rows[0].localized_body, 'Текст на русском');
      assert.equal(localizedRecipient.rows[0].email_status, 'accepted');
      const localizedEmail = sentEmails.at(-1)!;
      assert.equal(localizedEmail.subject, 'Заголовок на русском');
      assert.match(localizedEmail.htmlContent, /lang="ru" dir="ltr"/);
      assert.match(localizedEmail.htmlContent, /Текст на русском/);

      const ownerNotifications = await app.inject({ method: 'GET', url: '/api/auth/notifications', headers: { cookie: claimSessionCookie } });
      assert.equal(ownerNotifications.statusCode, 200);
      assert.equal(ownerNotifications.json().notifications[0].title, 'Заголовок на русском');
      assert.equal(ownerNotifications.json().notifications[0].body, 'Текст на русском');
      assert.equal(ownerNotifications.json().notifications[0].language, 'ru');
      const claimSessionToken = decodeURIComponent(claimSessionCookie.split('=')[1]);
      const claimSessionHash = createHash('sha256').update(claimSessionToken, 'utf8').digest();
      const authorizedAfterClaim = await pool.query(
        'SELECT app.authorize_tenant_management($1, $2) AS tenant_id',
        [legacyManagementHash, claimSessionHash],
      );
      assert.equal(authorizedAfterClaim.rows[0].tenant_id, manualBusinessId);
      const bearerOnlyAfterClaim = await pool.query(
        'SELECT app.authorize_tenant_management($1, NULL) AS tenant_id',
        [legacyManagementHash],
      );
      assert.equal(bearerOnlyAfterClaim.rows[0].tenant_id, null,
        'claiming a business must stop bearer-only access without changing the link');

      const customDomain = `${manualSlug}.example.test`;
      await pool.query(
        'INSERT INTO public.business_domains (tenant_id, domain, is_verified, is_primary) VALUES ($1, $2, true, true)',
        [manualBusinessId, customDomain],
      );
      const registryResourcesBefore = await pool.query(
        'SELECT ' +
        '(SELECT count(*)::int FROM app.tenant_databases WHERE tenant_id = $1) AS tenant_mapping, ' +
        '(SELECT count(*)::int FROM public.access_tokens WHERE tenant_id = $1) AS access_tokens, ' +
        '(SELECT count(*)::int FROM public.business_domains WHERE tenant_id = $1) AS domains, ' +
        '(SELECT count(*)::int FROM public.platform_business_owners WHERE tenant_id = $1) AS owners, ' +
        '(SELECT count(*)::int FROM public.platform_channel_entitlements WHERE tenant_id = $1) AS entitlements',
        [manualBusinessId],
      );
      assert.equal(registryResourcesBefore.rows[0].tenant_mapping, 1);
      assert.ok(registryResourcesBefore.rows[0].access_tokens > 0);
      assert.equal(registryResourcesBefore.rows[0].domains, 1);
      assert.equal(registryResourcesBefore.rows[0].owners, 1);
      assert.ok(registryResourcesBefore.rows[0].entitlements > 0);

      const { encryptGoogleToken } = await import('../src/googleCalendarService');
      const deletionMediaAssetId = randomUUID();
      const deletionMediaStorageKey = `${manualBusinessId}/${deletionMediaAssetId}.jpg`;
      const googleTenant = new pgModule.default.Client({
        connectionString: databaseUrl.replace(/\/[^/]*$/, `/${manualDatabase}`),
      });
      await googleTenant.connect();
      try {
        await googleTenant.query(
          `INSERT INTO public.google_calendar_connections
             (tenant_id, google_email, access_token_encrypted, refresh_token_encrypted,
              access_token_expires_at, calendar_id, connected_at)
           VALUES ($1, 'owner@example.test', $2, $3, now() + interval '1 hour', 'primary', now())`,
          [manualBusinessId, encryptGoogleToken('integration-access-token'), encryptGoogleToken('integration-refresh-token')],
        );
        await googleTenant.query(
          `INSERT INTO public.media_assets
             (tenant_id, storage_key, original_filename, mime_type, size_bytes, width, height)
           VALUES ($1, $2, 'deletion-fixture.jpg', 'image/jpeg', 1024, 24, 24)`,
          [manualBusinessId, deletionMediaStorageKey],
        );
      } finally {
        await googleTenant.end();
      }

      const requestResponse = await app.inject({
        method: 'POST',
        url: `/api/admin/businesses/${manualBusinessId}/deletion-request`,
        headers: adminHeaders,
      });
      assert.equal(requestResponse.statusCode, 201);
      const deletionRequestId = requestResponse.json().request.id as string;

      const approval = await app.inject({
        method: 'PATCH',
        url: `/api/admin/deletion-requests/${deletionRequestId}/review`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { decision: 'approve', note: 'integration test' },
      });
      assert.equal(approval.statusCode, 200);

      const approvedDeletionHistory = await app.inject({
        method: 'GET',
        url: '/api/admin/deletion-requests',
        headers: adminHeaders,
      });
      assert.equal(approvedDeletionHistory.statusCode, 200);
      const approvedDeletionEntry = approvedDeletionHistory.json().requests.find(
        (entry: any) => entry.id === deletionRequestId,
      );
      assert.equal(approvedDeletionEntry?.status, 'approved');
      assert.equal(approvedDeletionEntry?.storage_mode, 'dedicated');
      assert.equal(approvedDeletionEntry?.storage_server_id, 'primary');
      assert.equal(approvedDeletionEntry?.storage_database_name, manualDatabase,
        'Super Admin deletion view must identify the actual Dedicated database before execution');

      const deletionLockClient = new pgModule.default.Client({ connectionString: databaseUrl });
      await deletionLockClient.connect();
      try {
        await deletionLockClient.query(
          'SELECT pg_advisory_lock(hashtextextended($1::text, 93003))',
          [deletionRequestId],
        );
        const concurrentDeletion = await app.inject({
          remoteAddress: '127.0.0.2',
          method: 'POST',
          url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { backupVerified: true, backupReference: 'railway-backup-integration-lock' },
        });
        assert.equal(concurrentDeletion.statusCode, 409, 'only one execution may own a deletion request at a time');
      } finally {
        await deletionLockClient.query(
          'SELECT pg_advisory_unlock(hashtextextended($1::text, 93003))',
          [deletionRequestId],
        );
        await deletionLockClient.end();
      }

      const blockedDeletion = await app.inject({
          remoteAddress: '127.0.0.3',
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers: adminHeaders,
      });
      assert.equal(blockedDeletion.statusCode, 400, 'deletion must require explicit verified-backup evidence');
      const databaseBeforeBackup = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [manualDatabase]);
      assert.equal(databaseBeforeBackup.rowCount, 1);

      // Deletion must not cascade away an unresolved provider run or strand
      // supplier inventory. The append-only inventory history must survive.
      const deletionInventoryMovementKey = 'deletion-history-' + randomUUID();
      await pool.query(
        `INSERT INTO public.platform_communication_provider_inventory_events
           (account_id, tenant_id, event_type, idempotency_key, units,
            available_delta, purchased_delta, reason)
         VALUES ($1, $2, 'opening_balance', $3, 1, 1, 1, 'Deletion retention integration test')`,
        [inventoryAccountId, manualBusinessId, deletionInventoryMovementKey],
      );
      const unresolvedCommunicationId = randomUUID();
      await pool.query(
        `INSERT INTO public.platform_communication_dispatch_queue
           (tenant_id, communication_id, channel, event_type, status, provider_status,
            provider_account_id, provider_inventory_reserved_units, provider_inventory_reservation_key,
            provider_run_id, provider_reconcile_after_at)
         VALUES ($1, $2, 'sms', 'appointment_confirmation', 'completed', 'unknown',
                 $3, 0, $4, 'deletion-test-run', now())`,
        [manualBusinessId, unresolvedCommunicationId, inventoryAccountId,
          'deletion-test-reservation-' + unresolvedCommunicationId],
      );

      const { encryptCustomerPii: encryptDeletionCustomerPii } = await import('../src/customerPiiCrypto');
      const reservedOutboxCommunicationId = randomUUID();
      const reservationTenant = new pgModule.default.Client({
        connectionString: databaseUrl.replace(/\/[^/]*$/, `/${manualDatabase}`),
      });
      await reservationTenant.connect();
      try {
        await reservationTenant.query("SELECT set_config('app.current_tenant', $1, false)", [manualBusinessId]);
        await reservationTenant.query(
          `INSERT INTO public.communication_outbox
             (id, tenant_id, channel, event_type, language, recipient_phone_encrypted, message_text,
              encoding, billable_units, fits_single_unit, status, idempotency_key, quota_units,
              provider_quota_units_reserved, provider_quota_units_reserved_total,
              provider_units_reserved, provider_units_reserved_total)
           VALUES ($1, app.current_tenant_id(), 'sms', 'appointment_confirmation', 'he', $2, $3,
                   'UCS-2', 1, true, 'cancelled', $4, 1, 1, 1, 0, 0)`,
          [
            reservedOutboxCommunicationId,
            encryptDeletionCustomerPii(manualBusinessId, 'communication_outbox', 'recipient_phone', '+972501234567'),
            encryptDeletionCustomerPii(manualBusinessId, 'communication_outbox', 'message_text', 'Deletion reservation integration row'),
            'deletion-outbox-reservation-' + reservedOutboxCommunicationId,
          ],
        );
      } finally {
        await reservationTenant.end();
      }

      const orphanInventoryCommunicationId = randomUUID();
      await pool.query(
        "INSERT INTO public.platform_communication_provider_inventory_events " +
          "(account_id, tenant_id, communication_id, event_type, idempotency_key, units, available_delta, reserved_delta, reason) " +
          "VALUES ($1, $2, $3, 'reserve', $4, 1, -1, 1, 'integration_orphan_reservation')",
        [inventoryAccountId, manualBusinessId, orphanInventoryCommunicationId,
          'orphan-reservation-' + orphanInventoryCommunicationId],
      );
      const outboxOnlySearch = await app.inject({
        method: 'GET',
        url: `/api/admin/communication-queue?tenant_id=${manualBusinessId}`,
        headers: adminHeaders,
      });
      assert.equal(outboxOnlySearch.statusCode, 200, outboxOnlySearch.body);
      assert.ok(outboxOnlySearch.json().outbox_only_rows.some(
        (row: { communication_id: string; source: string }) =>
          row.communication_id === reservedOutboxCommunicationId && row.source === 'tenant_outbox',
      ), 'admin search by business must expose Outbox rows that have no central queue row: ' +
        JSON.stringify(outboxOnlySearch.json()));
      const outboxOnlyDetail = await app.inject({
        method: 'GET',
        url: `/api/admin/communication-queue/${manualBusinessId}/${reservedOutboxCommunicationId}`,
        headers: adminHeaders,
      });
      assert.equal(outboxOnlyDetail.statusCode, 200, outboxOnlyDetail.body);
      assert.equal(outboxOnlyDetail.json().central.status, 'central_queue_missing');
      assert.equal(outboxOnlyDetail.json().outbox.idempotency_key,
        'deletion-outbox-reservation-' + reservedOutboxCommunicationId);
      const orphanInventorySearch = await app.inject({
        method: 'GET',
        url: '/api/admin/communication-queue?tenant_id=' + manualBusinessId,
        headers: adminHeaders,
      });
      assert.ok(orphanInventorySearch.json().orphan_inventory_rows.some(
        (row: { communication_id: string; source: string; provider_inventory_reserved_units: number }) =>
          row.communication_id === orphanInventoryCommunicationId &&
          row.source === 'orphan_inventory' && Number(row.provider_inventory_reserved_units) === 1,
      ), 'admin must expose open inventory reservations without a queue row');
      const orphanInventoryDetail = await app.inject({
        method: 'GET',
        url: '/api/admin/communication-queue/' + manualBusinessId + '/' + orphanInventoryCommunicationId,
        headers: adminHeaders,
      });
      assert.equal(orphanInventoryDetail.statusCode, 200, orphanInventoryDetail.body);
      assert.equal(orphanInventoryDetail.json().central.status, 'manual_review');
      assert.equal(orphanInventoryDetail.json().central.provider_inventory_reserved_units, 1);
      assert.equal(orphanInventoryDetail.json().outbox, null);

      const originalFetch = globalThis.fetch;
      let revokedGoogleToken: string | null = null;
      let googleRevocationCount = 0;
      let manifestWasPersistedBeforeGoogleRevoke = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === 'https://oauth2.googleapis.com/revoke') {
          googleRevocationCount++;
          revokedGoogleToken = new URLSearchParams(String(init?.body ?? '')).get('token');
          const deletionState = await pool.query(
            'SELECT storage_operation_id FROM public.business_deletion_requests WHERE id = $1',
            [deletionRequestId],
          );
          const operationState = deletionState.rows[0]?.storage_operation_id
            ? await pool.query(
                'SELECT target_snapshot FROM app.storage_operations WHERE operation_id = $1',
                [deletionState.rows[0].storage_operation_id],
              )
            : null;
          manifestWasPersistedBeforeGoogleRevoke = Array.isArray(
            operationState?.rows[0]?.target_snapshot?.media_manifest,
          );
          // Google treats a repeated revoke of an already-revoked token as HTTP 400;
          // the deletion saga deliberately accepts that idempotent retry response.
          return new Response(null, { status: googleRevocationCount === 1 ? 200 : 400 });
        }
        return originalFetch(input, init);
      }) as typeof fetch;
      let blockedByCommunication: Awaited<ReturnType<typeof app.inject>>;
      let executedDeletion: Awaited<ReturnType<typeof app.inject>>;
      try {
        blockedByCommunication = await app.inject({
          remoteAddress: '127.0.0.4',
          method: 'POST',
          url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { backupVerified: true, backupReference: 'railway-backup-integration-pending' },
        });
        assert.equal(blockedByCommunication.statusCode, 409,
          'business deletion must wait while a provider outcome is unresolved');
        assert.equal(blockedByCommunication.json().error, 'business_communication_unsettled');
        const databaseWhileUnsettled = await pool.query(
          'SELECT 1 FROM pg_database WHERE datname = $1', [manualDatabase],
        );
        assert.equal(databaseWhileUnsettled.rowCount, 1,
          'unresolved provider communication must prevent dropping the tenant database');
        const retainedQueueRow = await pool.query(
          'SELECT 1 FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2',
          [manualBusinessId, unresolvedCommunicationId],
        );
        assert.equal(retainedQueueRow.rowCount, 1,
          'unresolved provider reconciliation must remain available until it is resolved');
        await pool.query(
          'DELETE FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2',
          [manualBusinessId, unresolvedCommunicationId],
        );
        const reservationCleanupTenant = new pgModule.default.Client({
          connectionString: databaseUrl.replace(/\/[^/]*$/, `/${manualDatabase}`),
        });
        await reservationCleanupTenant.connect();
        try {
          await reservationCleanupTenant.query("SELECT set_config('app.current_tenant', $1, false)", [manualBusinessId]);
          await reservationCleanupTenant.query(
            `UPDATE public.communication_outbox
                SET status = 'cancelled', provider_quota_units_reserved = 0, provider_units_reserved = 0,
                    last_error_code = 'superseded_by_newer_appointment_event', updated_at = now()
              WHERE idempotency_key = $1`,
            ['deletion-outbox-reservation-' + reservedOutboxCommunicationId],
          );
        } finally {
          await reservationCleanupTenant.end();
        }
        const blockedByOrphanLedger = await app.inject({
          remoteAddress: '127.0.0.5',
          method: 'POST',
          // Use a fresh test client IP so the global per-IP limiter does not mask
          // the deletion preflight behavior this assertion is intended to verify.
          url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { backupVerified: true, backupReference: 'railway-backup-orphan-ledger' },
        });
        assert.equal(blockedByOrphanLedger.statusCode, 409,
          'business deletion must wait for an orphaned inventory ledger reservation even without a queue row');
        assert.equal(blockedByOrphanLedger.json().error, 'business_communication_unsettled');

        await pool.query(
          `INSERT INTO public.platform_communication_provider_inventory_events
             (account_id, tenant_id, communication_id, event_type, idempotency_key,
              units, available_delta, reserved_delta, reason)
           VALUES ($1, $2, $3, 'release', $4, 1, 1, -1, 'integration_orphan_reservation_released')`,
          [inventoryAccountId, manualBusinessId, orphanInventoryCommunicationId,
            'orphan-reservation-release-' + orphanInventoryCommunicationId],
        );
        const reservationRestoreTenant = new pgModule.default.Client({
          connectionString: databaseUrl.replace(/\/[^/]*$/, `/${manualDatabase}`),
        });
        await reservationRestoreTenant.connect();
        try {
          await reservationRestoreTenant.query("SELECT set_config('app.current_tenant', $1, false)", [manualBusinessId]);
          await reservationRestoreTenant.query(
            `UPDATE public.communication_outbox
                SET status = 'cancelled', provider_quota_units_reserved = 1,
                    provider_units_reserved = 0, last_error_code = NULL, updated_at = now()
              WHERE idempotency_key = $1`,
            ['deletion-outbox-reservation-' + reservedOutboxCommunicationId],
          );
        } finally {
          await reservationRestoreTenant.end();
        }
        const blockedByTenantReservation = await app.inject({
          remoteAddress: '127.0.0.6',
          method: 'POST',
          url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { backupVerified: true, backupReference: 'railway-backup-outbox-reservation' },
        });
        assert.equal(blockedByTenantReservation.statusCode, 409,
          'business deletion must also wait for tenant Outbox BTime quota reservations');
        assert.equal(blockedByTenantReservation.json().error, 'business_communication_unsettled');
        const databaseWhileTenantReserved = await pool.query(
          'SELECT 1 FROM pg_database WHERE datname = $1', [manualDatabase],
        );
        assert.equal(databaseWhileTenantReserved.rowCount, 1,
          'tenant Outbox reservations must prevent dropping the business database');
        const reservationFinalTenant = new pgModule.default.Client({
          connectionString: databaseUrl.replace(/\/[^/]*$/, `/${manualDatabase}`),
        });
        await reservationFinalTenant.connect();
        try {
          await reservationFinalTenant.query("SELECT set_config('app.current_tenant', $1, false)", [manualBusinessId]);
          await reservationFinalTenant.query(
            `UPDATE public.communication_outbox
                SET status = 'cancelled', provider_quota_units_reserved = 0, provider_units_reserved = 0,
                    last_error_code = 'superseded_by_newer_appointment_event', updated_at = now()
              WHERE idempotency_key = $1`,
            ['deletion-outbox-reservation-' + reservedOutboxCommunicationId],
          );
        } finally {
          await reservationFinalTenant.end();
        }
        const removedStorageBatches: string[][] = [];
        const mockRemovedStorageObjects = new Set<string>();
        storage.remove = async (keys: string[]) => {
          removedStorageBatches.push([...keys]);
          if (removedStorageBatches.length === 1) {
            // Simulate S3 partial success: the first object is already gone when
            // the batch reports failure. The retry must safely include it again.
            if (keys[0]) mockRemovedStorageObjects.add(keys[0]);
            throw new Error('integration_storage_partial_failure_after_one_object');
          }
          for (const key of keys) mockRemovedStorageObjects.add(key);
        };
        const partialMediaDeletion = await app.inject({
          remoteAddress: '127.0.0.7',
          method: 'POST',
          url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { backupVerified: true, backupReference: 'railway-backup-integration-001' },
        });
        assert.equal(partialMediaDeletion.statusCode, 500,
          'a partial external media deletion failure must leave the request recoverable');
        assert.equal(removedStorageBatches.length, 1);
        const failedMediaOperation = await pool.query(
          `SELECT so.status, so.target_snapshot
             FROM app.storage_operations so
             JOIN public.business_deletion_requests dr ON dr.storage_operation_id = so.operation_id
            WHERE dr.id = $1`,
          [deletionRequestId],
        );
        assert.equal(failedMediaOperation.rows[0]?.status, 'failed');
        const frozenBeforeRetry = failedMediaOperation.rows[0]?.target_snapshot?.media_manifest;
        assert.deepEqual(
          [...(frozenBeforeRetry ?? [])].sort(),
          [deletionMediaStorageKey, deletionMediaStorageKey.replace(/\\.jpg$/, '.og.jpg')].sort(),
          'the immutable manifest must include the original media object and generated OG variant',
        );

        executedDeletion = await app.inject({
          remoteAddress: '127.0.0.8',
          method: 'POST',
          url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          payload: { backupVerified: true, backupReference: 'railway-backup-integration-retry-001' },
        });
        assert.equal(removedStorageBatches.length, 2,
          'retry must reattempt the frozen manifest after partial external deletion');
        assert.deepEqual(removedStorageBatches[1], removedStorageBatches[0],
          'retry must reuse the exact immutable object list, including objects partially removed before failure');
        assert.ok(mockRemovedStorageObjects.has(deletionMediaStorageKey));
        assert.ok(mockRemovedStorageObjects.has(deletionMediaStorageKey.replace(/\\.jpg$/, '.og.jpg')));
      } finally {
        globalThis.fetch = originalFetch;
      }
      assert.equal(executedDeletion.statusCode, 200);
      assert.equal(revokedGoogleToken, 'integration-refresh-token',
        'business deletion must revoke its Google OAuth refresh token before dropping the tenant database');
      assert.equal(googleRevocationCount, 2,
        'a retry after media cleanup failure must tolerate Google reporting that the token was already revoked');
      assert.equal(manifestWasPersistedBeforeGoogleRevoke, true,
        'the immutable operation snapshot and media manifest must be persisted before Google OAuth revocation');
      const deletionAudit = await pool.query(
        `SELECT status, tenant_id, database_name, backup_reference, backup_verified_at, storage_operation_id
           FROM public.business_deletion_requests WHERE id = $1`,
        [deletionRequestId],
      );
      assert.equal(deletionAudit.rows[0].status, 'completed');
      assert.equal(deletionAudit.rows[0].tenant_id, null);
      assert.equal(deletionAudit.rows[0].database_name, manualDatabase);
      assert.equal(deletionAudit.rows[0].backup_reference, 'railway-backup-integration-001');
      assert.ok(deletionAudit.rows[0].backup_verified_at);
      assert.ok(deletionAudit.rows[0].storage_operation_id,
        'completed deletion must retain its immutable storage operation reference');

      const completedDeletionHistory = await app.inject({
        method: 'GET',
        url: '/api/admin/deletion-requests',
        headers: adminHeaders,
      });
      assert.equal(completedDeletionHistory.statusCode, 200);
      const completedDeletionEntry = completedDeletionHistory.json().requests.find(
        (entry: any) => entry.id === deletionRequestId,
      );
      assert.equal(completedDeletionEntry?.status, 'completed',
        'Super Admin history must retain completed requests after tenant_id is cleared');
      assert.equal(completedDeletionEntry?.tenant_id, null);
      assert.equal(completedDeletionEntry?.storage_mode, 'dedicated');
      assert.equal(completedDeletionEntry?.storage_server_id, 'primary');
      assert.equal(completedDeletionEntry?.storage_database_name, manualDatabase);
      assert.equal(completedDeletionEntry?.storage_operation_id, deletionAudit.rows[0].storage_operation_id);
      assert.equal(completedDeletionEntry?.storage_operation_status, 'succeeded');
      assert.ok(completedDeletionEntry?.backup_verified_at);
      assert.equal(completedDeletionEntry?.backup_reference, 'railway-backup-integration-001');

      const deletionOperation = await pool.query(
        'SELECT target_snapshot FROM app.storage_operations WHERE operation_id = $1',
        [deletionAudit.rows[0].storage_operation_id],
      );
      const frozenMediaManifest = deletionOperation.rows[0]?.target_snapshot?.media_manifest;
      assert.ok(Array.isArray(frozenMediaManifest),
        'deletion must freeze a complete media manifest in the immutable target snapshot');
      assert.ok(frozenMediaManifest.every((key: unknown) => typeof key === 'string'),
        'frozen media manifest must contain only string storage keys');
      await assert.rejects(
        pool.query(
          `UPDATE app.storage_operations
              SET target_snapshot = jsonb_set(target_snapshot, '{media_manifest}', '[]'::jsonb, true)
            WHERE operation_id = $1`,
          [deletionAudit.rows[0].storage_operation_id],
        ),
        (error: { message?: string }) => error.message?.includes('storage_operation_identity_is_immutable') === true,
        'the media manifest must be immutable after the deletion operation is created',
      );
      const databaseAfterDeletion = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [manualDatabase]);
      assert.equal(databaseAfterDeletion.rowCount, 0);
      const businessAfterDeletion = await pool.query('SELECT 1 FROM public.businesses WHERE id = $1', [manualBusinessId]);
      assert.equal(businessAfterDeletion.rowCount, 0);
      const deletedBusinessOrphanCommunicationId = randomUUID();
      await pool.query(
        "INSERT INTO public.platform_communication_provider_inventory_events " +
          "(account_id, tenant_id, communication_id, event_type, idempotency_key, units, available_delta, reserved_delta, reason) " +
          "VALUES ($1, $2, $3, 'reserve', $4, 1, -1, 1, 'integration_deleted_business_orphan')",
        [inventoryAccountId, manualBusinessId, deletedBusinessOrphanCommunicationId,
          'deleted-business-orphan-' + deletedBusinessOrphanCommunicationId],
      );
      const deletedBusinessOrphanSearch = await app.inject({
        method: 'GET',
        url: '/api/admin/communication-queue?tenant_id=' + manualBusinessId,
        headers: adminHeaders,
      });
      const deletedBusinessOrphanRow = deletedBusinessOrphanSearch.json().orphan_inventory_rows.find(
        (row: { communication_id: string }) => row.communication_id === deletedBusinessOrphanCommunicationId,
      );
      assert.ok(deletedBusinessOrphanRow, 'admin must retain visibility of open inventory reservations after business deletion');
      assert.equal(deletedBusinessOrphanRow.business_exists, false);
      assert.equal(deletedBusinessOrphanRow.business_name, 'עסק שנמחק');
      const deletedBusinessOrphanDetail = await app.inject({
        method: 'GET',
        url: '/api/admin/communication-queue/' + manualBusinessId + '/' + deletedBusinessOrphanCommunicationId,
        headers: adminHeaders,
      });
      assert.equal(deletedBusinessOrphanDetail.statusCode, 200, deletedBusinessOrphanDetail.body);
      assert.equal(deletedBusinessOrphanDetail.json().central.business_exists, false);
      assert.equal(deletedBusinessOrphanDetail.json().central.provider_inventory_reserved_units, 1);
      await pool.query(
        "INSERT INTO public.platform_communication_provider_inventory_events " +
          "(account_id, tenant_id, communication_id, event_type, idempotency_key, units, available_delta, reserved_delta, reason) " +
          "VALUES ($1, $2, $3, 'release', $4, 1, 1, -1, 'integration_deleted_business_orphan_released')",
        [inventoryAccountId, manualBusinessId, deletedBusinessOrphanCommunicationId,
          'deleted-business-orphan-release-' + deletedBusinessOrphanCommunicationId],
      );
      const retainedInventoryHistory = await pool.query(
        `SELECT 1 FROM public.platform_communication_provider_inventory_events
          WHERE account_id = $1 AND tenant_id = $2 AND idempotency_key = $3`,
        [inventoryAccountId, manualBusinessId, deletionInventoryMovementKey],
      );
      assert.equal(retainedInventoryHistory.rowCount, 1,
        'business deletion must retain append-only platform provider inventory history');
      const retainedOrphanReservationHistory = await pool.query(
        `SELECT event_type, reserved_delta
           FROM public.platform_communication_provider_inventory_events
          WHERE account_id = $1 AND tenant_id = $2 AND communication_id = $3
          ORDER BY created_at, id`,
        [inventoryAccountId, manualBusinessId, orphanInventoryCommunicationId],
      );
      assert.deepEqual(retainedOrphanReservationHistory.rows.map((row: { event_type: string; reserved_delta: number }) =>
        [row.event_type, Number(row.reserved_delta)],
      ), [['reserve', 1], ['release', -1]],
      'deleted businesses must retain the complete reserve/release audit trail');
      const registryResourcesAfter = await pool.query(
        'SELECT ' +
        '(SELECT count(*)::int FROM app.tenant_databases WHERE tenant_id = $1) AS tenant_mapping, ' +
        '(SELECT count(*)::int FROM public.access_tokens WHERE tenant_id = $1) AS access_tokens, ' +
        '(SELECT count(*)::int FROM public.business_domains WHERE tenant_id = $1) AS domains, ' +
        '(SELECT count(*)::int FROM public.platform_business_owners WHERE tenant_id = $1) AS owners, ' +
        '(SELECT count(*)::int FROM public.platform_channel_entitlements WHERE tenant_id = $1) AS entitlements',
        [manualBusinessId],
      );
      assert.deepEqual(registryResourcesAfter.rows[0], {
        tenant_mapping: 0, access_tokens: 0, domains: 0, owners: 0, entitlements: 0,
      });
      const retainedOwner = await pool.query('SELECT 1 FROM public.platform_users WHERE email = $1', [claimEmail]);
      assert.equal(retainedOwner.rowCount, 1, `deleting a business must not delete its owner's platform account`);
      const oldManagementAccess = await pool.query(
        'SELECT app.authorize_tenant_management($1, NULL) AS tenant_id',
        [legacyManagementHash],
      );
      assert.equal(oldManagementAccess.rows[0].tenant_id, null, 'old management links must stop resolving after deletion');
    } finally {
      if (manualDatabase) await pool.query(`DROP DATABASE IF EXISTS "${manualDatabase}" WITH (FORCE)`).catch(() => {});
      if (manualBusinessId) {
        await pool.query('DELETE FROM public.business_deletion_requests WHERE business_slug = $1', [manualSlug]).catch(() => {});
        await pool.query('DELETE FROM public.businesses WHERE id = $1', [manualBusinessId]).catch(() => {});
        await pool.query('DELETE FROM public.platform_users WHERE email = $1', [claimEmail]).catch(() => {});
      }
    }

    // A failed provisioning path can leave a Registry mapping and an existing
    // but only partially initialized Dedicated database. Deletion must clean
    // only that exact target and finalize the Registry state.
    const partialSlug = `partial-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const partialCreated = await pool.query(
      'SELECT app.create_business($1, $2, NULL, $3::jsonb) AS id',
      [partialSlug, 'Partial Tenant Integration Business', JSON.stringify({})],
    );
    const partialBusinessId = partialCreated.rows[0].id as string;
    const partialDatabase = `biz_${partialBusinessId.replace(/-/g, '').slice(0, 24)}`;
    try {
      await pool.query("UPDATE public.businesses SET status = 'suspended' WHERE id = $1", [partialBusinessId]);
      await pool.query(`CREATE DATABASE "${partialDatabase}"`);
      await pool.query(
        'INSERT INTO app.tenant_databases (tenant_id, database_name) VALUES ($1, $2)',
        [partialBusinessId, partialDatabase],
      );
      const partialRequest = await app.inject({
        method: 'POST',
        url: `/api/admin/businesses/${partialBusinessId}/deletion-request`,
        headers: adminHeaders,
      });
      assert.equal(partialRequest.statusCode, 201);
      const partialRequestId = partialRequest.json().request.id as string;
      const partialApproval = await app.inject({
        method: 'PATCH',
        url: `/api/admin/deletion-requests/${partialRequestId}/review`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { decision: 'approve', note: 'partial tenant integration test' },
      });
      assert.equal(partialApproval.statusCode, 200);
      const partialDeletion = await app.inject({
          remoteAddress: '127.0.0.8',
        method: 'POST',
        url: `/api/admin/deletion-requests/${partialRequestId}/execute`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { backupVerified: true, backupReference: 'railway-backup-partial-tenant-001' },
      });
      assert.equal(partialDeletion.statusCode, 200, partialDeletion.body);
      const partialDbAfter = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [partialDatabase]);
      assert.equal(partialDbAfter.rowCount, 0, 'partially initialized tenant database must be dropped');
      const partialBusinessAfter = await pool.query('SELECT 1 FROM public.businesses WHERE id = $1', [partialBusinessId]);
      assert.equal(partialBusinessAfter.rowCount, 0, 'partially initialized business registry row must be removed');
    } finally {
      await pool.query(`DROP DATABASE IF EXISTS "${partialDatabase}" WITH (FORCE)`).catch(() => {});
      await pool.query('DELETE FROM public.business_deletion_requests WHERE business_slug = $1', [partialSlug]).catch(() => {});
      await pool.query('DELETE FROM public.businesses WHERE id = $1', [partialBusinessId]).catch(() => {});
    }

    // A Dedicated database that disappeared after an immutable deletion
    // snapshot exists is a valid interrupted-saga recovery case.
    const droppedAfterSnapshotSlug = `dropped-after-snapshot-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const droppedAfterSnapshotCreated = await pool.query(
      'SELECT app.create_business($1, $2, NULL, $3::jsonb) AS id',
      [droppedAfterSnapshotSlug, 'Dropped After Snapshot Integration Business', JSON.stringify({})],
    );
    const droppedAfterSnapshotId = droppedAfterSnapshotCreated.rows[0].id as string;
    const droppedAfterSnapshotDb = `biz_${droppedAfterSnapshotId.replace(/-/g, '').slice(0, 24)}`;
    try {
      await pool.query(`CREATE DATABASE "${droppedAfterSnapshotDb}"`);
      await pool.query(
        'INSERT INTO app.tenant_databases (tenant_id, database_name) VALUES ($1, $2)',
        [droppedAfterSnapshotId, droppedAfterSnapshotDb],
      );
      const droppedRequest = await app.inject({
        method: 'POST',
        url: `/api/admin/businesses/${droppedAfterSnapshotId}/deletion-request`,
        headers: adminHeaders,
      });
      assert.equal(droppedRequest.statusCode, 201);
      const droppedRequestId = droppedRequest.json().request.id as string;
      const droppedApproval = await app.inject({
        method: 'PATCH',
        url: `/api/admin/deletion-requests/${droppedRequestId}/review`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { decision: 'approve', note: 'interrupted deletion recovery test' },
      });
      assert.equal(droppedApproval.statusCode, 200);
      const frozenTargetSnapshot = {
        environment: process.env.NODE_ENV || 'production',
        target_id: null,
        server_id: 'primary',
        database_name: droppedAfterSnapshotDb,
        storage_mode: 'dedicated',
        schema_version: null,
        media_manifest: [],
      };
      const frozenOperation = await pool.query(
        `INSERT INTO app.storage_operations
           (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
         VALUES ('delete', $1, $2, $3::jsonb, 'failed', 'integration-test')
         RETURNING operation_id`,
        [droppedAfterSnapshotId, `business-delete:${droppedRequestId}`, JSON.stringify(frozenTargetSnapshot)],
      );
      await pool.query(
        'UPDATE public.business_deletion_requests SET storage_operation_id = $2, storage_keys = $3::jsonb WHERE id = $1',
        [droppedRequestId, frozenOperation.rows[0].operation_id, JSON.stringify([])],
      );
      await pool.query(`DROP DATABASE "${droppedAfterSnapshotDb}"`);
      const resumedDeletion = await app.inject({
        remoteAddress: '127.0.0.10',
        method: 'POST',
        url: `/api/admin/deletion-requests/${droppedRequestId}/execute`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { backupVerified: true, backupReference: 'railway-backup-after-snapshot-001' },
      });
      assert.equal(resumedDeletion.statusCode, 200, resumedDeletion.body);
      const resumedOperation = await pool.query(
        'SELECT status, target_snapshot FROM app.storage_operations WHERE operation_id = $1',
        [frozenOperation.rows[0].operation_id],
      );
      assert.equal(resumedOperation.rows[0].status, 'succeeded');
      assert.deepEqual(resumedOperation.rows[0].target_snapshot.media_manifest, [],
        'recovery after database removal must reuse the previously frozen media manifest');
      assert.equal((await pool.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [droppedAfterSnapshotId],
      )).rowCount, 0);
    } finally {
      await pool.query(`DROP DATABASE IF EXISTS "${droppedAfterSnapshotDb}" WITH (FORCE)`).catch(() => {});
      await pool.query('DELETE FROM public.business_deletion_requests WHERE business_slug = $1', [droppedAfterSnapshotSlug]).catch(() => {});
      await pool.query('DELETE FROM app.tenant_databases WHERE tenant_id = $1', [droppedAfterSnapshotId]).catch(() => {});
      await pool.query('DELETE FROM public.businesses WHERE id = $1', [droppedAfterSnapshotId]).catch(() => {});
    }

    // A missing Dedicated database without a previously persisted immutable
    // deletion snapshot is ambiguous: do not invent an empty media manifest.
    const missingDbSlug = `missing-db-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const missingDbCreated = await pool.query(
      'SELECT app.create_business($1, $2, NULL, $3::jsonb) AS id',
      [missingDbSlug, 'Missing Database Integration Business', JSON.stringify({})],
    );
    const missingDbBusinessId = missingDbCreated.rows[0].id as string;
    const missingDbName = `biz_${missingDbBusinessId.replace(/-/g, '').slice(0, 24)}`;
    try {
      await pool.query(
        'INSERT INTO app.tenant_databases (tenant_id, database_name) VALUES ($1, $2)',
        [missingDbBusinessId, missingDbName],
      );
      const missingDbRequest = await app.inject({
        method: 'POST',
        url: `/api/admin/businesses/${missingDbBusinessId}/deletion-request`,
        headers: adminHeaders,
      });
      assert.equal(missingDbRequest.statusCode, 201);
      const missingDbRequestId = missingDbRequest.json().request.id as string;
      const missingDbApproval = await app.inject({
        method: 'PATCH',
        url: `/api/admin/deletion-requests/${missingDbRequestId}/review`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { decision: 'approve', note: 'missing database without snapshot test' },
      });
      assert.equal(missingDbApproval.statusCode, 200);
      const missingDbDeletion = await app.inject({
        remoteAddress: '127.0.0.9',
        method: 'POST',
        url: `/api/admin/deletion-requests/${missingDbRequestId}/execute`,
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        payload: { backupVerified: true, backupReference: 'railway-backup-missing-db-001' },
      });
      assert.equal(missingDbDeletion.statusCode, 409);
      assert.equal(missingDbDeletion.json().error, 'tenant_database_missing_without_snapshot');
      const missingDbState = await pool.query(
        `SELECT d.status, d.storage_operation_id, b.status AS business_status
           FROM public.business_deletion_requests d
           JOIN public.businesses b ON b.id = d.tenant_id
          WHERE d.id = $1`,
        [missingDbRequestId],
      );
      assert.equal(missingDbState.rows[0].status, 'approved',
        'an ambiguous missing target must remain recoverable and not be marked completed');
      assert.equal(missingDbState.rows[0].storage_operation_id, null,
        'no empty deletion snapshot may be created when the Dedicated database is already missing');
      assert.equal(missingDbState.rows[0].business_status, 'suspended',
        'the Registry suspension must remain in place while the missing target is reconciled');
      assert.equal((await pool.query(
        'SELECT 1 FROM app.storage_operations WHERE idempotency_key = $1',
        [`business-delete:${missingDbRequestId}`],
      )).rowCount, 0);
    } finally {
      await pool.query('DELETE FROM public.business_deletion_requests WHERE business_slug = $1', [missingDbSlug]).catch(() => {});
      await pool.query('DELETE FROM app.tenant_databases WHERE tenant_id = $1', [missingDbBusinessId]).catch(() => {});
      await pool.query('DELETE FROM public.businesses WHERE id = $1', [missingDbBusinessId]).catch(() => {});
    }

    const rejectedEmail = `no-consent-${randomUUID()}@example.test`;
    const rejectedRegistration = await app.inject({
      remoteAddress: '127.0.0.4',
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: rejectedEmail,
        phone: '+14155552671',
        password: 'correct-horse-battery',
        termsAccepted: false,
        privacyAccepted: true,
      },
    });
    assert.equal(rejectedRegistration.statusCode, 400);
    const rejectedUser = await pool.query('SELECT 1 FROM public.platform_users WHERE email = $1', [rejectedEmail]);
    assert.equal(rejectedUser.rowCount, 0);
  } finally {
    storage.remove = originalStorageRemove;
    if (app) await app.close();
    if (emptyInventoryAccountId) {
      await pool.query('DELETE FROM public.platform_communication_dispatch_queue WHERE provider_account_id = $1', [emptyInventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_provider_inventory_events WHERE account_id = $1', [emptyInventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_provider_channel_routes WHERE account_id = $1', [emptyInventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_provider_accounts WHERE id = $1', [emptyInventoryAccountId]).catch(() => {});
    }
    if (inventoryAccountId) {
      await pool.query('DELETE FROM public.platform_communication_dispatch_queue WHERE provider_account_id = $1', [inventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_provider_inventory_events WHERE account_id = $1', [inventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_provider_channel_routes WHERE account_id = $1', [inventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_provider_accounts WHERE id = $1', [inventoryAccountId]).catch(() => {});
      await pool.query('DELETE FROM public.platform_communication_providers WHERE provider_code = $1', [inventoryProviderCode]).catch(() => {});
    }
    await pool.query('DELETE FROM public.platform_users WHERE email = $1', [email]).catch(() => {});
    await pool.end();
    globalThis.fetch = originalFetch;
  }
});

