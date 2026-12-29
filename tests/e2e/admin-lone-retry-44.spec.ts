import { test, expect, type Page, type Route } from '@playwright/test';
import { seedAdminSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** UX walk AA:1, slice B (system_3 #15183; §3.99 as amended by #14491). A Try
 *  again is the one control of its failure banner or failed card, a labelled
 *  button alone in its slot, so below 640px it is a 44px touch target. At
 *  1440 it keeps its size (under 44px, at or above D12's 24px floor): that
 *  half is the control. Every /api call is answered here: a catch-all 404 is
 *  registered first, and each case fails the reads that draw its state. */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const down = (route: Route) => json(route, 502, { error: { code: 'bad_gateway', message: 'x' } });

const HEALTH = { status: 'ok', service: 'server', checks: { database: 'connected' } };

async function base(page: Page) {
  await page.route(/\/api\//, (r) => json(r, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await seedAdminSession(page);
}

type Case = { name: string; open: (page: Page) => Promise<void>; buttons: string[] };

const CASES: Case[] = [
  {
    name: 'Voice Commander, service down',
    open: async (page) => {
      await base(page);
      await page.route(/\/api\/(commander|voice-messages)/, down);
      await page.goto('/admin/voice-commander');
    },
    buttons: ['[data-test="service-banner-retry"]'],
  },
  {
    name: 'Advisor, service down',
    open: async (page) => {
      await base(page);
      await page.route(/\/api\/advisor\//, down);
      await page.goto('/admin/advisor');
    },
    buttons: ['[data-test="advisor-service-retry"]'],
  },
  {
    // A 4xx is not "down": each card keeps its own failed line and Try again.
    name: 'Advisor, both cards refused',
    open: async (page) => {
      await base(page);
      await page.route(/\/api\/advisor\/(sources|documents)/, (r) => json(r, 403, { detail: 'no' }));
      await page.goto('/admin/advisor');
    },
    buttons: ['[data-test="advisor-sources-retry"]', '[data-test="advisor-docs-retry"]'],
  },
  {
    name: 'Browser Flows, service down',
    open: async (page) => {
      await base(page);
      await page.route(/\/api\/browser-flows/, (r) => json(r, 503, { error: { message: 'down' } }));
      await page.goto('/admin/browser-flows');
    },
    buttons: ['[data-test="browser-flows-try-again"]'],
  },
  {
    name: 'System Health, three reads failed',
    open: async (page) => {
      await base(page);
      await page.route(/\/api\/health$/, (r) => json(r, 200, HEALTH));
      await page.route(/\/api\/system\/(containers|disk|db-stats)$/, down);
      await page.goto('/admin/system-health');
    },
    buttons: [
      '[data-test="status-banner-partial-retry"]',
      '[data-test="read-failed-db"] button',
      '[data-test="read-failed-disk"] button',
      '[data-test="read-failed-containers"] button',
    ],
  },
  {
    name: 'System Health, server read failed',
    open: async (page) => {
      await base(page);
      await page.route(/\/api\/health$/, down);
      await page.goto('/admin/system-health');
    },
    buttons: ['[data-test="read-failed-health"] button'],
  },
];

for (const width of [390, 1440] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`AA:1 Try again at ${width} ${theme}`, () => {
      test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
      for (const c of CASES) {
        test(c.name, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await c.open(page);
          await dismissMobileSidebarIfPresent(page);
          for (const sel of c.buttons) {
            const button = page.locator(sel);
            await expect(button).toBeVisible();
            await expect(button).toHaveText('Try again');
            const box = (await button.boundingBox())!;
            if (width === 390) {
              expect(box.height, `${sel} at 390`).toBeGreaterThanOrEqual(44);
            } else {
              expect(box.height, `${sel} at 1440`).toBeLessThan(44);
              expect(box.height, `${sel} at 1440`).toBeGreaterThanOrEqual(24);
            }
          }
        });
      }
    });
  }
}
