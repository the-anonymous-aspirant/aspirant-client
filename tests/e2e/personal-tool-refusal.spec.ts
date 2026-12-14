import { test, expect, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedTrustedSessionAs, seedAdminSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** A personal tool refuses a member who is not its owner in words, and draws
 *  nothing else (system_3 #12886, UX walk 2026-11-29 AM-2; D2, D5, S3).
 *
 *  - Den Stökiga Väggen has no server surface, so it showed any member the
 *    puzzle, or an empty grid when its pieces did not load. It now refuses a
 *    non-owner with the words every Swedish personal app uses, and a puzzle
 *    that did not load says so, with a retry.
 *  - Pappas pushups drew its music player above its refusal. The player now
 *    waits for the read and shows only when the page is not refusing.
 *
 *  Every /api call is answered here; a catch-all is registered first. */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// A 1x1 PNG: a puzzle piece the asset store can hand back.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64'
);

// The nine puzzle pieces' asset hashes, read from the asset map so the test
// tells a piece from the shell's own icons, which every page fetches.
const TILE_HASHES = [
  ...readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/asset_manager.js'), 'utf8').matchAll(
    /'gift-tile-\d+': \{ hash: '([0-9a-f]+)'/g
  ),
].map((m) => m[1]);

const REFUSAL = 'Den här appen tillhör ett annat konto';
const REFUSAL_WHY = 'Bara ägaren och en administratör kan öppna den.';

const refused = (page: Page) => page.getByTestId('read-state-refused');
const failed = (page: Page) => page.getByTestId('read-state-failed');
const retry = (page: Page) => page.getByTestId('read-state-retry');
const tiles = (page: Page) => page.locator('.puzzle-tile');
const player = (page: Page) => page.locator('[data-test="pushups-player"]');

async function catchAll(page: Page) {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
}

async function go(page: Page, path: string) {
  await page.goto(path);
  await dismissMobileSidebarIfPresent(page);
}

for (const width of [390, 1440]) {
  test.describe(`#12886 at ${width}px`, () => {
    test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await catchAll(page);
    });

    test('Den Stökiga Väggen refuses a member who is not its owner, and fetches no piece', async ({ page }) => {
      const fetched: string[] = [];
      await page.route(/\/api\/fetch-object\//, (route) => {
        fetched.push(route.request().url());
        return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
      });
      await seedTrustedSessionAs(page, 'e2e_member');
      await go(page, '/member/personal/30-year-gift');

      await expect(page.getByRole('heading', { name: 'Den Stökiga Väggen', level: 1 })).toBeVisible();
      await expect(refused(page)).toContainText(REFUSAL);
      await expect(refused(page)).toContainText(REFUSAL_WHY);
      await expect(retry(page)).toHaveCount(0);
      await expect(page.locator('.puzzle-grid')).toHaveCount(0);
      expect(TILE_HASHES).toHaveLength(9);
      expect(fetched.filter((url) => TILE_HASHES.some((h) => url.endsWith(h)))).toEqual([]);
    });

    for (const who of ['jenny', 'admin'] as const) {
      test(`Den Stökiga Väggen opens for ${who === 'jenny' ? 'its owner' : 'an admin'}`, async ({ page }) => {
        await page.route(/\/api\/fetch-object\//, (route) =>
          route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
        );
        if (who === 'admin') await seedAdminSession(page);
        else await seedTrustedSessionAs(page, 'jenny');
        await go(page, '/member/personal/30-year-gift');

        await expect(tiles(page)).toHaveCount(9);
        await expect(refused(page)).toHaveCount(0);
        // The page is Swedish, and so is a tile's alt: "Bit 3", not "Piece 3"
        // (system_3 #13186).
        const alts = await page.locator('.puzzle-tile img').evaluateAll((els) =>
          els.map((el) => el.getAttribute('alt'))
        );
        expect([...alts].sort()).toEqual(Array.from({ length: 9 }, (_, i) => `Bit ${i + 1}`));
      });
    }

    test("Den Stökiga Väggen says when its pieces did not load, and a retry loads them", async ({ page }) => {
      let serve = false;
      await page.route(/\/api\/fetch-object\//, (route) =>
        serve
          ? route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
          : json(route, 502, { error: { code: 'bad_gateway', message: 'x' } })
      );
      await seedTrustedSessionAs(page, 'jenny');
      await go(page, '/member/personal/30-year-gift');

      await expect(failed(page)).toContainText('Väggen kunde inte laddas');
      await expect(failed(page)).toContainText('Tjänsten bakom sidan är inte igång just nu.');
      await expect(page.locator('.puzzle-grid')).toHaveCount(0);

      serve = true;
      await retry(page).click();
      await expect(tiles(page)).toHaveCount(9);
      await expect(failed(page)).toHaveCount(0);
    });

    test('Den Stökiga Väggen gives a reason when a piece is refused, never a blank line', async ({ page }) => {
      await page.route(/\/api\/fetch-object\//, (route) => json(route, 403, { error: { code: 'forbidden', message: 'x' } }));
      await seedTrustedSessionAs(page, 'jenny');
      await go(page, '/member/personal/30-year-gift');

      await expect(failed(page)).toContainText('Väggen kunde inte laddas');
      await expect(failed(page)).toContainText('Servern svarade med ett fel (403).');
      await expect(refused(page)).toHaveCount(0);
    });

    test('Pappas pushups refuses a member without drawing its music player', async ({ page }) => {
      await page.route(/\/api\/pushups\//, (route) => json(route, 403, { error: { code: 'forbidden', message: 'x' } }));
      await seedTrustedSessionAs(page, 'e2e_member');
      await go(page, '/member/personal/pappas-pushups');

      await expect(refused(page)).toContainText(REFUSAL);
      await expect(player(page)).toHaveCount(0);
      await expect(page.getByRole('button', { name: /spela|play/i })).toHaveCount(0);
    });

    test('Pappas pushups keeps its music player for its owner, and through an outage', async ({ page }) => {
      let down = true;
      await page.route(/\/api\/pushups\/entries$/, (route) =>
        down ? json(route, 502, { error: { code: 'bad_gateway', message: 'x' } }) : json(route, 200, { entries: [] })
      );
      await page.route(/\/api\/pushups\/milestones$/, (route) => json(route, 200, { milestones: [] }));
      await seedTrustedSessionAs(page, 'robert');
      await go(page, '/member/personal/pappas-pushups');

      await expect(failed(page)).toBeVisible();
      await expect(player(page)).toBeVisible();
      down = false;
      await retry(page).click();
      await expect(page.locator('.chart-card')).toBeVisible();
      await expect(player(page)).toBeVisible();
    });

    // Värdeutlåtande (system_3 #14344, UX walk 2026-12-14 AM.1; operator
    // c87411 on #12886): Jenny's, and an admin's. It opened in full for any
    // member, the one personal tool that did.
    test('Värdeutlåtande refuses a member who is not its owner, and calls no commander route', async ({ page }) => {
      const commander: string[] = [];
      await page.route(/\/api\/commander\//, (route) => {
        commander.push(route.request().url());
        return json(route, 200, {});
      });
      await seedTrustedSessionAs(page, 'e2e_member');
      await go(page, '/member/personal/valuation-statement');

      await expect(page.getByRole('heading', { name: 'Värdeutlåtande', level: 1 })).toBeVisible();
      await expect(refused(page)).toContainText(REFUSAL);
      await expect(refused(page)).toContainText(REFUSAL_WHY);
      await expect(retry(page)).toHaveCount(0);
      await expect(page.getByRole('tab')).toHaveCount(0);
      await expect(page.getByText('1. Ladda upp underlag')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Extrahera värden|Fyll i för hand/ })).toHaveCount(0);
      expect(commander).toEqual([]);
    });

    for (const who of ['jenny', 'admin'] as const) {
      test(`Värdeutlåtande opens for ${who === 'jenny' ? 'its owner' : 'an admin'}`, async ({ page }) => {
        await page.route(/\/api\/commander\//, (route) => json(route, 200, {}));
        if (who === 'admin') await seedAdminSession(page);
        else await seedTrustedSessionAs(page, 'jenny');
        await go(page, '/member/personal/valuation-statement');

        await expect(page.getByRole('tab', { name: 'Skapa' })).toBeVisible();
        await expect(page.getByText('1. Ladda upp underlag')).toBeVisible();
        await expect(refused(page)).toHaveCount(0);
      });
    }
  });
}
