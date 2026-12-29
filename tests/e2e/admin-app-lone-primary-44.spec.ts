import { test, expect, type Page, type Route } from '@playwright/test';
import { seedAdminSession, seedViewerSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** UX walk AA:1, slice C (system_3 #15184; §3.99 as amended by #14491). A
 *  labelled button alone in its slot is a 44px touch target below 640px, at
 *  its natural width. At 1440 it keeps its size (under 44px, at or above
 *  D12's 24px floor): that half is the control. The Users roster's row
 *  buttons keep AspButton's small size and must clear D12's 24px at both
 *  widths. Every /api call is answered here: a catch-all 404 first. */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const USERS = [
  { ID: 1, username: 'e2e-admin', access_role: 'Admin', email: 'a@example.test', CreatedAt: '2026-12-01T10:00:00Z', UpdatedAt: '2026-12-01T10:00:00Z', email_verified_at: '2026-12-01T10:00:00Z' },
  { ID: 2, username: 'member', access_role: 'Trusted', email: 'b@example.test', CreatedAt: '2026-12-02T10:00:00Z', UpdatedAt: '2026-12-02T10:00:00Z', email_verified_at: null },
  { ID: 3, username: 'blocked', access_role: 'Blocked', email: 'c@example.test', CreatedAt: '2026-12-03T10:00:00Z', UpdatedAt: '2026-12-03T10:00:00Z', email_verified_at: null },
];

async function base(page: Page, session: 'admin' | 'viewer') {
  await page.route(/\/api\//, (r) => json(r, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  if (session === 'admin') await seedAdminSession(page);
  else await seedViewerSession(page);
}

type Case = { name: string; open: (page: Page) => Promise<void>; lone: string[]; rows?: string[] };

const CASES: Case[] = [
  {
    name: 'Users: Close sign-up, Add New User; the roster row buttons',
    open: async (page) => {
      await base(page, 'admin');
      await page.route(/\/api\/signup\/status$/, (r) => json(r, 200, { signup_enabled: true }));
      await page.route(/\/api\/data_models\/users/, (r) => json(r, 200, { items: USERS }));
      await page.goto('/admin/users');
    },
    lone: ['[data-testid="signup-action"]', 'button:has-text("Add New User")'],
    // Edit, Block, Unblock and Delete on every row.
    rows: ['.actions-cell button'],
  },
  {
    name: 'Assets: Upload',
    open: async (page) => {
      await base(page, 'admin');
      await page.route(/\/api\/assets$/, (r) => json(r, 200, { assets: [] }));
      await page.goto('/admin/assets');
    },
    lone: ['[data-test="asset-upload"]'],
  },
  {
    name: 'Card editor assets: Choose files',
    open: async (page) => {
      await base(page, 'admin');
      await page.route(/\/api\/cardgen\/assets(\?.*)?$/, (r) => json(r, 200, { assets: [] }));
      await page.goto('/admin/cardgen/assets');
    },
    lone: ['[data-test="asset-pick"]'],
  },
  {
    name: 'Transperator: Select Files',
    open: async (page) => {
      await base(page, 'viewer');
      await page.goto('/applications/transparencymapper');
    },
    lone: ['button:has-text("Select Files")'],
  },
  {
    name: 'Flappy Duo: Start Game',
    open: async (page) => {
      await base(page, 'viewer');
      await page.goto('/games/flappyduo');
    },
    lone: ['.start-button'],
  },
];

for (const width of [390, 1440] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`AA:1 C at ${width} ${theme}`, () => {
      test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
      for (const c of CASES) {
        test(c.name, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await c.open(page);
          await dismissMobileSidebarIfPresent(page);
          for (const sel of c.lone) {
            const button = page.locator(sel);
            await expect(button).toBeVisible();
            const box = (await button.boundingBox())!;
            if (width === 390) {
              expect(box.height, `${sel} at 390`).toBeGreaterThanOrEqual(44);
            } else {
              expect(box.height, `${sel} at 1440`).toBeLessThan(44);
              expect(box.height, `${sel} at 1440`).toBeGreaterThanOrEqual(24);
            }
          }
          for (const sel of c.rows ?? []) {
            const buttons = page.locator(sel);
            await expect(buttons.first()).toBeVisible();
            // Three rows: Edit on each, Block and Unblock, two Deletes.
            await expect(buttons).toHaveCount(7);
            for (const b of await buttons.all()) {
              const box = (await b.boundingBox())!;
              expect(box.height, `${sel} at ${width}`).toBeGreaterThanOrEqual(24);
            }
          }
        });
      }
    });
  }
}
