import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * system_3 #14329, UX walk of 2026-12-14 AM.5 (design ack c91835).
 *
 * - A member refusal draws the registry's "disabled" glyph ⊘, not the inbox
 *   that means "nothing here yet", and offers "← Member", a 44px link back
 *   to the index. The words stay as they were, and Invoices keeps its one
 *   heading with no second line (#12296 ruling 1).
 * - On a phone, "Try again" on a failed read is at least 44px tall.
 *
 * Every /api call is answered here; a catch-all is registered first. Every
 * name and value is invented.
 */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const forbid = (route: Route) => json(route, 403, { error: { code: 'forbidden', message: 'forbidden' } });

const REFUSALS: { name: string; path: string; user: string; api?: RegExp; words: string[] }[] = [
  { name: 'Jobs', path: '/member/personal/jobs', user: 'jenny', api: /\/api\/jobs/, words: ['This app belongs to another account', 'Only its owner and an administrator can open it.'] },
  { name: 'Ludde', path: '/member/personal/ludde-analytics', user: 'jenny', api: /\/api\/data_models\/ludde_feeding_times/, words: ['This app belongs to another account', 'Only its owner and an administrator can open it.'] },
  { name: 'Den Stökiga Väggen', path: '/member/personal/30-year-gift', user: 'e2e_member', words: ['Den här appen tillhör ett annat konto', 'Bara ägaren och en administratör kan öppna den.'] },
  { name: 'Pappas pushups', path: '/member/personal/pappas-pushups', user: 'jenny', api: /\/api\/pushups\//, words: ['Den här appen tillhör ett annat konto', 'Bara ägaren och en administratör kan öppna den.'] },
  { name: 'Pappas sit-ups', path: '/member/personal/pappas-sit-ups', user: 'jenny', api: /\/api\/situps\//, words: ['Den här appen tillhör ett annat konto', 'Bara ägaren och en administratör kan öppna den.'] },
  { name: 'Invoices', path: '/member/personal/invoicing', user: 'robert', api: /\/api\/invoicing\//, words: ['The Invoices app is not available to your account'] },
];

async function open(page: Page, path: string, user: string, api?: RegExp, answer: (r: Route) => unknown = forbid) {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  if (api) await page.route(api, answer);
  await seedTrustedSessionAs(page, user);
  await page.goto(path);
  await dismissMobileSidebarIfPresent(page);
}

for (const width of [390, 1440]) {
  test.describe(`AM.5 at ${width}`, () => {
    test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: width === 390 ? 844 : 900 }));

    for (const r of REFUSALS) {
      test(`${r.name}: the refusal glyph, its own words, and "← Member"`, async ({ page }) => {
        await open(page, r.path, r.user, r.api);
        const refusal = page.getByTestId('read-state-refused');
        await expect(refusal).toHaveCount(1);
        for (const w of r.words) await expect(refusal).toContainText(w);
        await expect(refusal.getByTestId('read-state-refused-glyph')).toHaveText('⊘');
        // The inbox drawing is the "nothing here yet" glyph; a refusal has none.
        await expect(refusal.locator('.empty-state__icon svg')).toHaveCount(0);
        if (r.name === 'Invoices') await expect(refusal.locator('.empty-state__message')).toHaveCount(0);
        const back = refusal.getByTestId('read-state-back');
        await expect(back).toHaveText(/^←?\s*Member$/);
        await expect(back).toHaveAttribute('href', '/member');
        expect((await back.boundingBox())!.height, 'a 44px target').toBeGreaterThanOrEqual(44);
        await expect(page.getByTestId('read-state-retry')).toHaveCount(0);
      });
    }

    test('"← Member" takes the reader to Member', async ({ page }) => {
      await open(page, '/member/personal/jobs', 'jenny', /\/api\/jobs/);
      await page.getByTestId('read-state-back').click();
      await expect(page).toHaveURL(/\/member$/);
    });
  });
}

test.describe('AM.5: "Try again" on a phone', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  for (const [name, path, api] of [
    ['Translator', '/member/shared/translator', /\/api\/translator\/languages$/],
    ['Jobs', '/member/personal/jobs', /\/api\/jobs/],
  ] as const) {
    test(`${name}: 44px tall at 390, the small button at 1440`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, path, 'vinoly', api, (route) => json(route, 502, {}));
      const retry = page.getByTestId('read-state-retry');
      await expect(retry).toBeVisible();
      expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(async () => (await retry.boundingBox())!.height).toBeLessThan(44);
    });
  }
});
