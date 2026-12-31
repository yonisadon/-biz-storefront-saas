const managementToken = 'a'.repeat(43);
const customerToken = 'c'.repeat(16);
const routes = [
  '/',
  '/register',
  '/login',
  '/account',
  '/forgot-password',
  '/reset-password?token=integration-test-token',
  '/verify-email?token=integration-test-token',
  '/platform-legal',
  '/platform-legal?returnTo=%2Fregister#terms_of_use',
  '/platform-legal?returnTo=%2Faccount#privacy_policy',
  '/platform-legal#accessibility_statement',
  '/biz/a11y-demo',
  '/biz/a11y-demo/legal',
  `/biz/a11y-demo?manage=${customerToken}`,
  '/platform-admin',
  '/platform-admin/content',
  '/platform-admin/retention',
  '/platform-admin/communication-inventory',
  '/platform-admin/channels',
  '/platform-admin/communication-queue',
  `/manage/${managementToken}`,
];

(async () => {
  const { chromium } = await import('playwright');
  const { AxeBuilder } = await import('@axe-core/playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const failures = [];
  try {
    // Verify that a first-time platform visitor receives the admin-selected
    // default, while an explicit visitor choice (including legacy non-Hebrew
    // choices) takes precedence. The old provider auto-saved Hebrew, so that
    // legacy value must not mask a newly configured platform default.
    const languageCases = [
      {
        name: 'platform default for a new visitor',
        expected: 'en',
        init: null,
      },
      {
        name: 'explicit browser choice overrides platform default',
        expected: 'ru',
        init: () => {
          localStorage.setItem('btime-platform-language', 'ru');
          localStorage.setItem('btime-platform-language-explicit', 'true');
        },
      },
      {
        name: 'legacy auto-saved Hebrew does not mask platform default',
        expected: 'en',
        init: () => localStorage.setItem('btime-platform-language', 'he'),
      },
      {
        name: 'legacy explicit Russian choice is preserved',
        expected: 'ru',
        init: () => localStorage.setItem('btime-platform-language', 'ru'),
      },
    ];
    for (const scenario of languageCases) {
      const languageContext = await browser.newContext();
      const languagePage = await languageContext.newPage();
      if (scenario.init) await languagePage.addInitScript(scenario.init);
      await languagePage.route('**/api/platform-content/marketing', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ content: { defaultLanguage: 'en' } }),
      }));
      try {
        await languagePage.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
        await languagePage.waitForFunction(
          expected => document.documentElement.lang === expected,
          scenario.expected,
          { timeout: 10000 },
        );
      } catch (error) {
        failures.push({ route: '/', scenario: scenario.name, error: String(error) });
      } finally {
        await languageContext.close();
      }
    }

    const context = await browser.newContext();
    const page = await context.newPage();
    let activePath = '';
    page.on('pageerror', (error) => {
      failures.push({ route: activePath, error: 'Browser page error: ' + (error.stack || error.message) });
    });
    let failConsentSave = false;
    let loginAsUnverified = false;
    await page.route('**/api/auth/me', async (route) => {
      const isAdmin = activePath.startsWith('/platform-admin');
      const user = {
        id: 'accessibility-test-user',
        role: isAdmin ? 'super_admin' : 'owner',
        email: 'accessibility@example.invalid',
        phone: '',
        email_verified_at: '2026-01-01T00:00:00.000Z',
        created_at: '2026-01-01T00:00:00.000Z',
        business_id: activePath.startsWith('/manage/') ? 'accessibility-test-business' : null,
        business_name: activePath.startsWith('/manage/') ? 'A11y Demo Business' : null,
        business_slug: activePath.startsWith('/manage/') ? 'a11y-demo' : null,
        is_self_registered_business: activePath.startsWith('/manage/'),
        business_status: null,
        subscription_status: null,
        trial_ends_at: null,
        current_period_ends_at: null,
        deletion_request_status: null,
      };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user }) });
    });
    await page.route('**/api/manage/' + managementToken + '/business', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        name: 'A11y Demo Business',
        slug: 'a11y-demo',
        status: 'active',
        phone: null,
        whatsapp_number: null,
        email: null,
        about_text: 'Accessibility test business',
        locale: 'he',
        timezone: 'Asia/Jerusalem',
        config: {},
        onboarding_completed_at: '2026-01-01T00:00:00.000Z',
      }),
    }));
    await page.route('**/api/manage/' + managementToken + '/calendar/attention', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ waitlist: 0, pending_leads: 0 }),
    }));
    await page.route('**/api/manage/' + managementToken + '/appointments*', (route) => {
      const url = new URL(route.request().url());
      const date = url.searchParams.get('date') || url.searchParams.get('from') || '2026-12-29';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ date, timezone: 'Asia/Jerusalem', appointments: [], blocks: [] }) });
    });
    await page.route('**/api/manage/' + managementToken + '/products*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], total: 0, limit: 100, offset: 0 }),
    }));
    await page.route('**/api/manage/' + managementToken + '/communication/settings', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ channels: { sms: { entitled: false, available: false, subscription_accessible: false, monthly_quota: 0, provider_accepted_count: 0, provider_quota_units_used: 0, remaining_units: 0, period_start: '2026-12-01', period_end: '2026-12-31' } }, reminder_lead_minutes: 120, preferences: { appointment_confirmation: null, appointment_reminder: null, appointment_updated: null, appointment_cancelled: null, waitlist_rejected: null }, usage_available: false, provider_delivery_available: false }),
    }));
    await page.route('**/api/manage/' + managementToken + '/leads*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ leads: [], total: 0, limit: 25, offset: 0 }),
    }));
    await page.route('**/api/manage/' + managementToken + '/waitlist*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ entries: [], total: 0, timezone: 'Asia/Jerusalem' }),
    }));
    await page.route('**/api/manage/' + managementToken + '/reviews', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ available: true, reviews: [] }),
    }));
    await page.route('**/api/manage/' + managementToken + '/gallery', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    }));
    await page.route('**/api/manage/' + managementToken + '/push/settings', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ entitled: false, configured: false, public_key: null, seller_enabled: false, customer_enabled: false, seller_effective: false, customer_effective: false }),
    }));
    await page.route('**/api/manage/' + managementToken + '/crm-retention', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ enabled: false, retention_days: null, eligible_count: 0, pending_count: 0 }),
    }));
    await page.route('**/api/auth/account-access', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.route('**/api/auth/login', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: loginAsUnverified ? 'email_not_verified' : 'login_failed' }) });
    });
    await page.route('**/api/auth/resend-verification', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/auth/logout', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/auth/notifications', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notifications: [] }) }));
    await page.route('**/api/platform-content/marketing', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { heroImageUrls: ['/btime-icon.svg', '/pwa-192.svg'] } }) }));
    await page.route('**/api/platform-content/contact', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ email: null, phone: null }) }));
    await page.route('**/api/admin/platform-content/marketing_page', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: {} }) }));
    await page.route('**/api/admin/platform-content/legal_documents', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: {} }) }));
    await page.route('**/api/admin/businesses', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ businesses: [] }) }));
    await page.route('**/api/admin/messages', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [] }) }));
    await page.route('**/api/biz/a11y-demo/customer-appointments/' + customerToken, (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({
        business_name: 'A11y Demo Business', business_slug: 'a11y-demo', language: 'he', status: 'reserved',
        is_past: false, timezone: 'Asia/Jerusalem', service_name: 'בדיקת נגישות',
        service_items: [{ product_id: '11111111-1111-4111-8111-111111111111', quantity: 1 }],
        start_at: '2027-01-15T10:00', end_at: '2027-01-15T10:30',
      }),
    }));
    await page.route('**/api/biz/a11y-demo/availability/month?*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available_dates: ['2027-01-16'] }) }));
    await page.route('**/api/biz/a11y-demo/availability?*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ slots: ['10:00', '11:00'] }) }));
    await page.route('**/api/auth/consents', (route) => {
      if (route.request().method() === 'PUT' && failConsentSave) {
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ marketingEmail: false, marketingSms: false }) });
    });
    await page.route('**/api/admin/channel-entitlements*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ businesses: [], plan_limits: [], total_count: 0 }) }));
    await page.route('**/api/admin/retention-policies', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ policies: [] }) }));
    await page.route('**/api/admin/communication-inventory', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ providers: [], accounts: [], recent_events: [], tenant_routes: [], businesses: [], monitoring: { manual_review_count: 0, unknown_due_count: 0, provider_status_due_count: 0 } }),
    }));
    for (const viewport of [{ width: 320, height: 720 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        activePath = route.split('?')[0];
        const response = await page.goto(`http://localhost:3000${route}`, { waitUntil: 'domcontentloaded' });
        if (!response || response.status() >= 500) {
          failures.push({ route, viewport, error: `page returned HTTP ${response?.status() ?? 'no response'}` });
          continue;
        }
        const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
        if (horizontalOverflow) failures.push({ route, viewport, error: 'The page must reflow without document-level horizontal scrolling at this viewport.' });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const systemReducedMotion = await page.evaluate(() => {
          const target = document.querySelector('button, a, input, select, textarea') || document.body;
          const toMilliseconds = (value) => {
            const trimmed = value.trim();
            const amount = Number.parseFloat(trimmed) || 0;
            return trimmed.endsWith('ms') ? amount : amount * 1000;
          };
          const durations = getComputedStyle(target).transitionDuration.split(',').map(toMilliseconds);
          return {
            rootScrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
            maxTransitionMs: Math.max(0, ...durations),
          };
        });
        if (systemReducedMotion.rootScrollBehavior !== 'auto') failures.push({ route, viewport, error: 'The operating-system reduced-motion preference must disable smooth scrolling globally.' });
        if (systemReducedMotion.maxTransitionMs > 0.01) failures.push({ route, viewport, error: `The operating-system reduced-motion preference must shorten transitions globally; computed duration was ${systemReducedMotion.maxTransitionMs}ms.` });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        if (route === '/biz/a11y-demo') {
          const introLayout = page.locator('.storefront-universal-intro-layout').first();
          const introDisplay = await introLayout.evaluate((element) => getComputedStyle(element).display);
          const expectedIntroDisplay = viewport.width > 767 ? 'grid' : 'flex';
          if (introDisplay !== expectedIntroDisplay) {
            failures.push({ route, viewport, error: `Customer storefront intro must use ${expectedIntroDisplay} layout at this viewport; computed display was ${introDisplay}.` });
          }
          const identityPanel = introLayout.locator(':scope > .storefront-universal-hero');
          const galleryPanel = introLayout.locator(':scope > .storefront-universal-hero-media');
          if (await galleryPanel.count()) {
            const identityBox = await identityPanel.boundingBox();
            const galleryBox = await galleryPanel.boundingBox();
            if (identityBox && galleryBox) {
              if (viewport.width > 767) {
                const direction = await introLayout.evaluate((element) => getComputedStyle(element).direction);
                const correctSide = direction === 'rtl'
                  ? identityBox.x < galleryBox.x
                  : identityBox.x > galleryBox.x;
                if (!correctSide) failures.push({ route, viewport, error: 'Desktop storefront identity and gallery must sit side by side in the active language direction.' });
              } else if (identityBox.y >= galleryBox.y) {
                failures.push({ route, viewport, error: 'Mobile storefront must show business identity above the gallery.' });
              }
            }
          }
          const languageWrapper = page.locator('.storefront-language-switcher').first();
          if (!(await languageWrapper.isVisible().catch(() => false))) {
            failures.push({ route, viewport, error: 'Customer storefront language selector must be visible.' });
          } else {
            const radius = await languageWrapper.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderTopLeftRadius));
            if (!Number.isFinite(radius) || radius < 16) {
              failures.push({ route, viewport, error: `Customer storefront language selector must have a rounded frame; computed radius was ${radius}px.` });
            }
            const languageSelect = languageWrapper.locator('select.storefront-language-select');
            if (await languageSelect.count()) {
              await languageSelect.evaluate((element) => element.focus({ focusVisible: true }));
              const focusState = await languageSelect.evaluate((element) => ({
                visible: element.matches(':focus-visible'),
                wrapperShadow: getComputedStyle(element.closest('.storefront-language-switcher')).boxShadow,
              }));
              if (focusState.visible && (!focusState.wrapperShadow || focusState.wrapperShadow === 'none')) {
                failures.push({ route, viewport, error: 'Keyboard focus on the customer language selector must show a rounded wrapper focus ring.' });
              }
              await languageSelect.evaluate((element) => element.blur());
              await languageSelect.selectOption('en');
              const englishDirection = await languageWrapper.evaluate((element) => element.closest('[dir]')?.getAttribute('dir'));
              if (englishDirection !== 'ltr') failures.push({ route, viewport, error: 'Selecting English must switch the customer storefront direction to LTR.' });
              if (viewport.width > 767 && await galleryPanel.count()) {
                const identityBox = await identityPanel.boundingBox();
                const galleryBox = await galleryPanel.boundingBox();
                if (identityBox && galleryBox && identityBox.x <= galleryBox.x) {
                  failures.push({ route, viewport, error: 'In English, the business identity must be on the physical right and the gallery on the physical left.' });
                }
              }
              await languageSelect.selectOption('he');
              const hebrewDirection = await languageWrapper.evaluate((element) => element.closest('[dir]')?.getAttribute('dir'));
              if (hebrewDirection !== 'rtl') failures.push({ route, viewport, error: 'Selecting Hebrew must restore the customer storefront direction to RTL.' });
              if (viewport.width > 767 && await galleryPanel.count()) {
                const identityBox = await identityPanel.boundingBox();
                const galleryBox = await galleryPanel.boundingBox();
                if (identityBox && galleryBox && identityBox.x >= galleryBox.x) {
                  failures.push({ route, viewport, error: 'In Hebrew, the business identity must be on the physical left and the gallery on the physical right.' });
                }
              }
            }
          }
          if (viewport.width > 760) {
            const identity = page.locator('.storefront-universal-hero-copy .storefront-hero:visible').first();
            const title = identity.locator('.business-title');
            const description = identity.locator('.storefront-description');
            for (const [label, element] of [['business title', title], ['business description', description]]) {
              const alignment = await element.evaluate((node) => getComputedStyle(node).textAlign);
              if (alignment !== 'start') failures.push({ route, viewport, error: `${label} must align to the active language direction on desktop; computed text-align was ${alignment}.` });
            }
          }
        }
        const accessibilityTriggers = page.locator('[data-accessibility-toolbar-trigger="true"]');
        const triggerCount = await accessibilityTriggers.count();
        if (triggerCount !== 1) {
          failures.push({ route, viewport, error: `Every route must render exactly one shared accessibility toolbar; found ${triggerCount}.` });
        }
        const accessibilityTrigger = accessibilityTriggers.first();
        if (!(await accessibilityTrigger.isVisible().catch(() => false))) {
          failures.push({ route, viewport, error: 'Every rendered application route must show an accessibility toolbar trigger.' });
        } else {
          await accessibilityTrigger.click();
          const accessibilityPanel = page.getByRole('dialog');
          await accessibilityPanel.waitFor({ state: 'visible', timeout: 5000 });
          const darkToggle = accessibilityPanel.getByRole('button').filter({ hasText: /תצוגה כהה|Dark appearance|Dark mode|Тёмный режим/ }).first();
          if (!(await darkToggle.isVisible().catch(() => false))) {
            failures.push({ route, viewport, error: 'The accessibility toolbar must expose the dark appearance option on every route.' });
          } else {
            if (await darkToggle.getAttribute('aria-pressed') !== 'true') await darkToggle.click();
            await page.waitForTimeout(250);
            const darkEnabled = await page.evaluate(() => document.documentElement.classList.contains('a11y-dark'));
            if (!darkEnabled) failures.push({ route, viewport, error: 'The dark appearance option must activate on every route.' });
            const darkState = await page.evaluate(() => {
              const activeToggle = document.querySelector('.storefront-accessibility-toolbar button[aria-pressed="true"]');
              const style = activeToggle ? getComputedStyle(activeToggle) : null;
              const root = document.querySelector('.brand-root');
              const rootStyle = root ? getComputedStyle(root) : null;
              return {
                background: getComputedStyle(document.body).backgroundColor,
                toggleForeground: style?.color ?? null,
                toggleBackground: style?.backgroundColor ?? null,
                tenantBackground: rootStyle?.getPropertyValue('--brand-background').trim() ?? null,
                tenantText: rootStyle?.getPropertyValue('--brand-text').trim() ?? null,
                tenantPrimary: rootStyle?.getPropertyValue('--brand-primary').trim() ?? null,
              };
            });
            if (darkState.background !== 'rgb(11, 23, 48)') failures.push({ route, viewport, error: `Global dark mode must apply the shared BTime background on every route; computed body background was ${darkState.background}.` });
            if (darkState.toggleForeground !== null && darkState.toggleForeground !== 'rgb(11, 23, 48)') failures.push({ route, viewport, error: `Active accessibility controls must use the dark-mode primary foreground; computed color was ${darkState.toggleForeground}.` });
            if (darkState.toggleBackground !== null && darkState.toggleBackground !== 'rgb(147, 197, 253)') failures.push({ route, viewport, error: `Active accessibility controls must use the dark-mode primary background; computed color was ${darkState.toggleBackground}.` });
            if (darkState.tenantBackground !== null && darkState.tenantBackground.toLowerCase() !== '#0b1730') failures.push({ route, viewport, error: `Dark mode must override inline tenant background tokens; computed token was ${darkState.tenantBackground}.` });
            if (darkState.tenantText !== null && !['#fff', '#ffffff'].includes(darkState.tenantText.toLowerCase())) failures.push({ route, viewport, error: `Dark mode must override inline tenant text tokens; computed token was ${darkState.tenantText}.` });
            if (darkState.tenantPrimary !== null && darkState.tenantPrimary.toLowerCase() !== '#93c5fd') failures.push({ route, viewport, error: `Dark mode must override inline tenant primary tokens; computed token was ${darkState.tenantPrimary}.` });

            if (route === '/biz/a11y-demo') {
              const storefrontDarkColors = await page.evaluate(() => {
                document.querySelector('.brand-root[data-storefront-profile="default"]')?.setAttribute('data-business-title-color', 'black');
                const title = document.querySelector('.brand-root[data-storefront-profile="default"] .business-title');
                const duration = document.querySelector('.brand-root[data-storefront-profile="default"] .storefront-card-service-duration');
                const read = (element) => element ? {
                  color: getComputedStyle(element).color,
                  background: getComputedStyle(element).backgroundColor,
                  border: getComputedStyle(element).borderColor,
                } : null;
                return { title: read(title), duration: read(duration) };
              });
              if (storefrontDarkColors.title && storefrontDarkColors.title.color !== 'rgb(255, 255, 255)') {
                failures.push({ route, viewport, error: `Business title must be white in dark appearance even when the tenant selected black; computed color was ${storefrontDarkColors.title.color}.` });
              }
              if (storefrontDarkColors.duration && (storefrontDarkColors.duration.color !== 'rgb(255, 255, 255)' || storefrontDarkColors.duration.background !== 'rgb(11, 23, 48)')) {
                failures.push({ route, viewport, error: `Service-duration chip must use a dark surface and white text in dark appearance; computed styles: ${JSON.stringify(storefrontDarkColors.duration)}.` });
              }
            }
            if (route === '/biz/a11y-demo' && viewport.width === 390) {
              for (const [sectionId, label] of [['catalog-section', 'product'], ['services-section', 'service']]) {
                const section = page.locator(`#${sectionId}`);
                const selectItem = section.locator('.storefront-card-select-action').first();
                if (await selectItem.count() && await selectItem.isVisible().catch(() => false)) {
                  await selectItem.click();
                  const orderBar = section.locator('.storefront-order-bar');
                  const action = orderBar.locator('button').last();
                  if (!(await orderBar.isVisible().catch(() => false))) {
                    failures.push({ route, viewport, error: `The ${label} selection must display its sticky order bar in dark mode.` });
                  } else {
                    const actionState = await action.evaluate((element) => {
                      const style = getComputedStyle(element);
                      const text = (element.textContent || '').trim();
                      const rgb = (value) => value.match(/[\\d.]+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
                      const luminance = (value) => rgb(value).map((channel) => {
                        const normalized = channel / 255;
                        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
                      }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
                      const foreground = luminance(style.color);
                      const background = luminance(style.backgroundColor);
                      return { text, color: style.color, background: style.backgroundColor, contrast: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05) };
                    });
                    if (!actionState.text) failures.push({ route, viewport, error: `The ${label} sticky order action must contain a visible text label.` });
                    if (actionState.contrast < 4.5) failures.push({ route, viewport, error: `The ${label} sticky order action must meet 4.5:1 text contrast in dark mode; computed styles: ${JSON.stringify(actionState)}.` });
                  }
                  await orderBar.locator('button').first().click();
                }
              }
            }
            if (route === '/' && viewport.width === 390) {
              const marketingAction = await page.locator('.bm-login').first().evaluate(element => {
                const style = getComputedStyle(element);
                const parent = getComputedStyle(element.parentElement);
                return {
                  color: style.color,
                  background: style.backgroundColor,
                  opacity: style.opacity,
                  filter: style.filter,
                  parentOpacity: parent.opacity,
                  parentFilter: parent.filter,


                };
              });
              if (marketingAction.color !== 'rgb(11, 23, 48)' || marketingAction.background !== 'rgb(147, 197, 253)') {
                failures.push({ route, viewport, error: `Marketing login action must use the accessible dark palette; computed styles: ${JSON.stringify(marketingAction)}.` });
              }
            }
            if (viewport.width === 390) {
              const darkAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
              if (darkAxe.violations.length) failures.push({ route: route + ' [dark appearance]', viewport, violations: darkAxe.violations.map(v => ({ id: v.id, impact: v.impact, description: v.description, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })) });
            }

            const contrastToggle = accessibilityPanel.getByRole('button').filter({ hasText: /ניגודיות גבוהה|High contrast|Высокая контрастность/ }).first();
            await contrastToggle.click();
            await page.waitForTimeout(250);
            const combinedColors = await page.evaluate(() => {
              const root = document.querySelector('.brand-root');
              const style = root ? getComputedStyle(root) : null;
              return {
                body: getComputedStyle(document.body).backgroundColor,
                tenantBackground: style?.backgroundColor ?? null,
                tenantToken: style?.getPropertyValue('--brand-background').trim() ?? null,
                tenantPrimary: style?.getPropertyValue('--brand-primary').trim() ?? null,
              };
            });
            if (combinedColors.body !== 'rgb(5, 13, 28)') failures.push({ route, viewport, error: `Combined dark and high-contrast mode must use the shared high-contrast body palette; computed background was ${combinedColors.body}.` });
            const combinedToolbarColors = await page.evaluate(() => {
              const activeToggle = document.querySelector('.storefront-accessibility-toolbar button[aria-pressed="true"]');
              const title = document.querySelector('#a11y-title');
              const toggleStyle = activeToggle ? getComputedStyle(activeToggle) : null;
              return {
                toggleForeground: toggleStyle?.color ?? null,
                toggleBackground: toggleStyle?.backgroundColor ?? null,
                panelTitle: title ? getComputedStyle(title).color : null,
              };
            });
            if (combinedToolbarColors.toggleForeground !== null && combinedToolbarColors.toggleForeground !== 'rgb(5, 13, 28)') failures.push({ route, viewport, error: `Combined mode active accessibility controls must use the combined primary foreground; computed color was ${combinedToolbarColors.toggleForeground}.` });
            if (combinedToolbarColors.toggleBackground !== null && combinedToolbarColors.toggleBackground !== 'rgb(191, 219, 254)') failures.push({ route, viewport, error: `Combined mode active accessibility controls must use the combined primary background; computed color was ${combinedToolbarColors.toggleBackground}.` });
            if (combinedToolbarColors.panelTitle !== null && combinedToolbarColors.panelTitle !== 'rgb(255, 255, 255)') failures.push({ route, viewport, error: `Combined mode accessibility panel title must remain white on the dark surface; computed color was ${combinedToolbarColors.panelTitle}.` });
            if (combinedColors.tenantBackground !== null && combinedColors.tenantBackground !== 'rgb(5, 13, 28)') failures.push({ route, viewport, error: `Combined mode must apply the same high-contrast background inside .brand-root; computed background was ${combinedColors.tenantBackground}.` });
            if (combinedColors.tenantToken !== null && combinedColors.tenantToken.toLowerCase() !== '#050d1c') failures.push({ route, viewport, error: `Combined mode must override tenant-local background tokens; computed token was ${combinedColors.tenantToken}.` });
            if (combinedColors.tenantPrimary !== null && combinedColors.tenantPrimary.toLowerCase() !== '#bfdbfe') failures.push({ route, viewport, error: `Combined mode must use the shared BTime primary token inside .brand-root; computed token was ${combinedColors.tenantPrimary}.` });

            if (route === '/biz/a11y-demo') {
              const combinedStorefrontColors = await page.evaluate(() => {
                document.querySelector('.brand-root[data-storefront-profile="default"]')?.setAttribute('data-business-title-color', 'black');
                const title = document.querySelector('.brand-root[data-storefront-profile="default"] .business-title');
                const duration = document.querySelector('.brand-root[data-storefront-profile="default"] .storefront-card-service-duration');
                return {
                  title: title ? getComputedStyle(title).color : null,
                  duration: duration ? {
                    color: getComputedStyle(duration).color,
                    background: getComputedStyle(duration).backgroundColor,
                  } : null,
                };
              });
              if (combinedStorefrontColors.title && combinedStorefrontColors.title !== 'rgb(255, 255, 255)') {
                failures.push({ route, viewport, error: `Business title must remain white in dark + high contrast; computed color was ${combinedStorefrontColors.title}.` });
              }
              if (combinedStorefrontColors.duration && (combinedStorefrontColors.duration.color !== 'rgb(255, 255, 255)' || combinedStorefrontColors.duration.background !== 'rgb(5, 13, 28)')) {
                failures.push({ route, viewport, error: `Service-duration chip must retain a dark surface and white text in dark + high contrast; computed styles: ${JSON.stringify(combinedStorefrontColors.duration)}.` });
              }
            }
            if (viewport.width === 390) {
              const combinedAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
              if (combinedAxe.violations.length) {
                const contrastDiagnostics = await page.evaluate(() => {
                  const selectors = [
                    '.bm-login', '.bm-button', '.bm-contact-legal',
                    '[data-customer-appointment-manager="true"] .text-primary',
                    '[data-customer-appointment-manager="true"] .mb-3 > p',
                    '[data-customer-appointment-manager="true"] .py-1',
                    '[data-customer-appointment-manager="true"] .hover\\:bg-blue-50',
                    '[data-customer-appointment-manager="true"] .space-y-3.mt-4 > .text-ink\\/60',
                    '[data-customer-appointment-manager="true"] .border-red-200',
                    '.brand-root footer a.transition',
                    '[data-seller-dashboard="true"] .seller-dashboard-tabs button',
                  ];
                  const matches = [];
                  const readRules = (element) => {
                    const found = [];
                    const visit = (rules) => {
                      if (!rules) return;
                      for (const rule of Array.from(rules)) {
                        if (rule.selectorText) {
                          try {
                            if (element.matches(rule.selectorText)) found.push({
                              selector: rule.selectorText,
                              color: rule.style.getPropertyValue('color'),
                              colorPriority: rule.style.getPropertyPriority('color'),
                              background: rule.style.getPropertyValue('background-color') || rule.style.getPropertyValue('background'),
                              backgroundPriority: rule.style.getPropertyPriority('background-color') || rule.style.getPropertyPriority('background'),
                            });
                          } catch {}
                        }
                        if (rule.cssRules) visit(rule.cssRules);
                      }
                    };
                    for (const sheet of Array.from(document.styleSheets)) { try { visit(sheet.cssRules); } catch {} }
                    return found.slice(-18);
                  };
                  for (const selector of selectors) {
                    for (const element of Array.from(document.querySelectorAll(selector)).slice(0, 3)) {
                      const style = getComputedStyle(element);
                      const parent = element.parentElement ? getComputedStyle(element.parentElement) : null;
                      matches.push({
                        selector, classes: element.className?.toString?.() ?? '',
                        text: element.textContent?.trim?.().slice(0, 90) ?? '',
                        color: style.color, background: style.backgroundColor,
                        opacity: style.opacity, filter: style.filter,
                        parentColor: parent?.color ?? null, parentBackground: parent?.backgroundColor ?? null,
                        rules: readRules(element),
                      });
                    }
                  }
                  return matches;
                });
                failures.push({ route: route + ' [dark + high contrast] diagnostic', viewport, elements: contrastDiagnostics });
                failures.push({ route: route + ' [dark + high contrast]', viewport, violations: combinedAxe.violations.map(v => ({ id: v.id, impact: v.impact, description: v.description, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })) });
              }
            }
            await darkToggle.click();
            await page.waitForTimeout(250);
            const contrastOnlyColors = await page.evaluate(() => {
              const root = document.querySelector('.brand-root');
              const style = root ? getComputedStyle(root) : null;
              return {
                body: getComputedStyle(document.body).backgroundColor,
                tenantBackground: style?.backgroundColor ?? null,
                tenantToken: style?.getPropertyValue('--brand-background').trim() ?? null,
                tenantPrimary: style?.getPropertyValue('--brand-primary').trim() ?? null,
              };
            });
            if (contrastOnlyColors.body !== 'rgb(255, 255, 255)') failures.push({ route, viewport, error: `High contrast without dark mode must use the shared light body palette; computed background was ${contrastOnlyColors.body}.` });
            if (contrastOnlyColors.tenantBackground !== null && contrastOnlyColors.tenantBackground !== 'rgb(255, 255, 255)') failures.push({ route, viewport, error: `Light high contrast must apply the same white background inside .brand-root; computed background was ${contrastOnlyColors.tenantBackground}.` });
            if (contrastOnlyColors.tenantToken !== null && !['#fff', '#ffffff'].includes(contrastOnlyColors.tenantToken.toLowerCase())) failures.push({ route, viewport, error: `Light high contrast must override tenant-local background tokens; computed token was ${contrastOnlyColors.tenantToken}.` });
            if (contrastOnlyColors.tenantPrimary !== null && contrastOnlyColors.tenantPrimary.toLowerCase() !== '#17365d') failures.push({ route, viewport, error: `Light high contrast must use the shared BTime primary token inside .brand-root; computed token was ${contrastOnlyColors.tenantPrimary}.` });
            if (viewport.width === 390) {
              const contrastAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
              if (contrastAxe.violations.length) {
                const contrastDiagnostics = await page.evaluate(() => {
                  const selectors = ['.bm-login', '.bm-button', '.bm-contact-legal', '.brand-root footer a.transition', '[data-customer-appointment-manager="true"] .text-primary', '[data-customer-appointment-manager="true"] .border-red-200', '[data-seller-dashboard="true"] .seller-dashboard-tabs button'];
                  const output = [];
                  const visitRules = (rules, element, found) => {
                    if (!rules) return;
                    for (const rule of Array.from(rules)) {
                      if (rule.selectorText) { try { if (element.matches(rule.selectorText)) found.push({ selector: rule.selectorText, color: rule.style.getPropertyValue('color'), colorPriority: rule.style.getPropertyPriority('color'), background: rule.style.getPropertyValue('background-color') || rule.style.getPropertyValue('background'), backgroundPriority: rule.style.getPropertyPriority('background-color') || rule.style.getPropertyPriority('background') }); } catch {} }
                      if (rule.cssRules) visitRules(rule.cssRules, element, found);
                    }
                  };
                  for (const selector of selectors) for (const element of Array.from(document.querySelectorAll(selector)).slice(0, 3)) {
                    const style = getComputedStyle(element), found = [];
                    for (const sheet of Array.from(document.styleSheets)) { try { visitRules(sheet.cssRules, element, found); } catch {} }
                    output.push({ selector, classes: element.className?.toString?.() ?? '', text: element.textContent?.trim?.().slice(0, 90) ?? '', color: style.color, background: style.backgroundColor, opacity: style.opacity, rules: found.slice(-18) });
                  }
                  return output;
                });
                failures.push({ route: route + ' [high contrast] diagnostic', viewport, elements: contrastDiagnostics });
                failures.push({ route: route + ' [high contrast]', viewport, violations: contrastAxe.violations.map(v => ({ id: v.id, impact: v.impact, description: v.description, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })) });
              }
            }
            await contrastToggle.click();
            const darkDisabled = await page.evaluate(() => !document.documentElement.classList.contains('a11y-dark') && !document.documentElement.classList.contains('a11y-contrast'));
            if (!darkDisabled) failures.push({ route, viewport, error: 'Dark and high-contrast preferences must both be reversible on every route.' });

            const readableFontToggle = accessibilityPanel.getByRole('button').filter({ hasText: /גופן קריא|Readable font|Удобный для чтения шрифт/ }).first();
            await readableFontToggle.click();
            const readableFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
            if (!/^Arial/i.test(readableFont)) failures.push({ route, viewport, error: `Readable-font preference must apply globally; computed font was ${readableFont}.` });
            await readableFontToggle.click();

            const spacingToggle = accessibilityPanel.getByRole('button').filter({ hasText: /הגדלת רווח בין שורות|Increase line spacing|Увеличить межстрочный интервал/ }).first();
            await spacingToggle.click();
            const lineHeightRatio = await page.evaluate(() => {
              const style = getComputedStyle(document.body);
              return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
            });
            if (lineHeightRatio < 1.8) failures.push({ route, viewport, error: `Line-spacing preference must apply globally; computed line-height ratio was ${lineHeightRatio}.` });
            await spacingToggle.click();

            const increaseText = accessibilityPanel.getByRole('button', { name: /הגדלת טקסט|Increase text size|Увеличить текст/ }).first();
            const decreaseText = accessibilityPanel.getByRole('button', { name: /הקטנת טקסט|Decrease text size|Уменьшить текст/ }).first();
            const fontSizeBefore = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
            await increaseText.click();
            const fontSizeAfter = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
            if (fontSizeAfter <= fontSizeBefore) failures.push({ route, viewport, error: 'Text-size preference must increase the root font size on every route.' });
            await decreaseText.click();
            const fontSizeRestored = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
            if (fontSizeRestored !== fontSizeBefore) failures.push({ route, viewport, error: 'Text-size preference must return to its previous size after reversing the change.' });
          }
          await accessibilityTrigger.click();
          await accessibilityPanel.waitFor({ state: 'hidden', timeout: 5000 });
        }
        if (route === '/manage/' + managementToken) {
          await page.locator('[data-seller-dashboard="true"]').waitFor({ state: 'visible', timeout: 10000 });
          await page.getByRole('heading', { name: 'A11y Demo Business' }).waitFor({ state: 'visible', timeout: 10000 });
          if (viewport.width > 760) {
            const desktopTabs = page.locator('.seller-dashboard-tabs').nth(1);
            const panelNames = ['יומן תורים', 'פניות', 'רשימת המתנה', 'ביקורות', 'מוצרים', 'גלריה', 'שעות', 'פרטי העסק', 'עיצוב האתר', 'מסמכי האתר', 'התראות'];
            for (const panelName of panelNames) {
              const panelTab = desktopTabs.getByRole('button', { name: panelName, exact: true });
              await panelTab.click();
              await page.waitForTimeout(150);
              const panelResults = await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
                .analyze();
              if (panelResults.violations.length) {
                failures.push({
                  route: route + ' [' + panelName + ']',
                  viewport,
                  violations: panelResults.violations.map((violation) => ({
                    id: violation.id,
                    impact: violation.impact,
                    description: violation.description,
                    nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })),
                  })),
                });
              }
            }
          }
        } else {
          await page.locator('main').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
        }
        if (route.startsWith('/biz/a11y-demo?manage=')) {
          await page.locator('[data-customer-appointment-manager="true"]').first().waitFor({ state: 'visible', timeout: 10000 });
          await page.getByRole('heading', { name: 'פרטי התור שלך' }).first().waitFor({ state: 'visible', timeout: 10000 });
          await page.locator('[data-appointment-summary="true"]').first().waitFor({ state: 'visible', timeout: 10000 });
        }
        if (route === '/platform-admin/content') {
          await page.getByRole('heading', { name: 'תוכן ותקשורת' }).waitFor({ state: 'visible', timeout: 10000 });
        }
        if (route === '/platform-admin/communication-queue') {
          await page.getByRole('button', { name: 'חיפוש בתור' }).click();
          await page.locator('.btime-feedback-toast[role="alert"]').waitFor({ state: 'visible', timeout: 5000 });
        }
        if (route === '/biz/a11y-demo') {
          const storefrontLanguageSelect = page.locator('.storefront-language-switcher select').first();
          const languagePill = page.locator('.storefront-language-switcher').first();
          await storefrontLanguageSelect.selectOption('en');
          const englishPillBox = await languagePill.boundingBox();
          if (!englishPillBox || englishPillBox.x + englishPillBox.width > viewport.width / 2) {
            failures.push({ route, viewport, error: 'The storefront language pill must stay on the physical left side in English.' });
          }
          await page.locator('[data-accessibility-toolbar-trigger="true"]').click();
          let toolbarDialog = page.getByRole('dialog');
          await toolbarDialog.waitFor({ state: 'visible', timeout: 5000 });
          if (!(await toolbarDialog.getByRole('button', { name: /Dark appearance/ }).isVisible().catch(() => false))) {
            failures.push({ route, viewport, error: 'The single shared toolbar must translate its controls with the active storefront language.' });
          }
          await page.locator('[data-accessibility-toolbar-trigger="true"]').click();
          await storefrontLanguageSelect.selectOption('he');
          const hebrewPillBox = await languagePill.boundingBox();
          if (!hebrewPillBox || hebrewPillBox.x + hebrewPillBox.width > viewport.width / 2) {
            failures.push({ route, viewport, error: 'The storefront language pill must stay on the physical left side in Hebrew too.' });
          }
          const accessibilityTrigger = page.locator('[data-accessibility-toolbar-trigger="true"]').first();
          await accessibilityTrigger.click();
          const accessibilityPanel = page.getByRole('dialog');
          await accessibilityPanel.waitFor({ state: 'visible', timeout: 5000 });
          if (!(await accessibilityPanel.evaluate((element) => element.contains(document.activeElement)))) {
            failures.push({ route, viewport, error: 'Accessibility panel should move focus into the panel when opened.' });
          }
        }
        if (route === '/login') {
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.locator('#account-email').fill('a11y@example.invalid');
          await page.locator('#account-password').fill('test-pass-123');
          await page.locator('form button[type="submit"]').click();
          await page.locator('.btime-loading-overlay').waitFor({ state: 'visible', timeout: 3000 });
          const handDurationMs = await page.locator('.btime-loading-clock-hand').evaluate((element) => {
            const duration = getComputedStyle(element).animationDuration.split(',')[0].trim();
            const value = Number.parseFloat(duration);
            return duration.endsWith('ms') ? value : value * 1000;
          });
          if (handDurationMs > 0.01) failures.push({ route, viewport, error: 'Loading animation should respect reduced-motion preferences.' });
          await page.locator('form p[role="alert"]').waitFor({ state: 'visible', timeout: 5000 });
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          loginAsUnverified = true;
          await page.locator('#account-email').fill('a11y@example.invalid');
          await page.locator('#account-password').fill('test-pass-123');
          await page.locator('form button[type="submit"]').click();
          await page.getByRole('button', { name: 'שליחת קישור אימות חדש' }).waitFor({ state: 'visible', timeout: 5000 });
          await page.getByRole('button', { name: 'שליחת קישור אימות חדש' }).click();
          await page.waitForTimeout(300);
          if (await page.locator('.btime-loading-overlay').count()) {
            failures.push({ route, viewport, error: 'Resending email verification is an in-page action and must not show the full-screen loading overlay.' });
          }
          await page.getByRole('status').waitFor({ state: 'visible', timeout: 5000 });
          loginAsUnverified = false;
        }
        if (route === '/account') {
          await page.getByRole('button', { name: 'התנתקות' }).waitFor({ state: 'visible', timeout: 10000 });
        }
        if (route === '/account') {
          const savePreferences = page.getByRole('button', { name: 'שמירת העדפות' });
          await savePreferences.click();
          await page.getByRole('status').last().waitFor({ state: 'visible', timeout: 5000 });
          failConsentSave = true;
          await savePreferences.click();
          await page.locator('.btime-feedback-toast[role="alert"]').waitFor({ state: 'visible', timeout: 5000 });
          failConsentSave = false;
        }
        if (route === '/') {
          const headerOrder = await page.evaluate(() => {
            const login = document.querySelector('.bm-header .bm-login');
            const language = document.querySelector('.bm-header .bm-language-switcher');
            return Boolean(login && language && (login.compareDocumentPosition(language) & Node.DOCUMENT_POSITION_FOLLOWING));
          });
          if (!headerOrder) failures.push({ route, viewport, error: 'Homepage login should appear before the language selector.' });
          if (viewport.width <= 760) {
            const headerOverflows = await page.locator('.bm-header-inner').evaluate((element) => element.scrollWidth > element.clientWidth);
            if (headerOverflows) failures.push({ route, viewport, error: 'Homepage header should not overflow horizontally on mobile.' });
          }

          const languageSelect = page.locator('.bm-header .bm-language-switcher select');
          if (await languageSelect.count()) {
            await languageSelect.click();
            await page.keyboard.press('Escape');
            const touchFocusVisible = await languageSelect.evaluate((element) => element.matches(':focus-visible'));
            if (viewport.width <= 760 && touchFocusVisible) {
              failures.push({ route, viewport, error: 'Touch interaction should not leave the language selector visually focused after its menu closes.' });
            }
            await languageSelect.evaluate((element) => element.blur());

            await page.locator('.bm-header .bm-brand').first().focus();
            let keyboardFocusVisible = false;
            for (let tab = 0; tab < 10; tab += 1) {
              await page.keyboard.press('Tab');
              const isLanguageFocused = await languageSelect.evaluate((element) => element === document.activeElement);
              if (isLanguageFocused) {
                keyboardFocusVisible = await languageSelect.evaluate((element) => element.matches(':focus-visible'));
                break;
              }
            }
            if (!keyboardFocusVisible) {
              failures.push({ route, viewport, error: 'Keyboard focus must remain visibly indicated on the language selector.' });
            }
            await languageSelect.evaluate((element) => element.blur());
          }

          await page.locator('.bm-hero-carousel-slide').nth(1).waitFor({ state: 'attached', timeout: 5000 });
          const arrowButtons = page.locator('.bm-hero-carousel-controls > button:not(.bm-hero-dot)');
          const arrowCount = await arrowButtons.count();
          if (arrowCount !== 2) failures.push({ route, viewport, error: `Expected two real Hero carousel arrow buttons; found ${arrowCount}.` });
          const arrowDisplays = await arrowButtons.evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).display));
          const arrowsHidden = arrowDisplays.every((display) => display === 'none');
          const arrowsVisible = arrowDisplays.every((display) => display !== 'none');
          if (viewport.width <= 760 && !arrowsHidden) {
            failures.push({ route, viewport, error: 'Hero carousel arrow buttons should be hidden on mobile.' });
          }
          if (viewport.width > 760 && !arrowsVisible) {
            failures.push({ route, viewport, error: 'Hero carousel arrow buttons should remain visible on desktop.' });
          }
        }
        if (route === '/' && await page.locator('.bm-hero-carousel-slide').count() > 0) {
          const firstSlide = page.locator('.bm-hero-carousel-slide').first();
          await firstSlide.click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor({ state: 'visible' });
          const closeButton = dialog.getByRole('button');
          if (!(await closeButton.evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Image dialog should move keyboard focus to its close button.' });
          }
          await page.keyboard.press('Tab');
          if (!(await closeButton.evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Image dialog should keep keyboard focus within its controls.' });
          }
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          if (!(await firstSlide.evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Image dialog should restore focus to the image that opened it.' });
          }
        }
        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        if (results.violations.length) {
          failures.push({
            route,
            viewport,
            violations: results.violations.map((violation) => ({
              id: violation.id,
              impact: violation.impact,
              description: violation.description,
              nodes: violation.nodes.map((node) => ({
                target: node.target,
                html: node.html,
                summary: node.failureSummary,
              })),
            })),
          });
        }
        if (route === '/account') {
          const closeFeedback = page.getByRole('button', { name: 'סגירת הודעה' }).first();
          await closeFeedback.click();
          await page.locator('.btime-feedback-toast').waitFor({ state: 'hidden', timeout: 3000 });
          if (!(await page.getByRole('button', { name: 'שמירת העדפות' }).evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Dismissing feedback should restore focus to the triggering action.' });
          }
        }
        if (route === '/account') {
          await page.getByRole('button', { name: 'התנתקות' }).click();
          await page.locator('.btime-loading-overlay').waitFor({ state: 'visible', timeout: 3000 });
          await page.waitForFunction(() => window.location.pathname === '/login', null, { timeout: 15000 });
        }
        if (route === '/biz/a11y-demo') {
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 3000 });
          if (!(await page.locator('[data-accessibility-toolbar-trigger="true"]').first().evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Closing the accessibility panel should restore focus to its trigger.' });
          }
        }
        if (route === '/manage/' + managementToken && viewport.width > 760) {
          const sellerDashboard = page.locator('[data-seller-dashboard="true"]').first();
          try {
            await sellerDashboard.waitFor({ state: 'visible', timeout: 15000 });
          } catch (error) {
            const diagnostic = await page.evaluate(() => ({
              href: location.href,
              title: document.title,
              bodyText: document.body.innerText.slice(0, 1200),
              dashboardCount: document.querySelectorAll('[data-seller-dashboard="true"]').length,
            }));
            failures.push({ route, viewport, error: 'Seller dashboard did not render: ' + JSON.stringify(diagnostic) + '; ' + String(error) });
            continue;
          }
          const navigationToggle = sellerDashboard.locator('button[aria-controls="seller-navigation-menu"]');
          await navigationToggle.waitFor({ state: 'visible', timeout: 10000 });
          await navigationToggle.click();
          await page.locator('#seller-navigation-menu').waitFor({ state: 'visible', timeout: 5000 });
          const logoutButton = page.locator('#seller-navigation-menu > button').last();
          await logoutButton.waitFor({ state: 'visible', timeout: 10000 });
          await logoutButton.click();
          await page.locator('.btime-loading-overlay').waitFor({ state: 'visible', timeout: 3000 });
          await page.waitForFunction(() => window.location.pathname === '/login', null, { timeout: 15000 });
        }
      }
    }
  } finally {
    await browser.close();
  }

  if (failures.length) {
    process.stderr.write(JSON.stringify(failures, null, 2) + '\n');
    process.exitCode = 1;
  } else {
    process.stdout.write(`axe accessibility scan passed for ${routes.length} BTime frontend routes at mobile and desktop widths.\n`);
  }
})();
