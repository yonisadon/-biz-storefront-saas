const managementToken = 'a'.repeat(43);
const routes = [
  '/',
  '/register',
  '/login',
  '/account',
  '/forgot-password',
  '/reset-password?token=integration-test-token',
  '/verify-email?token=integration-test-token',
  '/platform-legal',
  '/biz/a11y-demo',
  '/platform-admin',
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
    const context = await browser.newContext();
    const page = await context.newPage();
    let activePath = '';
    let failConsentSave = false;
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
      body: JSON.stringify({ channels: { sms: { entitled: false, available: false, remaining_units: 0 } } }),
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
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'login_failed' }) });
    });
    await page.route('**/api/auth/logout', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/auth/notifications', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notifications: [] }) }));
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
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        activePath = route.split('?')[0];
        const response = await page.goto(`http://localhost:3000${route}`, { waitUntil: 'domcontentloaded' });
        if (!response || response.status() >= 500) {
          failures.push({ route, viewport, error: `page returned HTTP ${response?.status() ?? 'no response'}` });
          continue;
        }
        if (route === '/manage/' + managementToken) {
          await page.locator('[data-seller-dashboard="true"]').waitFor({ state: 'visible', timeout: 10000 });
          await page.getByRole('heading', { name: 'A11y Demo Business' }).waitFor({ state: 'visible', timeout: 10000 });
          if (viewport.width > 760) {
            const desktopTabs = page.locator('.seller-dashboard-tabs').nth(1);
            const panelNames = ['פניות', 'רשימת המתנה', 'ביקורות', 'מוצרים', 'גלריה', 'שעות', 'פרטי העסק', 'עיצוב האתר', 'מסמכי האתר', 'התראות'];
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
        if (route === '/platform-admin/communication-queue') {
          await page.getByRole('button', { name: 'חיפוש בתור' }).click();
          await page.getByRole('alert').waitFor({ state: 'visible', timeout: 5000 });
        }
        if (route === '/biz/a11y-demo') {
          const accessibilityTrigger = page.locator('button[aria-haspopup="dialog"]').first();
          await accessibilityTrigger.click();
          const accessibilityPanel = page.getByRole('dialog');
          await accessibilityPanel.waitFor({ state: 'visible', timeout: 5000 });
          if (!(await accessibilityPanel.evaluate((element) => element.contains(document.activeElement)))) {
            failures.push({ route, viewport, error: 'Accessibility panel should move focus into the panel when opened.' });
          }
        }
        if (route === '/login' && viewport.width > 760) {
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
          await page.getByRole('alert').waitFor({ state: 'visible', timeout: 5000 });
          await page.emulateMedia({ reducedMotion: 'no-preference' });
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
          await page.getByRole('alert').waitFor({ state: 'visible', timeout: 5000 });
          failConsentSave = false;
        }
        if (route === '/') {
          const headerOrder = await page.evaluate(() => {
            const login = document.querySelector('.bm-header .bm-login');
            const language = document.querySelector('.bm-header .bm-language-switcher');
            return Boolean(login && language && (login.compareDocumentPosition(language) & Node.DOCUMENT_POSITION_FOLLOWING));
          });
          if (!headerOrder) failures.push({ route, viewport, error: 'Homepage login should appear before the language selector.' });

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

          const arrowDisplays = await page.evaluate(() => {
            const root = document.querySelector('.btime-marketing') ?? document.body;
            const controls = document.createElement('div');
            controls.className = 'bm-hero-carousel-controls';
            const previous = document.createElement('button');
            const next = document.createElement('button');
            controls.append(previous, next);
            root.appendChild(controls);
            const displays = Array.from(controls.querySelectorAll(':scope > button')).map((button) => getComputedStyle(button).display);
            controls.remove();
            return displays;
          });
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
                summary: node.failureSummary,
              })),
            })),
          });
        }
        if (route === '/account') {
          const closeFeedback = page.getByRole('button', { name: 'סגירת הודעה' }).first();
          await closeFeedback.click();
          await page.getByRole('alert').waitFor({ state: 'hidden', timeout: 3000 });
          if (!(await page.getByRole('button', { name: 'שמירת העדפות' }).evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Dismissing feedback should restore focus to the triggering action.' });
          }
        }
        if (route === '/account' && viewport.width > 760) {
          await page.getByRole('button', { name: 'התנתקות' }).click();
          await page.locator('.btime-loading-overlay').waitFor({ state: 'visible', timeout: 3000 });
          await page.waitForURL('**/login', { timeout: 5000 });
        }
        if (route === '/biz/a11y-demo') {
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 3000 });
          if (!(await page.locator('button[aria-haspopup="dialog"]').first().evaluate((element) => element === document.activeElement))) {
            failures.push({ route, viewport, error: 'Closing the accessibility panel should restore focus to its trigger.' });
          }
        }
        if (route === '/manage/' + managementToken && viewport.width > 760) {
          await page.getByRole('button', { name: 'ניווט' }).click();
          await page.getByRole('button', { name: 'התנתקות' }).waitFor({ state: 'visible', timeout: 10000 });
          await page.getByRole('button', { name: 'התנתקות' }).click();
          await page.locator('.btime-loading-overlay').waitFor({ state: 'visible', timeout: 3000 });
          await page.waitForURL('**/login', { timeout: 5000 });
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
