type RlsQueryable = {
  query: (text: string, values?: any[]) => Promise<{ rows: any[] }>;
};

const rlsExpectations: Array<{ table: string; policy: string }> = [
  { table: 'businesses', policy: 'tenant_isolation' },
  { table: 'media_assets', policy: 'tenant_isolation' },
  { table: 'products', policy: 'tenant_isolation' },
  { table: 'product_images', policy: 'tenant_isolation' },
  { table: 'portfolio_images', policy: 'tenant_isolation' },
  { table: 'leads', policy: 'tenant_isolation' },
  { table: 'lead_items', policy: 'tenant_isolation' },
  { table: 'lead_notes', policy: 'tenant_isolation' },
  { table: 'appointments', policy: 'tenant_isolation' },
  { table: 'customer_appointment_access', policy: 'tenant_isolation' },
  { table: 'communication_outbox', policy: 'tenant_isolation' },
  { table: 'customer_communication_preferences', policy: 'tenant_isolation' },
  { table: 'communication_quota_counters', policy: 'tenant_isolation' },
  { table: 'appointment_blocks', policy: 'tenant_isolation' },
  { table: 'business_domains', policy: 'tenant_read' },
  { table: 'access_tokens', policy: '' },
  { table: 'waitlist_entries', policy: 'tenant_isolation' },
  { table: 'google_calendar_connections', policy: 'tenant_isolation' },
  { table: 'google_calendar_oauth_states', policy: 'tenant_isolation' },
  { table: 'google_calendar_sync_jobs', policy: 'tenant_isolation' },
  { table: 'push_settings', policy: 'tenant_isolation' },
  { table: 'push_subscriptions', policy: 'tenant_isolation' },
  { table: 'push_target_link_capabilities', policy: 'tenant_isolation' },
  { table: 'push_subscription_targets', policy: 'tenant_isolation' },
  { table: 'push_device_consents', policy: 'tenant_isolation' },
  { table: 'push_outbox', policy: 'tenant_isolation' },
  { table: 'push_deliveries', policy: 'tenant_isolation' },
  { table: 'lead_customer_search_grams', policy: 'tenant_isolation' },
  { table: 'communication_provider_event_ledger', policy: 'tenant_isolation' },
  { table: 'communication_monthly_summaries', policy: 'tenant_isolation' },
  { table: 'customer_reviews', policy: 'tenant_isolation' },
  { table: 'customer_review_reports', policy: 'tenant_isolation' },
  { table: 'business_activity_events', policy: 'tenant_isolation' },
  { table: 'business_activity_monthly_summaries', policy: 'tenant_isolation' },
];

/** Fail closed if connection roles can accidentally bypass tenant isolation. */
async function assertDatabaseRoleBoundaries(db: RlsQueryable, databaseName: string): Promise<void> {
  const result = await db.query(
    `SELECT
       (SELECT rolsuper FROM pg_roles WHERE rolname = 'app_runtime') AS runtime_superuser,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_runtime') AS runtime_bypassrls,
       (SELECT rolcreatedb FROM pg_roles WHERE rolname = 'app_runtime') AS runtime_createdb,
       (SELECT rolcreaterole FROM pg_roles WHERE rolname = 'app_runtime') AS runtime_createrole,
       (SELECT rolsuper FROM pg_roles WHERE rolname = 'app_superadmin') AS superadmin_superuser,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_superadmin') AS superadmin_bypassrls,
       (SELECT rolcreatedb FROM pg_roles WHERE rolname = 'app_superadmin') AS superadmin_createdb,
       (SELECT rolcreaterole FROM pg_roles WHERE rolname = 'app_superadmin') AS superadmin_createrole,
       EXISTS (
         SELECT 1 FROM pg_roles privileged
          WHERE privileged.rolname <> 'app_superadmin'
            AND (privileged.rolsuper OR privileged.rolbypassrls)
            AND pg_has_role('app_superadmin', privileged.rolname, 'MEMBER')
       ) AS superadmin_member_of_privileged_role,
       CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime')
              AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_superadmin')
            THEN pg_has_role('app_runtime', 'app_superadmin', 'MEMBER')
            ELSE true END AS runtime_member_of_superadmin,
       EXISTS (
         SELECT 1 FROM pg_roles privileged
          WHERE privileged.rolname <> 'app_runtime'
            AND (privileged.rolsuper OR privileged.rolbypassrls)
            AND pg_has_role('app_runtime', privileged.rolname, 'MEMBER')
       ) AS runtime_member_of_any_privileged_role,
       current_user AS migration_role,
       (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS migration_superuser,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS migration_bypassrls,
       (SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user) AS migration_createdb,
       (SELECT rolcreaterole FROM pg_roles WHERE rolname = current_user) AS migration_createrole`,
  );
  const role = result.rows[0];
  const runtimeSafe = role &&
    role.runtime_superuser === false && role.runtime_bypassrls === false &&
    role.runtime_createdb === false && role.runtime_createrole === false &&
    role.runtime_member_of_superadmin === false &&
    role.runtime_member_of_any_privileged_role === false;
  const superadminSafe = role &&
    role.superadmin_superuser === false && role.superadmin_bypassrls === true &&
    role.superadmin_createdb === false && role.superadmin_createrole === false &&
    role.superadmin_member_of_privileged_role === false;
  const migrationRoleSafe = role &&
    role.migration_role !== 'app_runtime' && role.migration_role !== 'app_superadmin' &&
    (role.migration_superuser === true ||
      (role.migration_bypassrls === true && role.migration_createdb === true && role.migration_createrole === true));
  if (!runtimeSafe || !superadminSafe || !migrationRoleSafe) {
    throw new Error(
      `Postflight failed for ${databaseName}: database roles are missing or over-privileged. ` +
      `Runtime must be NOBYPASSRLS; Super Admin must be BYPASSRLS-only; migration connection must be a separate infrastructure administrator.`,
    );
  }
}

