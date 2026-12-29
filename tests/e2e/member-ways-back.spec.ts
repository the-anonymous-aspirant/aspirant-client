import { test, expect, type Page, type Route } from '@playwright/test';

import { seedTrustedSessionAs, seedViewerSession } from './helpers/mockBackend';

/**
 * UX walk 2026-12-29, AM:3 and AA:2 (system_3 #15197).
 *
 * AM:3: every page one level under Member says where it sits, in one place:
 * "← Member" above the h1, through ApplicationHeader, as Christmas cards and
 * every Applications page have it. Before, only Christmas cards did; at 390
 * the drawer was the only way back from the rest.
 *
 * AA:2: the admin sign-in, shown to a signed-in non-admin, gives a way out
 * under its sentence: Member for a member, Home for a viewer (who would only be
 * turned away from Member too).
 *
 * Every /api call is answered here (a catch-all 404), so each page shows its
 * failed, empty or refused state; the header is drawn in every one of them.
 */

const PAGES: Array<{ path: string; title: string }> = [
  { path: '/member/shared/files', title: 'Files' },
  { path: '/member/shared/message-board', title: 'Message Board' },
  { path: '/member/shared/translator', title: 'Translator' },
  { path: '/member/shared/goals', title: 'Goal Trees' },
  { path: '/member/shared/remarkable-pdfs', title: 'Remarkable PDFs' },
  { path: '/member/shared/scratchpad', title: 'Scratchpad' },
  { path: '/member/personal/jobs', title: 'Jobs' },
  { path: '/member/personal/invoicing', title: 'Invoices' },
  { path: '/member/personal/ludde-analytics', title: 'Ludde Meal Time Tracker (LMTT)' },
  { path: '/member/personal/30-year-gift', title: 'Den Stökiga Väggen' },
  { path: '/member/personal/valuation-statement', title: 'Värdeutlåtande' },
  { path: '/member/personal/pappas-pushups', title: 'Pappas pushups' },
  { path: '/member/personal/pappas-sit-ups', title: 'Pappas sit-ups' },
];

async function setUp(page: Page, width: number, theme: 'light' | 'dark') {
  await page.route(/\/api\//, (route: Route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'not_found', message: 'not stubbed' } }),
    })
  );
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
}

// Contrast of an element's text against what is painted behind it, compositing
// translucent layers down to the first opaque one.
async function ratio(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const parse = (s: string) => {
        let m = s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
        if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
        m = s.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
        if (m) return [255 * +m[1], 255 * +m[2], 255 * +m[3], m[4] === undefined ? 1 : +m[4]];
        return null;
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (v: number) => {
          v /= 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const over = (top: number[], bot: number[]) => {
        const a = top[3];
        return [
          top[0] * a + bot[0] * (1 - a),
          top[1] * a + bot[1] * (1 - a),
          top[2] * a + bot[2] * (1 - a),
          1,
        ];
      };
      const layers: number[][] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) {
          layers.push(c);
          if (c[3] === 1) break;
        }
      }
      let bg = layers.length ? layers.pop()! : [255, 255, 255, 1];
      while (layers.length) bg = over(layers.pop()!, bg);
      const fg = over(parse(getComputedStyle(el).color)!, bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      return +((hi + 0.05) / (lo + 0.05)).toFixed(2);
    });
}

async function expectMemberDoor(page: Page, title: string) {
  const h1 = page.locator('h1').first();
  await expect(h1).toHaveText(title);
  const back = page.locator('[data-test="application-back"]');
  await expect(back).toHaveCount(1);
  await expect(back).toHaveText(/^←?\s*Member$/);
  await expect(back).toHaveAttribute('href', '/member');
  const [b, h] = [await back.boundingBox(), await h1.boundingBox()];
  // Above the h1, at its left edge, and a 44px target.
  expect(b!.y + b!.height).toBeLessThanOrEqual(h!.y + 1);
  expect(Math.abs(b!.x - h!.x)).toBeLessThan(2);
  expect(b!.height).toBeGreaterThanOrEqual(44);
}

