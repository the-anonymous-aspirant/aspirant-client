import { test, expect, type Page } from '@playwright/test';
import { seedAdminSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Every application page's header sits in one place (system_3 #12885, UX
 *  walk 2026-11-29 AG-4). Three pages padded inside the app's own gutter, so
 *  their title moved: the timeline quizzes (12px at 390, 24px at 1440), Flappy
 *  Duo (4px, 24px) and Easter Egg Hunt (12px beside, 24px above). Each title
 *  is measured against Game Center's, the hub that lists the games.
 *
 *  Also (design ack c82681 on #12885): no colour emoji on the timeline quiz
 *  when the asset library has no icons, Constellations' tagline is the same
 *  size as every other, Emotional Excellence's storage line reads correctly,
 *  and a hint describes its field instead of showing a sample value
 *  (§3.154 Decision 4).
 *
 *  Every /api call answers 404: the header does not wait on data. */

const PAGES = [
  '/applications/emotional-excellence',
  '/applications/qr-generator',
  '/applications/constellations',
  '/quizzes/rbguesser',
  '/quizzes/sql',
  '/quizzes/timeline-tech',
  '/quizzes/timeline-people',
  '/quizzes/timeline-conflicts',
  '/games/wordweaver',
  '/games/flappyduo',
  '/games/easter-hunt',
];

async function open(page: Page, path: string) {
  await page.goto(path);
  await dismissMobileSidebarIfPresent(page);
  const title = page.locator('[data-test="application-title"]');
  await expect(title).toBeVisible();
  return title.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top + window.scrollY) };
  });
}

test.describe('#12885 one header place for every application page', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test.beforeEach(async ({ page }) => {
    await page.route(/\/api\//, (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"x"}}' })
    );
    await seedAdminSession(page);
  });

  for (const width of [390, 1440]) {
    test(`at ${width}px every title sits where Game Center's does`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const hub = await open(page, '/applications/games');
      const off: Array<{ path: string; left: number; top: number }> = [];
      for (const path of PAGES) {
        const at = await open(page, path);
        if (at.left !== hub.left || at.top !== hub.top) off.push({ path, ...at });
      }
      expect(off, `titles not at Game Center's ${hub.left},${hub.top}`).toEqual([]);
    });
  }

  test("Constellations' tagline is the size every application tagline is", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const size = async (path: string) => {
      await page.goto(path);
      await dismissMobileSidebarIfPresent(page);
      const sub = page.locator('.page-subtitle').first();
      await expect(sub).toBeVisible();
      return sub.evaluate((el) => getComputedStyle(el).fontSize);
    };
    expect(await size('/applications/constellations')).toBe(await size('/applications/qr-generator'));
  });

  test('the timeline quiz draws no colour emoji when the asset library has no icons', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/quizzes/timeline-tech');
    await expect(page.locator('.mode-btn')).toHaveCount(2);
    await expect(page.locator('.mode-icon')).toHaveCount(0);
    const text = await page.locator('.timeline-game').innerText();
    expect(text.match(/\p{Extended_Pictographic}/gu) ?? []).toEqual([]);
  });

  test("Emotional Excellence says where its results are kept, in plain words", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/applications/emotional-excellence');
    await expect(
      page.getByText("Your results are stored as JSON in your browser's storage and are never sent anywhere.")
    ).toBeVisible();
  });

  test('a hint describes its field, never a sample value', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/applications/qr-generator');
    await expect(page.getByPlaceholder('A link or any text', { exact: true })).toBeVisible();
    await open(page, '/applications/constellations');
    await expect(page.getByPlaceholder('Shown to other players', { exact: true })).toBeVisible();
  });
});
