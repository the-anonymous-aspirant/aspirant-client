import { test, expect, type Page, type Request } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * system_3 #13575 (operator c85449): a lazily loaded route whose file fails to
 * load reloads the page once, and a file that keeps failing shows that the page
 * did not load, never a dead click and never a second reload.
 *
 * A browser on the previous release asks for a route file by its old hashed
 * name, which no longer exists. nginx answers with index.html (default.conf's
 * SPA fallback), so the import gets HTML where it expected JavaScript. Here the
 * Pappas sit-ups file is answered with HTML the same way.
 */

const SITUPS = '/member/personal/pappas-sit-ups';
// The route has no meta.title, so router.afterEach gives it the site's own.
const TITLE = 'The Aspirant';
const CHUNK = /\/assets\/PappasSitups-[^/]+\.js$/;
const HTML = '<!doctype html><html><head><title>The Aspirant</title></head><body><div id="app"></div></body></html>';

// Document loads of the sit-ups URL: the one automatic reload, or Try again's.
function countReloads(page: Page): () => number {
  let n = 0;
  page.on('request', (r: Request) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame() && new URL(r.url()).pathname === SITUPS) n += 1;
  });
  return () => n;
}

// The chunk answered with HTML for its first `stale` requests, then for real.
async function serveStale(page: Page, stale: number): Promise<() => number> {
  let asked = 0;
  await page.route(CHUNK, (route) => {
    asked += 1;
    if (asked <= stale) return route.fulfill({ status: 200, contentType: 'text/html', body: HTML });
    return route.continue();
  });
  return () => asked;
}

async function openMember(page: Page): Promise<void> {
  await seedTrustedSessionAs(page, 'robert');
  await page.route(/\/api\/situps\/entries$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ entries: [] }) }),
  );
  await page.goto('/member');
  await dismissMobileSidebarIfPresent(page);
}

const card = (page: Page) => page.locator(`a[href="${SITUPS}"]`).first();

test('a stale route file reloads the page once and the page opens', async ({ page }) => {
  await openMember(page);
  const asked = await serveStale(page, 1);
  const reloads = countReloads(page);

  await card(page).click();

  await expect(page.locator('h1')).toHaveText('Pappas sit-ups');
  await expect(page).toHaveURL(new RegExp(`${SITUPS}$`));
  expect(reloads(), 'one automatic reload').toBe(1);
  expect(asked(), 'the stale answer, then the real file').toBe(2);
  await expect(page.locator('[data-test="route-load-failed"]')).toHaveCount(0);
});

test('a route file that keeps failing reloads once, then says the page did not load', async ({ page }) => {
  await openMember(page);
  await serveStale(page, Number.POSITIVE_INFINITY);
  const reloads = countReloads(page);

  await card(page).click();

  const failed = page.locator('[data-test="route-load-failed"]');
  await expect(failed).toBeVisible();
  await expect(failed).toContainText('This page did not load');
  await expect(failed).toContainText('The site reloaded once and still could not fetch it.');
  // At the page they asked for (design c85700, D14): its URL and its title.
  await expect(page).toHaveURL(new RegExp(`${SITUPS}$`));
  await expect(page).toHaveTitle(TITLE);
  // No second reload: the guard holds while the error shows.
  await page.waitForTimeout(3_000);
  expect(reloads(), 'exactly one automatic reload').toBe(1);

  // Try again is a full reload, the one thing that can fetch a current file.
  // The guard is still fresh, so it lands on the same error without reloading again.
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(failed).toBeVisible();
  await page.waitForTimeout(3_000);
  expect(reloads(), "Try again's reload, and no automatic one after it").toBe(2);
});
