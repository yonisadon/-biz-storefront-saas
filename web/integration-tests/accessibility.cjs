const routes = [
  '/',
  '/register',
  '/login',
  '/account',
  '/forgot-password',
  '/reset-password?token=integration-test-token',
  '/verify-email?token=integration-test-token',
  '/platform-legal',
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
        if (route === '/' && viewport.width <= 760) {
          const arrows = page.locator('.bm-hero-carousel-controls > button:not(.bm-hero-dot)');
          for (let index = 0; index < await arrows.count(); index += 1) {
            if (await arrows.nth(index).isVisible()) {
              failures.push({ route, viewport, error: 'Hero carousel arrow controls should be hidden on mobile.' });
            }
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
      }
    }
  } finally {
    await browser.close();
  }

  if (failures.length) {
    process.stderr.write(JSON.stringify(failures, null, 2) + '\n');
    process.exitCode = 1;
  } else {
    process.stdout.write(`axe accessibility scan passed for ${routes.length} platform routes at mobile and desktop widths.\n`);
  }
})();
