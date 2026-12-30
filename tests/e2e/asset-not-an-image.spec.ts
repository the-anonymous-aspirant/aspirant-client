import { test, expect, type Page, type Locator } from '@playwright/test';
import {
  seedViewerSession,
  dismissMobileSidebarIfPresent,
  openMobileSidebarIfPresent,
} from './helpers/mockBackend';

/**
 * system_3 #15234 (from #15199, design ack c99507). `AssetManager.getAsset`
 * turns any 2xx from /api/fetch-object/ into a blob URL, whatever the bytes
 * are. An HTML error page, an empty body or a damaged file therefore reached a
 * nav icon's or a hub tile's <img>, which had no error handler, and the browser
 * drew its broken-image mark in the amber box.
 *
 * Here every asset answers 200 with bytes that are not an image. A decode
 * failure lands where a missing image already lands:
 * - a nav link shows its registry glyph (§1.4, #14329);
 * - a hub tile shows the generic `default` image, and when that does not draw
 *   either, the closed-up placeholder (#10999).
 *
 * `missing-icon-neutral-placeholder.spec.ts` covers the 404 path.
 */

const DEFAULT_HASH = 'babd3aeb9544a9d3e623757494942d70';
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

/** Every asset is 200 text/plain; with `defaultDraws`, the generic image is a real PNG. */
async function assetsAreNotImages(page: Page, { defaultDraws = false } = {}): Promise<void> {
  await page.route(/\/api\/fetch-object\//, (route) => {
    if (defaultDraws && route.request().url().includes(DEFAULT_HASH)) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
    }
    return route.fulfill({ status: 200, contentType: 'text/plain', body: 'not an image' });
  });
}

async function open(
  page: Page,
  theme: 'light' | 'dark',
  width: number,
  path: string
): Promise<void> {
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.goto(path);
}

/** <img>s under `scope` the browser has finished with but could not draw: the broken-image mark. */
async function brokenImages(scope: Locator): Promise<string[]> {
  await expect
    .poll(() =>
      scope
        .locator('img')
        .evaluateAll((imgs) => imgs.filter((i) => !(i as HTMLImageElement).complete).length)
    )
    .toBe(0);
  return scope
    .locator('img')
    .evaluateAll((imgs) =>
      imgs
        .filter((i) => (i as HTMLImageElement).naturalWidth === 0)
        .map((i) => i.className || i.getAttribute('alt') || 'img')
    );
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [390, 1440]) {
    test.describe(`#15234 ${theme} at ${width}px: an asset that is not an image`, () => {
      test('every nav link shows its glyph, not the broken-image mark', async ({ page }) => {
        await assetsAreNotImages(page);
        await open(page, theme, width, '/');
        if (width === 390) await openMobileSidebarIfPresent(page);
        else await dismissMobileSidebarIfPresent(page);

        const nav = page.locator('.nav-links');
        const links = nav.locator('a');
        await expect(links.first()).toBeVisible();
        // Polled: the image arrives, fails to decode, and only then gives way.
        await expect
          .poll(() => nav.locator('[data-test="sidebar-glyph"]').count())
          .toBe(await links.count());
        expect(await brokenImages(nav), 'nav images left broken').toEqual([]);
        await expect(nav.locator('img')).toHaveCount(0);
        await expect(nav.locator('.sidebar-image.error')).toHaveCount(0);
      });

      test('a hub tile whose image does not draw shows the generic image', async ({ page }) => {
        await assetsAreNotImages(page, { defaultDraws: true });
        await seedViewerSession(page);
        await open(page, theme, width, '/quizzes');
        await dismissMobileSidebarIfPresent(page);

        const cards = page.locator('.quiz-list .application-card');
        await expect(cards.first()).toBeVisible();
        const n = await cards.count();
        await expect
          .poll(() => cards.locator('img.app-image').count(), {
            message: 'every tile has an image',
          })
          .toBe(n);
        expect(await brokenImages(cards.first().locator('..')), 'tile images left broken').toEqual(
          []
        );
        await expect(cards.locator('.app-image-placeholder')).toHaveCount(0);
      });

      test('when the generic image does not draw either, the tile closes up', async ({ page }) => {
        await assetsAreNotImages(page);
        await seedViewerSession(page);
        await open(page, theme, width, '/quizzes');
        await dismissMobileSidebarIfPresent(page);

        const cards = page.locator('.quiz-list .application-card');
        await expect(cards.first()).toBeVisible();
        const n = await cards.count();
        await expect.poll(() => cards.locator('.app-image-placeholder').count()).toBe(n);
        await expect(cards.locator('img')).toHaveCount(0);
        const box = await cards.first().locator('.app-image-placeholder').boundingBox();
        expect(box?.height ?? -1, 'the empty box reserves no height').toBe(0);
      });
    });
  }
}
