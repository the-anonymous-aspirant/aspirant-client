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
// The route's own title, from its meta.title through router.afterEach
// (every page is titled by its h1 since system_3 #14329, UX walk AG.2).
const TITLE = 'Pappas sit-ups · The Aspirant';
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

// A file that fails at any name: answered with HTML every time.
async function serveBroken(page: Page): Promise<void> {
  await page.route(CHUNK, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: HTML }));
}

// The previous release, as a browser that kept the site open holds it: until
// the reload, the app's entry bundle names the sit-ups file by an old hashed
// name, which no longer exists, so nginx answers it with index.html. The
// reloaded page gets the current bundle, which names the current file.
// (Answering the current name with HTML once, then for real, does not model
// this on WebKit: it keeps the failed module and never asks again.)
const ENTRY = /\/assets\/index-[^/]+\.js$/;
const OLD = 'PappasSitups-0ldRe1ea5e.js';
async function previousRelease(page: Page): Promise<{ old: () => number; current: () => number }> {
  let released = false;
  let old = 0;
  let current = 0;
  await page.route(ENTRY, async (route) => {
    if (released) return route.continue();
    const real = await route.fetch();
    const body = (await real.text()).replace(/PappasSitups-[A-Za-z0-9_-]+\.js/g, OLD);
    return route.fulfill({ response: real, body, headers: { ...real.headers(), 'cache-control': 'no-store' } });
  });
  await page.route(new RegExp(`/assets/${OLD.replace(/\./g, '\\.')}$`), (route) => {
    old += 1;
    released = true;
    return route.fulfill({ status: 200, contentType: 'text/html', body: HTML });
  });
  // Registered last, so it is asked first: the old name falls back to the route above.
  await page.route(CHUNK, (route) => {
    if (route.request().url().endsWith(OLD)) return route.fallback();
    current += 1;
    return route.continue();
  });
  return { old: () => old, current: () => current };
}

async function openMember(page: Page): Promise<void> {
  await seedTrustedSessionAs(page, 'robert');
  await page.route(/\/api\/situps\/entries$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ entries: [] }) }),
  );
  await page.goto('/member');
  await dismissMobileSidebarIfPresent(page);
}

// The member index's app cards are clickable cards, not links: a router push.
const card = (page: Page) => page.getByRole('heading', { name: 'Pappas sit-ups', exact: true });

test('a stale route file reloads the page once and the page opens', async ({ page }) => {
  const files = await previousRelease(page);
  await openMember(page);
  const reloads = countReloads(page);

  await card(page).click();

  await expect(page.locator('h1')).toHaveText('Pappas sit-ups');
  await expect(page).toHaveURL(new RegExp(`${SITUPS}$`));
  expect(reloads(), 'one automatic reload').toBe(1);
  expect(files.old(), "the old release's name, asked once").toBe(1);
  expect(files.current(), "then the current release's file").toBe(1);
  await expect(page.locator('[data-test="route-load-failed"]')).toHaveCount(0);
});

test('a route file that keeps failing reloads once, then says the page did not load', async ({ page }) => {
  await openMember(page);
  await serveBroken(page);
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