test.describe('#15197 AM:3: "← Member" above every member page\'s h1', () => {
  test.skip(({ isMobile }) => isMobile, 'sets its own widths');

  for (const p of PAGES) {
    test(`${p.title} at 390, light`, async ({ page }) => {
      await setUp(page, 390, 'light');
      await seedTrustedSessionAs(page, 'e2e-member');
      await page.goto(p.path);
      await expectMemberDoor(page, p.title);
      expect(await ratio(page, '[data-test="application-back"]')).toBeGreaterThanOrEqual(4.5);
    });
  }

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`Files and Invoices at ${width}, ${theme}`, async ({ page }) => {
        await setUp(page, width, theme);
        await seedTrustedSessionAs(page, 'e2e-member');
        for (const p of PAGES.filter((x) => ['Files', 'Invoices'].includes(x.title))) {
          await page.goto(p.path);
          await expectMemberDoor(page, p.title);
          expect(await ratio(page, '[data-test="application-back"]')).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }

  test('a door opens Member', async ({ page }) => {
    await setUp(page, 1440, 'light');
    await seedTrustedSessionAs(page, 'e2e-member');
    await page.goto('/member/shared/translator');
    await page.locator('[data-test="application-back"]').click();
    await expect(page).toHaveURL(/\/member$/);
  });

  test('a refused personal page keeps its own "← Member" under the refusal too', async ({
    page,
  }) => {
    await setUp(page, 390, 'light');
    // Not the gift's owner, so the page refuses (ownsPersonalApp).
    await seedTrustedSessionAs(page, 'e2e-member');
    await page.goto('/member/personal/30-year-gift');
    await expect(page.locator('[data-test="application-back"]')).toHaveCount(1);
    await expect(page.getByTestId('read-state-refused')).toBeVisible();
    await expect(page.getByTestId('read-state-back')).toHaveText(/^←?\s*Member$/);
  });

  test('Invoices keeps its heading tight over the lines under it', async ({ page }) => {
    await setUp(page, 1440, 'light');
    await seedTrustedSessionAs(page, 'e2e-member');
    await page.goto('/member/personal/invoicing');
    const mb = await page
      .locator('h1')
      .first()
      .evaluate((el) => getComputedStyle(el).marginBottom);
    expect(parseFloat(mb)).toBeLessThan(8);
  });
});

test.describe('#15197 AA:2: the admin refusal gives a way out', () => {
  test.skip(({ isMobile }) => isMobile, 'sets its own widths');

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`a member sent to /admin gets "← Member", ${width} ${theme}`, async ({ page }) => {
        await setUp(page, width, theme);
        await seedTrustedSessionAs(page, 'e2e-member');
        await page.goto('/admin');
        await expect(page).toHaveURL(/\/admin\/login/);
        const note = page.locator('[data-test="signed-in-not-admin"]');
        const out = page.locator('[data-test="signed-in-not-admin-way-out"]');
        await expect(out).toHaveText(/^←?\s*Member$/);
        await expect(out).toHaveAttribute('href', '/member');
        const [n, o] = [await note.boundingBox(), await out.boundingBox()];
        expect(o!.y).toBeGreaterThanOrEqual(n!.y + n!.height - 1);
        expect(o!.height).toBeGreaterThanOrEqual(44);
        expect(
          await ratio(page, '[data-test="signed-in-not-admin-way-out"]')
        ).toBeGreaterThanOrEqual(4.5);
        await out.click();
        await expect(page).toHaveURL(/\/member$/);
      });
    }
  }

  test('a viewer sent to /admin/login gets "← Home", not Member', async ({ page }) => {
    await setUp(page, 390, 'light');
    await seedViewerSession(page);
    await page.goto('/admin/login');
    await expect(page.locator('[data-test="signed-in-not-admin"]')).toBeVisible();
    const out = page.locator('[data-test="signed-in-not-admin-way-out"]');
    await expect(out).toHaveText(/^←?\s*Home$/);
    await expect(out).toHaveAttribute('href', '/');
  });

  test('a visitor who is not signed in gets no way-out link', async ({ page }) => {
    await setUp(page, 390, 'light');
    await page.goto('/admin/login');
    await expect(page.locator('[data-test="signed-in-not-admin-way-out"]')).toHaveCount(0);
  });
});
