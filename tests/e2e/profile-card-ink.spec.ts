import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Profile's ghost buttons read on its dark card, in both themes (system_3
 *  #12887, UX walk 2026-11-29 AM-6; D9, D7). A ghost button mixes its amber
 *  into currentColor, and the card set no ink of its own, so in the light
 *  theme "Draw an icon", "Remove", "Clear" and "Cancel" took the light page's
 *  dark ink on the dark card (about 2:1).
 *
 *  Each label's ink and the card's ground are resolved to sRGB through a
 *  canvas (the ink is a color-mix), and their WCAG contrast is measured.
 *  Every /api call is answered here. */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// A 1x1 PNG for the avatar, so "Remove" is shown.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

async function open(page: Page, width: number, theme: 'light' | 'dark') {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  // Seeded first: it answers /api/profile itself, and the later route wins.
  await seedTrustedSession(page);
  await page.route(/\/api\/profile$/, (route) =>
    json(route, 200, {
      status: 'success',
      data: {
        ID: 7,
        username: 'e2e-tester',
        display_name: 'e2e-tester',
        email: 'e2e@example.com',
        avatar_url: '/api/data_models/users/7/avatar?v=1',
        CreatedAt: '2026-03-15T10:00:00Z',
      },
    })
  );
  await page.route(/\/api\/data_models\/users\/\d+\/avatar/, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG })
  );
  await page.goto('/profile');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('button', { name: 'Draw an icon' })).toBeVisible();
}

// The contrast of a button's label ink on the card's ground.
function contrastOnCard(page: Page, name: string): Promise<number> {
  return page.getByRole('button', { name, exact: true }).evaluate((btn) => {
    const card = btn.closest('.profile-card') as HTMLElement;
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgb = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    };
    const lum = ([r, g, b]: number[]) => {
      const c = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ink = lum(rgb(getComputedStyle(btn).color));
    const ground = lum(rgb(getComputedStyle(card).backgroundColor));
    const [hi, lo] = ink > ground ? [ink, ground] : [ground, ink];
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  });
}

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`#12887 at ${width}px, ${theme}: every ghost button on the card reads at 4.5:1 or better`, async ({ page }) => {
      test.skip(test.info().project.use.isMobile === true, 'widths set by this spec');
      await open(page, width, theme);

      const got: Record<string, number> = {};
      for (const name of ['Draw an icon', 'Remove']) got[name] = await contrastOnCard(page, name);
      await page.getByRole('button', { name: 'Draw an icon' }).click();
      // At rest: the pointer leaves, so no label is measured in its hover state.
      await page.mouse.move(0, 0);
      for (const name of ['Close drawing', 'Clear', 'Cancel']) got[name] = await contrastOnCard(page, name);

      const low = Object.entries(got).filter(([, ratio]) => ratio < 4.5);
      expect(low, JSON.stringify(got)).toEqual([]);
    });
  }
}
