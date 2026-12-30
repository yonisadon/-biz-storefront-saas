const routes = [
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
  '/platform-admin',
  '/platform-admin/retention',
  '/platform-admin/communication-inventory',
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
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        const response = await page.goto(`http://localhost:3000${route}`, { waitUntil: 'domcontentloaded' });
        if (!response || response.status() >= 500) {
          failures.push({ route, viewport, error: `page returned HTTP ${response?.status() ?? 'no response'}` });
          continue;
        }
        await page.locator('main').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
        const toolbar = page.locator('.storefront-accessibility-toolbar');
        if (!(await toolbar.count()) || !(await toolbar.first().isVisible())) {
          failures.push({ route, viewport, error: 'mandatory accessibility toolbar is missing or not visible' });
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
      }
    }
  } finally {
    await browser.close();
  }

  if (failures.length) {
    process.stderr.write(JSON.stringify(failures, null, 2) + '\n');
    process.exitCode = 1;
  } else {
    process.stdout.write(`axe accessibility scan and mandatory toolbar presence passed for ${routes.length} platform routes at mobile and desktop widths.\n`);
  }
})();
