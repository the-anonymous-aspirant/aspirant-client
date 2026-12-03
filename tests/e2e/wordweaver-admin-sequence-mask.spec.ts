import { test, expect, type Page } from '@playwright/test';
import { seedAdminSession, seedTrustedSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * WordWeaver: the day's letter sequence is masked at rest on the admin's play
 * page (system_3 #12882, UX walk AG-2; design_conventions §3.181 Decision 3).
 *
 * The "Admin Visualization" panel under the board showed the whole sequence,
 * the day's answer, to the admin who plays, and to anyone watching the screen.
 * It now reads ••••• until one "Show sequence" checkbox is ticked, and the
 * checkbox starts off on every load. The mask guards against reading over a
 * shoulder; the panel renders for an admin only, as before.
 */

// The sound files and the leaderboard, as wordweaver-phone-how-to-play.spec.ts
// answers them, so the page does not run on a burst of failed requests.
async function mocks(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/fetch-object/'),
    (route) => route.fulfill({ status: 200, contentType: 'audio/mpeg', body: Buffer.alloc(0) }),
  );
  await page.route(
    (url) => url.pathname === '/api/games/scores',
    (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) }),
  );
}

async function open(page: Page, width: number, role: 'admin' | 'member'): Promise<void> {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  if (role === 'admin') await seedAdminSession(page);
  else await seedTrustedSession(page);
  await mocks(page);
  await page.goto('/games/wordweaver');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('h1', { hasText: 'WordWeaver' })).toBeVisible();
}

// A run of single capital letters joined by ", ": the shape the sequence takes.
const SEQUENCE = /\b[A-Z](, [A-Z]){4,}\b/;

for (const width of [390, 1440]) {
  test.describe(`#12882 at ${width}px`, () => {
    test('at rest the sequence reads ••••• and one Show sequence checkbox is off', async ({ page }) => {
      await open(page, width, 'admin');
      const panel = page.locator('.admin-visualization');
      await expect(panel).toBeVisible();
      const shown = panel.locator('[data-test="wordweaver-show-sequence"]');
      await expect(page.getByRole('checkbox', { name: 'Show sequence' })).toHaveCount(1);
      await expect(page.getByRole('checkbox', { name: 'Show sequence' })).not.toBeChecked();
      await expect(shown).toHaveCount(1);
      const value = panel.locator('[data-test="wordweaver-sequence"]');
      await expect(value).toHaveText('•••••');
      await expect(value.locator('[aria-label="Hidden"]')).toHaveCount(1);
      expect(await panel.innerText()).not.toMatch(SEQUENCE);
    });

    test('ticking it shows the whole sequence, and a reload masks it again', async ({ page }) => {
      await open(page, width, 'admin');
      const box = page.getByRole('checkbox', { name: 'Show sequence' });
      await box.check();
      const value = page.locator('[data-test="wordweaver-sequence"]');
      await expect(value).toHaveText(SEQUENCE);
      // Unticking masks it again.
      await box.uncheck();
      await expect(value).toHaveText('•••••');
      // Nothing keeps it shown across a load.
      await box.check();
      await expect(value).toHaveText(SEQUENCE);
      await page.reload();
      await expect(page.locator('h1', { hasText: 'WordWeaver' })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: 'Show sequence' })).not.toBeChecked();
      await expect(page.locator('[data-test="wordweaver-sequence"]')).toHaveText('•••••');
    });

    test('a member sees no admin panel and no sequence', async ({ page }) => {
      await open(page, width, 'member');
      await expect(page.locator('.admin-visualization')).toHaveCount(0);
      expect(await page.locator('#wordweaver').innerText()).not.toMatch(SEQUENCE);
    });
  });
}