/** Fail closed if any tenant-owned table is missing FORCE RLS or its expected policy. */
export async function assertTenantRlsSecurity(db: RlsQueryable, databaseName: string): Promise<void> {
  await assertDatabaseRoleBoundaries(db, databaseName);
  const privileges = await db.query(
    `SELECT
       has_table_privilege('app_runtime', 'public.appointments', 'SELECT') AS runtime_appointments_select,
       has_table_privilege('app_runtime', 'public.appointments', 'INSERT') AS runtime_appointments_insert,
       has_table_privilege('app_runtime', 'public.appointments', 'UPDATE') AS runtime_appointments_update,
       has_table_privilege('app_runtime', 'public.appointments', 'DELETE') AS runtime_appointments_delete,
       has_table_privilege('app_runtime', 'public.media_assets', 'SELECT') AS runtime_media_select,
       has_table_privilege('app_runtime', 'public.media_assets', 'INSERT') AS runtime_media_insert,
       has_table_privilege('app_runtime', 'public.media_assets', 'UPDATE') AS runtime_media_update,
       has_table_privilege('app_runtime', 'public.media_assets', 'DELETE') AS runtime_media_delete,
       has_table_privilege('app_runtime', 'public.access_tokens', 'SELECT') AS runtime_access_tokens_select,
       has_table_privilege('app_runtime', 'public.access_tokens', 'INSERT') AS runtime_access_tokens_insert,
       has_table_privilege('app_runtime', 'public.access_tokens', 'UPDATE') AS runtime_access_tokens_update,
       has_table_privilege('app_runtime', 'public.access_tokens', 'DELETE') AS runtime_access_tokens_delete,
       has_table_privilege('app_runtime', 'public.businesses', 'SELECT') AS runtime_businesses_select,
       has_column_privilege('app_runtime', 'public.businesses', 'name', 'UPDATE') AS runtime_business_name_update,
       has_column_privilege('app_runtime', 'public.businesses', 'slug', 'UPDATE') AS runtime_business_slug_update,
       has_column_privilege('app_runtime', 'public.businesses', 'status', 'UPDATE') AS runtime_business_status_update,
       has_table_privilege('app_runtime', 'public.business_domains', 'SELECT') AS runtime_domains_select,
       has_table_privilege('app_runtime', 'public.business_domains', 'INSERT') AS runtime_domains_insert,
       has_table_privilege('app_runtime', 'public.business_domains', 'UPDATE') AS runtime_domains_update,
       has_table_privilege('app_runtime', 'public.business_domains', 'DELETE') AS runtime_domains_delete,
       has_table_privilege('app_superadmin', 'public.access_tokens', 'SELECT') AS superadmin_access_tokens_select,
       has_table_privilege('app_superadmin', 'public.access_tokens', 'INSERT') AS superadmin_access_tokens_insert,
       has_table_privilege('app_superadmin', 'public.access_tokens', 'UPDATE') AS superadmin_access_tokens_update,
       has_table_privilege('app_superadmin', 'public.access_tokens', 'DELETE') AS superadmin_access_tokens_delete,
       has_table_privilege('app_runtime', 'public.lead_customer_search_grams', 'SELECT') AS runtime_search_grams_select,
       has_table_privilege('app_runtime', 'public.lead_customer_search_grams', 'INSERT') AS runtime_search_grams_insert,
       has_table_privilege('app_runtime', 'public.lead_customer_search_grams', 'UPDATE') AS runtime_search_grams_update,
       has_table_privilege('app_runtime', 'public.lead_customer_search_grams', 'DELETE') AS runtime_search_grams_delete,
       has_table_privilege('app_runtime', 'public.communication_provider_event_ledger', 'SELECT') AS runtime_provider_ledger_select,
       has_table_privilege('app_runtime', 'public.communication_provider_event_ledger', 'INSERT') AS runtime_provider_ledger_insert,
       has_table_privilege('app_runtime', 'public.communication_provider_event_ledger', 'UPDATE') AS runtime_provider_ledger_update,
       has_table_privilege('app_runtime', 'public.communication_provider_event_ledger', 'DELETE') AS runtime_provider_ledger_delete,
       has_table_privilege('app_runtime', 'public.communication_monthly_summaries', 'SELECT') AS runtime_communication_summaries_select,
       has_table_privilege('app_runtime', 'public.communication_monthly_summaries', 'INSERT') AS runtime_communication_summaries_insert,
       has_table_privilege('app_runtime', 'public.communication_monthly_summaries', 'UPDATE') AS runtime_communication_summaries_update,
       has_table_privilege('app_runtime', 'public.communication_monthly_summaries', 'DELETE') AS runtime_communication_summaries_delete,
       has_table_privilege('app_runtime', 'public.customer_reviews', 'SELECT') AS runtime_reviews_select,
       has_table_privilege('app_runtime', 'public.customer_reviews', 'INSERT') AS runtime_reviews_insert,
       has_table_privilege('app_runtime', 'public.customer_reviews', 'UPDATE') AS runtime_reviews_update,
       has_table_privilege('app_runtime', 'public.customer_reviews', 'DELETE') AS runtime_reviews_delete,
       has_table_privilege('app_runtime', 'public.customer_review_reports', 'SELECT') AS runtime_review_reports_select,
       has_table_privilege('app_runtime', 'public.customer_review_reports', 'INSERT') AS runtime_review_reports_insert,
       has_table_privilege('app_runtime', 'public.customer_review_reports', 'UPDATE') AS runtime_review_reports_update,
       has_table_privilege('app_runtime', 'public.customer_review_reports', 'DELETE') AS runtime_review_reports_delete,
       has_table_privilege('app_runtime', 'public.business_activity_events', 'SELECT') AS runtime_activity_events_select,
       has_table_privilege('app_runtime', 'public.business_activity_events', 'INSERT') AS runtime_activity_events_insert,
       has_table_privilege('app_runtime', 'public.business_activity_events', 'UPDATE') AS runtime_activity_events_update,
       has_table_privilege('app_runtime', 'public.business_activity_events', 'DELETE') AS runtime_activity_events_delete,
       has_table_privilege('app_runtime', 'public.business_activity_monthly_summaries', 'SELECT') AS runtime_activity_summaries_select,
       has_table_privilege('app_runtime', 'public.business_activity_monthly_summaries', 'INSERT') AS runtime_activity_summaries_insert,
       has_table_privilege('app_runtime', 'public.business_activity_monthly_summaries', 'UPDATE') AS runtime_activity_summaries_update,
       has_table_privilege('app_runtime', 'public.business_activity_monthly_summaries', 'DELETE') AS runtime_activity_summaries_delete`,
  );
  const grant = privileges.rows[0];
  if (!grant ||
      grant.runtime_appointments_select !== true ||
      grant.runtime_appointments_insert !== true ||
      grant.runtime_appointments_update !== true ||
      grant.runtime_appointments_delete !== true ||
      grant.runtime_media_select !== true ||
      grant.runtime_media_insert !== true ||
      grant.runtime_media_update !== true ||
      grant.runtime_media_delete !== true ||
      grant.runtime_access_tokens_select !== false ||
      grant.runtime_access_tokens_insert !== false ||
      grant.runtime_access_tokens_update !== false ||
      grant.runtime_access_tokens_delete !== false ||
      grant.runtime_businesses_select !== true ||
      grant.runtime_business_name_update !== true ||
      grant.runtime_business_slug_update !== false ||
      grant.runtime_business_status_update !== false ||
      grant.runtime_domains_select !== true ||
      grant.runtime_domains_insert !== false ||
      grant.runtime_domains_update !== false ||
      grant.runtime_domains_delete !== false ||
      grant.superadmin_access_tokens_select !== true ||
      grant.superadmin_access_tokens_insert !== true ||
      grant.superadmin_access_tokens_update !== true ||
      grant.superadmin_access_tokens_delete !== true ||
      grant.runtime_search_grams_select !== true ||
      grant.runtime_search_grams_insert !== true ||
      grant.runtime_search_grams_update !== true ||
      grant.runtime_search_grams_delete !== true ||
      grant.runtime_provider_ledger_select !== true ||
      grant.runtime_provider_ledger_insert !== true ||
      grant.runtime_provider_ledger_update !== true ||
      grant.runtime_provider_ledger_delete !== true ||
      grant.runtime_communication_summaries_select !== true ||
      grant.runtime_communication_summaries_insert !== true ||
      grant.runtime_communication_summaries_update !== true ||
      grant.runtime_communication_summaries_delete !== true ||
      grant.runtime_reviews_select !== true ||
      grant.runtime_reviews_insert !== true ||
      grant.runtime_reviews_update !== true ||
      grant.runtime_reviews_delete !== true ||
      grant.runtime_review_reports_select !== true ||
      grant.runtime_review_reports_insert !== true ||
      grant.runtime_review_reports_update !== true ||
      grant.runtime_review_reports_delete !== true ||
      grant.runtime_activity_events_select !== true ||
      grant.runtime_activity_events_insert !== true ||
      grant.runtime_activity_events_update !== false ||
      grant.runtime_activity_events_delete !== false ||
      grant.runtime_activity_summaries_select !== true ||
      grant.runtime_activity_summaries_insert !== true ||
      grant.runtime_activity_summaries_update !== true ||
      grant.runtime_activity_summaries_delete !== false) {
    throw new Error(`Postflight failed for ${databaseName}: database table/column grants do not match the least-privilege role contract. Actual grants: ${JSON.stringify(grant)}`);
  }
  const result = await db.query(
    `SELECT expected.table_name, expected.policy_name,
            c.relrowsecurity, c.relforcerowsecurity,
            CASE
              WHEN expected.policy_name = '' THEN NOT EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = 'public' AND p.tablename = expected.table_name
              )
              WHEN expected.policy_name = 'tenant_read' THEN EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = 'public' AND p.tablename = expected.table_name
                   AND p.policyname = expected.policy_name
                   AND p.roles::text[] @> ARRAY['app_runtime']::text[]
                   AND p.qual LIKE '%current_tenant_id%'
                   AND p.with_check IS NULL
              )
              ELSE EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = 'public' AND p.tablename = expected.table_name
                   AND p.policyname = expected.policy_name
                   AND p.roles::text[] @> ARRAY['app_runtime']::text[]
                   AND p.qual LIKE '%current_tenant_id%'
                   AND p.with_check LIKE '%current_tenant_id%'
              )
            END AS policy_ok
       FROM unnest($1::text[], $2::text[]) AS expected(table_name, policy_name)
       LEFT JOIN pg_class c
         ON c.relnamespace = 'public'::regnamespace
        AND c.relname = expected.table_name AND c.relkind = 'r'`,
    [rlsExpectations.map((item) => item.table), rlsExpectations.map((item) => item.policy)],
  );
  const failures = result.rows.filter((row: {
    relrowsecurity: boolean | null; relforcerowsecurity: boolean | null; policy_ok: boolean;
  }) => !row.relrowsecurity || !row.relforcerowsecurity || !row.policy_ok);
  if (result.rows.length !== rlsExpectations.length || failures.length) {
    const failedTables = failures.map((row: { table_name: string }) => row.table_name);
    throw new Error(`Postflight failed for ${databaseName}: RLS is missing or incorrectly scoped on ${failedTables.join(', ') || 'one or more tenant tables'}.`);
  }

  // Discover tenant-owned tables by their tenant_id column as well. This catches
  // a future table that was added to the schema but forgotten in rlsExpectations.
  // Explicit exceptions: access_tokens is intentionally inaccessible to app_runtime;
  // business_domains is read-only and uses its narrower tenant_read policy.
  const appointmentAccessLifecycle = await db.query(
    `SELECT pg_get_functiondef('app.revoke_customer_appointment_access_on_change()'::regprocedure) AS function_definition,
            pg_get_triggerdef(t.oid) AS trigger_definition
       FROM pg_trigger t
      WHERE t.tgrelid = 'public.appointments'::regclass
        AND t.tgname = 'appointments_revoke_customer_access'
        AND NOT t.tgisinternal`,
  );
  const lifecycleFunction = String(appointmentAccessLifecycle.rows[0]?.function_definition ?? '');
  const lifecycleTrigger = String(appointmentAccessLifecycle.rows[0]?.trigger_definition ?? '');
  const lifecycleSafe = appointmentAccessLifecycle.rowCount === 1 &&
    /OLD\\.status IS DISTINCT FROM NEW\\.status AND NEW\\.status = 'cancelled'/i.test(lifecycleFunction) &&
    /OLD\\.service_id IS DISTINCT FROM NEW\\.service_id/i.test(lifecycleFunction) &&
    /OLD\\.service_name IS DISTINCT FROM NEW\\.service_name/i.test(lifecycleFunction) &&
    /OLD\\.customer_phone IS DISTINCT FROM NEW\\.customer_phone/i.test(lifecycleFunction) &&
    /OLD\\.customer_phone_encrypted IS DISTINCT FROM NEW\\.customer_phone_encrypted/i.test(lifecycleFunction) &&
    !/OLD\\.start_at IS DISTINCT FROM NEW\\.start_at/i.test(lifecycleFunction) &&
    !/OLD\\.end_at IS DISTINCT FROM NEW\\.end_at/i.test(lifecycleFunction) &&
    /UPDATE OF .*start_at.*end_at.*status/i.test(lifecycleTrigger);
  if (!lifecycleSafe) {
    throw new Error(`Postflight failed for ${databaseName}: customer appointment token lifecycle trigger is missing or does not preserve links on reschedule. Function: ${lifecycleFunction}`);
  }

  const discovered = await db.query(
    `SELECT c.relname AS table_name, c.relrowsecurity, c.relforcerowsecurity,
            CASE
              WHEN c.relname = 'access_tokens' THEN NOT EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = 'public' AND p.tablename = c.relname
              )
              WHEN c.relname = 'business_domains' THEN EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = 'public' AND p.tablename = c.relname
                   AND p.policyname = 'tenant_read'
                   AND p.roles::text[] @> ARRAY['app_runtime']::text[]
                   AND p.qual LIKE '%current_tenant_id%'
                   AND p.with_check IS NULL
              )
              ELSE EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = 'public' AND p.tablename = c.relname
                   AND p.policyname = 'tenant_isolation'
                   AND p.roles::text[] @> ARRAY['app_runtime']::text[]
                   AND p.qual LIKE '%current_tenant_id%'
                   AND p.with_check LIKE '%current_tenant_id%'
              )
            END AS policy_ok
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
                          AND a.attname = 'tenant_id'
                          AND a.attnum > 0
                          AND NOT a.attisdropped
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')`,
  );
  const undiscoveredFailures = discovered.rows.filter((row: {
    relrowsecurity: boolean | null; relforcerowsecurity: boolean | null; policy_ok: boolean;
  }) => !row.relrowsecurity || !row.relforcerowsecurity || !row.policy_ok);
  if (undiscoveredFailures.length) {
    const failedTables = undiscoveredFailures.map((row: { table_name: string }) => row.table_name);
    throw new Error(`Postflight failed for ${databaseName}: tenant_id tables outside the expected RLS contract: ${failedTables.join(', ')}.`);
  }
}
