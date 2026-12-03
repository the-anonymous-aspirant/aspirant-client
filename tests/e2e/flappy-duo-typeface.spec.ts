import { test, expect, type Page } from '@playwright/test';
import { dismissMobileSidebarIfPresent, seedViewerSession } from './helpers/mockBackend';

/**
 * Flappy Duo is set in the design system's face (system_3 #12883, UX walk AG-3;
 * design_conventions D10, D6).
 *
 * The page asked for "Press Start 2P", which no page ever loads, so its title,
 * instructions and high scores fell back to the device's own monospace
 * ("Courier New" where it exists) and looked different on every device. It now
 * reads var(--font-family-base), Iosevka, like the other games, as 11-14 AP6
 * (#10982) did for the 404 path and the Bitcoin address.
 */

async function open(page: Page, theme: string, width: number) {
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.route(/\/api\//, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await seedViewerSession(page);
  await page.goto('/games/flappyduo');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('.game-area .bird.player2')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [390, 1440]) {
    test(`every word on the page is set in Iosevka, none asks for a face no page loads (${theme}, ${width}px)`, async ({ page }) => {
      await open(page, theme, width);
      const families = await page.locator('.flappy-duo-container').evaluate((root) => {
        const out: string[] = [];
        for (const el of [root, ...root.querySelectorAll('*')]) {
          const hasText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
          if (hasText) out.push(getComputedStyle(el).fontFamily);
        }
        return out;
      });
      expect(families.length).toBeGreaterThan(3);
      for (const f of families) {
        expect(f).toMatch(/^Iosevka\b/);
        expect(f).not.toMatch(/Press Start 2P|Courier New/);
      }
      // The face the heading asks for is one the page has loaded, at its weight.
      // (document.fonts.check is true for a family with no face at all, so the
      // loaded faces are read instead.)
      const heading = page.locator('.flappy-duo-container').getByRole('heading').first();
      const loaded = await heading.evaluate((el) => {
        const weight = getComputedStyle(el).fontWeight;
        return [...document.fonts].some((f) => /Iosevka/.test(f.family) && f.status === 'loaded' && String(f.weight) === weight);
      });
      expect(loaded).toBe(true);
    });
  }
}
