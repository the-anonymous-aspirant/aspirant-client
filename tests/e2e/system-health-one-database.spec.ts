import { test, expect, type Page, type Route } from '@playwright/test';
import { seedAdminSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** System Health, UX walk AA-4 (system_3 #12880; D5, S2): one fact, one home,
 *  one grammar.
 *  - The database's connection check was a card of its own, headed
 *    "Database" with a pill and nothing else, while a second "Database" card
 *    further down held the statistics. The pill now heads the one Database
 *    card, beside Server.
 *  - A failed containers read was a bare heading, sentence and button between
 *    two cards. The heading stays where the answered state puts it, in the
 *    section header, and the failure is a card where the grid would be
 *    (design c82482: a failed read fills the place of what it failed to
 *    read, and the heading does not move between states).
 *  Every /api call is answered here, with invented figures. */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const HEALTH = { status: 'ok', service: 'server', checks: { database: 'connected' } };
const CONTAINERS = {
  containers: [{ name: 'aspirant-online-server-1', status: 'running', cpu_percent: 1, memory_mb: 100, memory_limit_mb: 1000, uptime: '2h' }],
};
const DISK = {
  disks: [{ mount: '/', label: 'Root', total_gb: 100, used_gb: 40, percent_used: 40 }],
  volumes: [{ name: 'aspirant_pgdata', size_mb: 512.5, ref_count: 1 }],
  images: { total_count: 3, total_size_mb: 900 },
};
const DB = { data: { table_count: 2, total_rows: 10, total_size_mb: 1, tables: [{ name: 'tasks', rows: 10, size_mb: 1 }] } };

type Answer = 'ok' | number;

async function open(page: Page, answers: { health?: Answer; containers?: Answer; disk?: Answer; db?: Answer; health_body?: unknown }) {
  const state = { health: 'ok', containers: 'ok', disk: 'ok', db: 'ok', ...answers } as Record<string, Answer>;
  const serve = (key: string, body: unknown) => (route: Route) =>
    state[key] === 'ok' ? json(route, 200, body) : json(route, state[key] as number, { error: { code: 'bad_gateway', message: 'x' } });
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/health$/, serve('health', answers.health_body ?? HEALTH));
  await page.route(/\/api\/system\/containers$/, serve('containers', CONTAINERS));
  await page.route(/\/api\/system\/disk$/, serve('disk', DISK));
  await page.route(/\/api\/system\/db-stats$/, serve('db', DB));
  await seedAdminSession(page);
  await page.goto('/admin/system-health');
  await dismissMobileSidebarIfPresent(page);
}

const databaseHeadings = (page: Page) => page.getByRole('heading', { name: /^Database/ });

test.describe('#12880 System Health: one Database card, every section a card', () => {
  for (const width of [390, 1440]) {
    test(`every read answers: one Database card holds the pill and the statistics, beside Server (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, {});
      await expect(databaseHeadings(page)).toHaveCount(1);
      const card = page.locator('[data-test="database-card"]');
      await expect(card.locator('h3')).toContainText('Database');
      await expect(card.locator('[data-test="database-check"]')).toHaveText('connected');
      await expect(card.locator('.db-summary')).toContainText('2 tables');
      await expect(card.locator('[data-test="db-tables-summary"]')).toBeVisible();
      // Beside Server at 1440, under it on a phone: the same grid.
      const server = page.locator('.health-card', { has: page.getByRole('heading', { name: 'Server' }) });
      const [s, d] = [(await server.boundingBox())!, (await card.boundingBox())!];
      if (width === 1440) {
        expect(Math.abs(s.y - d.y), 'one row').toBeLessThan(2);
        expect(d.x).toBeGreaterThan(s.x + s.width);
      } else {
        expect(d.y).toBeGreaterThanOrEqual(s.y + s.height);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    });

    test(`containers failed: one Containers heading outside, and the failure in a card (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, { containers: 502, disk: 502 });
      const headings = page.getByRole('heading', { name: 'Containers' });
      await expect(headings).toHaveCount(1);
      expect(await headings.evaluate((h) => !!h.closest('.health-card')), 'the heading is not in a card').toBe(false);
      await expect(page.locator('.section-header').getByRole('heading', { name: 'Containers' })).toBeVisible();
      // No count and no note: there is nothing to count.
      await expect(page.locator('.container-count, .usage-as-of, .section-note')).toHaveCount(0);
      const card = page.locator('[data-test="read-failed-containers"]');
      await expect(card).toHaveClass(/health-card/);
      await expect(card).toContainText('Could not read containers: the monitor did not answer.');
      await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
      // The card follows its heading.
      const [h, c] = [(await headings.boundingBox())!, (await card.boundingBox())!];
      expect(c.y).toBeGreaterThan(h.y + h.height - 1);
      // Disk Usage's heading is inside its card when it answers, so it is when it fails.
      await expect(page.locator('[data-test="read-failed-disk"]').getByRole('heading', { name: 'Disk Usage' })).toBeVisible();
      // The failed Containers card wears the same surface and edge as Disk Usage's.
      const look = (hook: string) =>
        page.locator(`[data-test="${hook}"]`).evaluate((el) => {
          const cs = getComputedStyle(el);
          return [cs.backgroundColor, cs.borderTopColor, cs.borderTopWidth, cs.borderRadius, cs.color].join(' ');
        });
      expect(await look('read-failed-containers')).toBe(await look('read-failed-disk'));
      await expect(databaseHeadings(page)).toHaveCount(1);
    });
  }

  test('at 1440 opening the table list grows the Database card, not Server', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, {});
    const server = page.locator('.health-card', { has: page.getByRole('heading', { name: 'Server' }) });
    const before = (await server.boundingBox())!.height;
    await page.locator('[data-test="db-tables-summary"]').click();
    await expect(page.locator('[data-test="database-card"] .info-row')).toHaveCount(1);
    const db = (await page.locator('[data-test="database-card"]').boundingBox())!.height;
    expect((await server.boundingBox())!.height).toBe(before);
    expect(db).toBeGreaterThan(before);
  });

  test('at 1440 a failed health read keeps Server left and Database right, in one row', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const answers of [{ health: 500 }, { health: 500, db: 503 }]) {
      await open(page, answers);
      const s = (await page.locator('[data-test="read-failed-health"]').boundingBox())!;
      const d = (await page.locator('[data-test="database-card"], [data-test="read-failed-db"]').boundingBox())!;
      expect(Math.abs(s.y - d.y), 'one row').toBeLessThan(2);
      expect(d.x).toBeGreaterThan(s.x + s.width);
    }
  });

  test('at 390 the totals break between their figures, never inside one', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, {});
    const spans = page.locator('[data-test="database-card"] .db-summary > span');
    await expect(spans).toHaveCount(3);
    for (const span of await spans.all()) {
      // A figure never wraps inside itself; the row wraps between figures.
      expect(await span.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap');
      expect(await span.evaluate((el) => el.getClientRects().length), 'one line box per figure').toBe(1);
    }
  });

  test('the statistics read failed: the one Database card keeps the pill and says why', async ({ page }) => {
    await open(page, { db: 503 });
    await expect(databaseHeadings(page)).toHaveCount(1);
    const card = page.locator('[data-test="read-failed-db"]');
    await expect(card.locator('[data-test="database-check"]')).toHaveText('connected');
    await expect(card).toContainText('Could not read database statistics: the server did not answer.');
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('the health read failed: the Database card has the statistics and no pill', async ({ page }) => {
    await open(page, { health: 500 });
    await expect(databaseHeadings(page)).toHaveCount(1);
    const card = page.locator('[data-test="database-card"]');
    await expect(card.locator('[data-test="database-check"]')).toHaveCount(0);
    await expect(card.locator('.db-summary')).toContainText('2 tables');
    await expect(page.locator('[data-test="read-failed-health"]')).toBeVisible();
  });

  test('both failed: one Database card says so, and Server says its own', async ({ page }) => {
    await open(page, { health: 500, db: 503 });
    await expect(databaseHeadings(page)).toHaveCount(1);
    await expect(page.locator('[data-test="read-failed-db"]')).toContainText('Could not read database statistics');
    await expect(page.locator('[data-test="read-failed-health"]')).toBeVisible();
  });

  test('a check other than the database keeps a card of its own', async ({ page }) => {
    await open(page, { health_body: { status: 'ok', service: 'server', checks: { database: 'connected', cache: 'unavailable' } } });
    await expect(databaseHeadings(page)).toHaveCount(1);
    const cache = page.locator('.health-card', { has: page.getByRole('heading', { name: /^Cache/ }) });
    await expect(cache.locator('.status-badge')).toHaveText('unavailable');
  });
});
