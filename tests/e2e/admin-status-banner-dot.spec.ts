import { test, expect, type Page, type Route } from '@playwright/test';
import { seedAdminSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** An admin page's failure banner keeps its dot on the line with its words
 *  (system_3 #12884, UX walk 2026-11-29 AA-5). The label started as its whole
 *  sentence (`flex: 1 1 auto`) in a wrapping row, so at 390 the words went to
 *  a new line and the dot sat alone above them. Each page keeps its own copy
 *  of the banner's CSS, so each is measured here.
 *
 *  Every call is answered here; the failing reads answer 502. */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const down = (route: Route) => json(route, 502, { error: { code: 'bad_gateway', message: 'x' } });

const PAGES: Array<{ name: string; path: string; banner: string; stub: (p: Page) => Promise<void> }> = [
  {
    name: 'Voice Commander',
    path: '/admin/voice-commander',
    banner: '[data-test="service-banner"]',
    stub: async (p) => {
      await p.route(/\/api\/(voice-messages|commander\/)/, down);
    },
  },
  {
    name: 'Advisor',
    path: '/admin/advisor',
    banner: '[data-test="advisor-service-banner"]',
    stub: async (p) => {
      await p.route(/\/api\/profile$/, (r) => json(r, 200, { username: 'e2e-admin', avatar_url: '' }));
      await p.route(/\/api\/advisor\//, down);
    },
  },
  {
    name: 'System Health',
    path: '/admin/system-health',
    banner: '[data-test="status-banner-partial"]',
    stub: async (p) => {
      await p.route(/\/api\/health$/, (r) =>
        json(r, 200, { status: 'ok', service: 'server', checks: { database: 'connected' } })
      );
      await p.route(/\/api\/system\/db-stats$/, (r) =>
        json(r, 200, { data: { table_count: 1, total_rows: 10, total_size_mb: 1, tables: [] } })
      );
      await p.route(/\/api\/system\/(containers|disk)$/, down);
    },
  },
];

test.describe('#12884 a failure banner keeps its dot on the line with its words', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  for (const pg of PAGES) {
    for (const width of [390, 1440]) {
      test(`${pg.name} at ${width}px: the dot sits beside the first line of words`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.route(/\/api\//, (r) =>
          json(r, 404, { error: { code: 'not_found', message: 'not stubbed' } })
        );
        await pg.stub(page);
        await seedAdminSession(page);
        await page.goto(pg.path);
        await dismissMobileSidebarIfPresent(page);
        const banner = page.locator(pg.banner);
        await expect(banner).toBeVisible();

        const got = await banner.evaluate((b) => {
          const dot = b.querySelector('.status-dot')!.getBoundingClientRect();
          const labelEl = b.querySelector('.status-label') as HTMLElement;
          const label = labelEl.getBoundingClientRect();
          const lineHeight = parseFloat(getComputedStyle(labelEl).lineHeight);
          const dotMiddle = (dot.top + dot.bottom) / 2;
          return {
            beside: dot.right <= label.left,
            // The dot's middle falls inside the label's first line box.
            onFirstLine: dotMiddle >= label.top && dotMiddle <= label.top + lineHeight,
          };
        });
        expect(got).toEqual({ beside: true, onFirstLine: true });
      });
    }
  }
});
