import { test, expect, type Page } from '@playwright/test';
import {
  seedAdminSession,
  seedTrustedSessionAs,
  dismissMobileSidebarIfPresent,
} from './helpers/mockBackend';

/** UX walk AA7 (system_3 #11009): the admin home is the operator's "does
 *  anything need me, and where do I go?" page.
 *
 *  §3.107 keeps a 3-line clamp on a tile's description, so a description
 *  that does not fit is cut, and on four admin tiles the cut fell on "Opens in
 *  a new tab", the one fact that changes what a tap does. The fix keeps the
 *  clamp (a ruling) and makes every description fit it; the new-tab notice
 *  moves to the unclamped title row. */

/** Titles of every tile on the page whose description's clamp is engaged,
 *  i.e. whose text is cut. Empty means every description reads in full. */
async function clampedTitles(page: Page): Promise<string[]> {
  await expect(page.locator('.application-card').first()).toBeVisible();
  return page.locator('.application-card').evaluateAll((cards) =>
    cards
      .filter((card) => {
        const p = card.querySelector('.card-description') as HTMLElement | null;
        return !!p && p.scrollHeight > p.clientHeight + 1;
      })
      .map((card) => card.querySelector('.card-title')?.textContent?.trim() || '?'),
  );
}

const NEW_TAB_TITLES = ['Penpot Design', 'Histoire — Design System', 'System 3', 'Data Lake'];

const card = (page: Page, title: string) =>
  page.locator('.application-card').filter({ has: page.locator('.card-title', { hasText: title }) });

type SystemReads = { containers?: number; disk?: number; db?: number };

/** `system` gives the status of each of the page's other three reads
 *  (system_3 #12877); a read not named answers 200 with an empty body. */
async function mockReads(page: Page, opts: { health?: object | number; failures?: object[] | number; system?: SystemReads }) {
  const sys = opts.system || {};
  const bodies = { containers: { containers: [] }, disk: { disks: [], volumes: [] }, db: { data: { tables: [] } } };
  for (const [key, path] of [['containers', 'containers'], ['disk', 'disk'], ['db', 'db-stats']] as const) {
    await page.route(new RegExp(`/api/system/${path}$`), (route) =>
      sys[key] && sys[key] !== 200
        ? route.fulfill({ status: sys[key]!, body: '' })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(bodies[key]) }),
    );
  }
  await page.route(/\/api\/health$/, (route) =>
    typeof opts.health === 'number'
      ? route.fulfill({ status: opts.health, body: '' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(opts.health) }),
  );
  await page.route(/\/api\/admin\/invoicing\/import-failures$/, (route) =>
    typeof opts.failures === 'number'
      ? route.fulfill({ status: opts.failures, body: '' })
      : route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: { failures: opts.failures } }),
        }),
  );
}

test.describe('#11009 the admin home answers "does anything need me?"', () => {
  test('a tile that leaves the site says so in its title row; an in-app tile does not', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'ok', checks: {} }, failures: [] });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    for (const title of NEW_TAB_TITLES) {
      await expect(card(page, title).locator('h2 [data-test="new-tab-mark"]'), title).toHaveText('↗ new tab');
      await expect(card(page, title).locator('.card-description'), title).not.toContainText('new tab');
    }
    await expect(card(page, 'Assets').locator('[data-test="new-tab-mark"]')).toHaveCount(0);
  });

  test('System Health and Failed imports come first, each with its state', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, {
      health: { status: 'healthy', service: 'server', checks: { database: 'ok' } },
      failures: [{}, {}, {}],
    });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    const titles = page.locator('.admin-view .application-list').first().locator('.card-title');
    await expect(titles.nth(0)).toHaveText('System Health');
    await expect(titles.nth(1)).toHaveText('Failed imports');
    const health = card(page, 'System Health').locator('[data-test="card-status"]');
    await expect(health).toHaveText('Server and database HEALTHY');
    await expect(health).toHaveAttribute('data-tone', 'ok');
    const failed = card(page, 'Failed imports').locator('[data-test="card-status"]');
    await expect(failed).toHaveText('3 failed uploads');
    await expect(failed).toHaveAttribute('data-tone', 'warn');
    // Both share the first row: the same top edge at either width.
    const [a, b] = await Promise.all([card(page, 'System Health').boundingBox(), card(page, 'Failed imports').boundingBox()]);
    expect(Math.abs(a!.y - b!.y), 'same row').toBeLessThanOrEqual(1);
  });

  test('none failed reads as none, in one word, not as a zero', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'ok', checks: {} }, failures: [] });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(card(page, 'Failed imports').locator('[data-test="card-status"]')).toHaveText('No failed uploads');
    await expect(card(page, 'System Health').locator('[data-test="card-status"]')).toHaveText('Server OK');
  });

  test('a read that fails says "Not read", never a zero or an OK', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: 502, failures: 502, system: { containers: 502, disk: 502, db: 502 } });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    for (const title of ['System Health', 'Failed imports']) {
      const status = card(page, title).locator('[data-test="card-status"]');
      await expect(status, title).toHaveText('Not read');
      await expect(status, title).toHaveAttribute('data-tone', 'unknown');
    }
  });
});

