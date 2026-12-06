import { test, expect, type Page } from '@playwright/test';

/** The phone's menu button can be seen and named (system_3 #10978, UX walk
 *  finding AP2; D9, D12, D7, §3.99). Before, its three bars were amber on the
 *  light page, 1.41:1 against a 3:1 floor for a control, in a clickable div
 *  with no name. Signed out on /login, every /api call answered here. */

async function open(page: Page) {
  await page.route(/\/api\//, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.goto('/login');
}

/** WCAG contrast of the bars' colour against a surface colour. */
async function barsAgainst(page: Page, surfaceSelector: string): Promise<number> {
  return page.evaluate((sel) => {
    const parse = (s: string) => {
      const m = s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
      return m ? { r: +m[1], g: +m[2], b: +m[3] } : { r: 0, g: 0, b: 0 };
    };
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const bar = parse(getComputedStyle(document.querySelector('.hamburger-icon span') as Element).backgroundColor);
    const surface = parse(getComputedStyle(document.querySelector(sel) as Element).backgroundColor);
    const [a, b] = [lum(bar), lum(surface)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, surfaceSelector);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`#10978 the menu button in ${scheme}`, () => {
    test.use({ colorScheme: scheme });

    test('at 390x844 it is a named button, 44px, at 3:1 or more on the page; open, on the drawer', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page);
      const button = page.getByRole('button', { name: 'Open menu' });
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await expect.poll(() => barsAgainst(page, '#myVapp'), { message: 'bars on the page' }).toBeGreaterThanOrEqual(3);

      await button.click();
      const close = page.getByRole('button', { name: 'Close menu' });
      await expect(close).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.sidebar.show')).toBeVisible();
      // The bars' colour eases with their existing transition: read it once it has settled.
      await expect.poll(() => barsAgainst(page, '.sidebar'), { message: 'bars on the open drawer' }).toBeGreaterThanOrEqual(3);

      await close.click();
      await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    });

    test('at 1440x900 there is no menu button: the sidebar is the navigation', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page);
      await expect(page.locator('.mobile-menu-toggle')).toHaveCount(0);
      await expect(page.locator('.sidebar')).toBeVisible();
    });
  });
}

/** The button says in words what it holds (system_3 #12891, UX walk AP1 of
 *  2026-11-29; design ack c82928). On a phone the drawer is the only way to
 *  sign-in, Applications and Support, so a glyph alone said nothing. The bars
 *  stay where they were; "Menu" sits to their right inside the same button. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
for (const scheme of ['light', 'dark'] as const) {
  test.describe(`#12891 the menu button says "Menu" in ${scheme}`, () => {
    test.use({ colorScheme: scheme });

    test('at 390x844, closed and open: the word in the bars\' ink, the bars in place, clear of the logo', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.route(/\/api\//, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
      await page.route(/\/api\/fetch-object\//, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
      await page.goto('/');
      const read = () =>
        page.evaluate(() => {
          const button = document.querySelector('.mobile-menu-toggle')!;
          const bars = button.querySelector('.hamburger-icon')!.getBoundingClientRect();
          const word = button.querySelector('.mobile-menu-toggle__word')!;
          const w = word.getBoundingClientRect();
          const lg = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--space-lg')) * 16;
          const logo = document.querySelector('.sidebar.show .aspiring-hand-logo')?.getBoundingClientRect();
          return {
            text: (word.textContent || '').trim(),
            barsAt: [Math.round(bars.left - lg), Math.round(bars.top - lg)],
            wordRightOfBars: w.left >= bars.right,
            wordInside: w.right <= button.getBoundingClientRect().right,
            sameInk: getComputedStyle(word).color === getComputedStyle(button.querySelector('.hamburger-icon span')!).backgroundColor,
            underline: getComputedStyle(word).textDecorationLine,
            // The logo sits under the button, centred in the drawer, so the
            // word clears it vertically, not to the side.
            wordAboveLogo: logo ? Math.round(logo.top - w.bottom) : null,
          };
        });
      const button = page.getByRole('button', { name: 'Open menu' });
      await expect(button).toHaveText('Menu');
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await read()).toMatchObject({ text: 'Menu', barsAt: [0, 0], wordRightOfBars: true, wordInside: true, sameInk: true, underline: 'none', wordAboveLogo: null });

      await button.click();
      const close = page.getByRole('button', { name: 'Close menu' });
      await expect(close).toHaveText('Menu');
      await expect(page.locator('.sidebar.show .aspiring-hand-logo')).toBeVisible();
      // The ink eases with the bars' transition, and the drawer slides in: read once both settle.
      await expect.poll(async () => (await read()).sameInk).toBe(true);
      await expect.poll(async () => (await read()).wordAboveLogo ?? -999, { message: 'the word stays clear of the logo' }).toBeGreaterThan(0);
      expect(await read()).toMatchObject({ barsAt: [0, 0], underline: 'none' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    });
  });
}
