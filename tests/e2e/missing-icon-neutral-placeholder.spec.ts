import { test, expect, type Page } from '@playwright/test';
import { seedViewerSession, dismissMobileSidebarIfPresent, openMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * UX walk AG7 (system_3 #10999): on the test stack, with no icon asset
 * reachable at all, every sidebar entry showed a solid red status block and
 * the logo slot a solid amber one (D8: status colours mean status). An
 * application-card icon that failed the same way left a reserved, visibly
 * empty 60px box above the card's text.
 *
 * Both failure-fetch helpers 404 every /api/fetch-object/ call, matching
 * `asset-fallback.spec.ts`'s existing "the default is missing too" control.
 */

async function failEveryAssetFetch(page: Page): Promise<void> {
  await page.route(/\/api\/fetch-object\//, (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  );
}

const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const width of [390, 1440]) {
  test.describe(`AG7 at ${width}px`, () => {
    // A failed nav icon now keeps its registry glyph on the drawn tile's own
    // amber ground (system_3 #14329, UX walk AA.5, design ack c91835; §1.4):
    // a glyph, not an empty block, and never a status red. The logo has no
    // glyph and keeps the neutral box.
    test('a failed sidebar icon keeps its glyph, and the stuck logo takes the neutral box, not red or amber', async ({ page }) => {
      await failEveryAssetFetch(page);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto('/');
      if (width === 390) await openMobileSidebarIfPresent(page);
      else await dismissMobileSidebarIfPresent(page);

      const glyphIcon = page.locator('.nav-links [data-test="sidebar-glyph"]').first();
      await expect(glyphIcon).toBeVisible();
      await expect(glyphIcon).not.toBeEmpty();
      await expect(page.locator('.nav-links .sidebar-image.error')).toHaveCount(0);
      const logo = page.locator('.aspiring-hand-logo.logo-failed');
      await expect(logo).toBeVisible();

      // The reference neutral box this task reuses: AspInput's control
      // background, right below in the same sidebar's sign-in form.
      const referenceBox = page.locator('.sidebar input[name="username"]').locator('..');
      await expect(referenceBox).toBeVisible();
      const bg = (el: Element) => getComputedStyle(el).backgroundColor;
      const referenceColor = await referenceBox.evaluate(bg);

      // Poll, never read once: `.aspiring-hand-logo` carries
      // `transition: all var(--transition-layout)` (Sidebar.vue), so the logo
      // FADES from the pending amber to the neutral box. A single read caught it
      // mid-fade and failed main intermittently at 1440 (rgb(252,215,128),
      // rgb(249,244,230), rgb(249,247,243) on three runs; system_3 #11314).
      // The assertion is about where the colour settles, not how fast.
      const amber = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--brand-primary)';
        document.body.appendChild(probe);
        const c = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return c;
      });
      await expect
        .poll(() => glyphIcon.evaluate(bg), { message: "the glyph sits on a drawn tile's amber ground" })
        .toBe(amber);
      await expect
        .poll(() => logo.evaluate(bg), { message: 'stuck logo matches the neutral reference box' })
        .toBe(referenceColor);

      expect(await noSideways(page)).toBeLessThanOrEqual(0);
    });

    test('a card whose icon and the fallback both fail closes up the empty box', async ({ page }) => {
      await failEveryAssetFetch(page);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await seedViewerSession(page);
      await page.goto('/quizzes');
      await dismissMobileSidebarIfPresent(page);

      const card = page.locator('.quiz-list .application-card').first();
      await expect(card).toBeVisible();
      const placeholder = card.locator('.app-image-placeholder');
      await expect(placeholder).toHaveCount(1);
      const box = await placeholder.boundingBox();
      expect(box?.height ?? -1, 'the empty box reserves no height').toBe(0);

      expect(await noSideways(page)).toBeLessThanOrEqual(0);
    });
  });
}