/** UX walk AA-1 (system_3 #12877): the tile read only /api/health, so it said
 *  a green "Server and database OK" while the page it opens led with
 *  "Containers and disk could not be read." It now makes the page's four reads
 *  and, while any failed, leads with the banner's failure sentence (D2: a
 *  missing mark never reads as all-clear; design ack c81201, §3.110: the
 *  server's sentence joins only when it is itself not good). */
test.describe('#12877 the System Health tile states the page\'s verdict', () => {
  const tile = (page: Page) => card(page, 'System Health').locator('[data-test="card-status"]');

  test('containers and disk unread: the tile leads with that, in the warning tone; the page keeps the whole sentence', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'ok', checks: { database: 'ok' } }, failures: [], system: { containers: 502, disk: 502 } });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(tile(page)).toHaveText('Containers and disk could not be read.');
    await expect(tile(page)).toHaveAttribute('data-tone', 'warn');
    // The page the tile opens says the same, after the server's good verdict.
    await card(page, 'System Health').click();
    await expect(page.locator('[data-test="status-banner-partial"]')).toContainText('Server and database OK. Containers and disk could not be read.');
  });

  test('the server\'s own read failed and the others answered: the tile names it', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: 502, failures: [] });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(tile(page)).toHaveText('Server health could not be read.');
    await expect(tile(page)).toHaveAttribute('data-tone', 'warn');
  });

  test('database statistics alone unread: still not green', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'healthy', checks: { database: 'ok' } }, failures: [], system: { db: 500 } });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(tile(page)).toHaveText('Database statistics could not be read.');
    await expect(tile(page)).toHaveAttribute('data-tone', 'warn');
  });

  test('a server that is not ok and an unread read: both sentences, the server\'s first', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'degraded', checks: { database: 'ok' } }, failures: [], system: { containers: 502 } });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(tile(page)).toHaveText('Server and database DEGRADED. Containers could not be read.');
    await expect(tile(page)).toHaveAttribute('data-tone', 'warn');
  });

  test('a status that wraps keeps its dot on the first line', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'degraded', checks: { database: 'ok' } }, failures: [], system: { containers: 502, disk: 502, db: 502 } });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(tile(page)).toHaveAttribute('data-tone', 'warn');
    const { dotMid, lineMid, lines } = await tile(page).evaluate((el) => {
      const dot = el.querySelector('.card-status__dot')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(el).lineHeight);
      return { dotMid: dot.top + dot.height / 2, lineMid: box.top + lh / 2, lines: Math.round(box.height / lh) };
    });
    expect(lines).toBeGreaterThan(1);
    expect(Math.abs(dotMid - lineMid)).toBeLessThan(1.5);
  });

  test('every read answered: the server\'s verdict, as before', async ({ page }) => {
    await seedAdminSession(page);
    await mockReads(page, { health: { status: 'ok', checks: { database: 'ok' } }, failures: [] });
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await expect(tile(page)).toHaveText('Server and database OK');
    await expect(tile(page)).toHaveAttribute('data-tone', 'ok');
  });
});

for (const width of [390, 1440]) {
  test.describe(`#11009 tile descriptions fit their clamp at ${width}px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
    });

    test('admin home: no description is cut', async ({ page }) => {
      await seedAdminSession(page);
      await page.goto('/admin');
      await dismissMobileSidebarIfPresent(page);
      expect(await clampedTitles(page)).toEqual([]);
    });

    test('member home: no description is cut', async ({ page }) => {
      await seedTrustedSessionAs(page, 'vinoly');
      await page.goto('/member');
      await dismissMobileSidebarIfPresent(page);
      expect(await clampedTitles(page)).toEqual([]);
    });
  });
}
